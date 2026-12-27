import { randomUUID } from "node:crypto";
import { DurableQueue, MemoryQueue } from "./queue.js";
import { requestContext } from "./request.js";
import { scrub, scrubRequest, scrubText } from "./scrub.js";
import { FetchTransport } from "./transport.js";
import type {
  CaptureOptions,
  ErrorEvent,
  NodeOptions,
  StackFrame,
  TransactionOptions,
  Transport,
} from "./types.js";

type NormalizedOptions = Required<
  Pick<
    NodeOptions,
    "dsn" | "maxQueueSize" | "maxRetries" | "retryDelayMs" | "startWorker" | "flushTimeoutMs"
  >
> &
  NodeOptions;

const DEFAULT_DSN = "https://app.ashkarhq.ir";

/**
 * Accepts the project origin, or the full events URL that the browser SDK and the onboarding
 * snippets use, and returns the origin that the transport appends API paths to.
 */
function normalizeDsn(value: string): string {
  return value
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api\/v1\/(events|performance)$/, "");
}

function stackFrames(error: Error): StackFrame[] {
  return (error.stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => {
      const match =
        line.match(/^\s*at\s+(.*?)\s+\((.*):(\d+):(\d+)\)$/) ??
        line.match(/^\s*at\s+(.*):(\d+):(\d+)$/);
      if (!match) return { function: line.trim(), inApp: true, native: false };
      if (match.length === 5)
        return {
          function: match[1],
          filename: match[2],
          lineno: Number(match[3]),
          colno: Number(match[4]),
          inApp: true,
          native: false,
        };
      return {
        filename: match[1],
        lineno: Number(match[2]),
        colno: Number(match[3]),
        inApp: true,
        native: false,
      };
    });
}

function backoff(base: number, attempts: number): number {
  return base * 2 ** Math.min(attempts, 6) + Math.floor(Math.random() * Math.max(1, base));
}

export class AshkarTransaction {
  readonly traceId: string;
  readonly spanId: string;
  private readonly startedAt = Date.now();
  private finished = false;
  constructor(
    private readonly client: AshkarNodeClient,
    private readonly options: TransactionOptions,
  ) {
    this.traceId = options.traceId ?? randomUUID().replaceAll("-", "");
    this.spanId = randomUUID().replaceAll("-", "").slice(0, 16);
  }
  finish(status = "ok"): void {
    if (this.finished) return;
    this.finished = true;
    this.client.captureTransaction({
      ...this.options,
      traceId: this.traceId,
      spanId: this.spanId,
      startTimestamp: this.startedAt,
      endTimestamp: Date.now(),
      status,
    });
  }
}

export class AshkarNodeClient {
  private readonly options: NormalizedOptions;
  private readonly queue: MemoryQueue | DurableQueue;
  private readonly transport: Transport;
  private readonly tags: Record<string, string> = {};
  private readonly contexts: Record<string, unknown> = {};
  private readonly breadcrumbs: Array<Record<string, unknown>> = [];
  private user: Record<string, unknown> | undefined;
  private workerTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(options: NodeOptions) {
    if (!options.projectKey?.trim()) throw new Error("projectKey is required");
    this.options = {
      maxQueueSize: 1000,
      maxRetries: 3,
      retryDelayMs: 1000,
      startWorker: true,
      flushTimeoutMs: 2000,
      ...options,
      dsn: normalizeDsn(options.dsn ?? options.endpoint ?? DEFAULT_DSN),
    };
    this.queue = this.options.queuePath
      ? new DurableQueue(this.options.maxQueueSize, this.options.queuePath)
      : new MemoryQueue(this.options.maxQueueSize);
    this.transport =
      this.options.transport ?? new FetchTransport(this.options.dsn, this.options.projectKey);
    if (this.queue instanceof DurableQueue) void this.queue.load();
    if (this.options.startWorker) {
      this.workerTimer = setInterval(() => void this.drainOnce(), 500);
      // Delivery must never keep a script or a test run alive; close() and flush() still drain.
      this.workerTimer.unref?.();
    }
  }

  setUser(user: Record<string, unknown> | undefined): void {
    this.user = scrub(user) as Record<string, unknown> | undefined;
  }
  setTag(key: string, value: string): void {
    this.tags[scrubText(key, 128)] = scrubText(value, 512);
  }
  setContext(key: string, value: unknown): void {
    this.contexts[scrubText(key, 128)] = scrub(value);
  }
  setFeatureFlag(key: string, value: string | number | boolean): void {
    this.contexts.featureFlags = {
      ...(this.contexts.featureFlags as Record<string, unknown> | undefined),
      [key.slice(0, 100)]: String(value).slice(0, 200),
    };
  }
  removeFeatureFlag(key: string): void {
    const flags = {
      ...((this.contexts.featureFlags as Record<string, unknown> | undefined) ?? {}),
    };
    delete flags[key];
    this.contexts.featureFlags = flags;
  }
  addBreadcrumb(value: Record<string, unknown>): void {
    this.breadcrumbs.push(
      scrub({ ...value, timestamp: value.timestamp ?? Date.now() }) as Record<string, unknown>,
    );
    if (this.breadcrumbs.length > 100) this.breadcrumbs.shift();
  }
  startTransaction(options: TransactionOptions): AshkarTransaction {
    return new AshkarTransaction(this, options);
  }
  async captureException(error: Error, options: CaptureOptions = {}): Promise<string | undefined> {
    return this.capture({ ...options, error });
  }
  async captureMessage(
    message: string,
    level: CaptureOptions["level"] = "info",
  ): Promise<string | undefined> {
    return this.capture({ level, message });
  }
  captureTransaction(transaction: Record<string, unknown>): void {
    const event = this.baseEvent(randomUUID());
    event.level = "info";
    event.transaction = transaction as ErrorEvent["transaction"];
    this.enqueue(event, "performance");
  }
  async flush(timeoutMs = this.options.flushTimeoutMs): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.queue.size() && Date.now() < deadline) {
      const sent = await this.drainOnce();
      if (!sent) await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.workerTimer) clearInterval(this.workerTimer);
    await this.flush();
  }
  installProcessHandlers(): () => void {
    const processValue = process;
    if (!processValue?.on) return () => undefined;
    const previousException = processValue.listeners("uncaughtException");
    const previousRejection = processValue.listeners("unhandledRejection");
    const onException = (error: Error) => {
      void this.captureException(error, { mechanism: "uncaughtException", handled: false });
    };
    const onRejection = (reason: unknown) => {
      void this.captureException(reason instanceof Error ? reason : new Error(String(reason)), {
        mechanism: "unhandledRejection",
        handled: false,
      });
    };
    processValue.on("uncaughtException", onException);
    processValue.on("unhandledRejection", onRejection);
    return () => {
      processValue.off("uncaughtException", onException);
      processValue.off("unhandledRejection", onRejection);
      void previousException;
      void previousRejection;
    };
  }
  private baseEvent(eventId: string): ErrorEvent {
    return {
      schemaVersion: 1,
      eventId,
      timestamp: Date.now(),
      level: "error",
      platform: "node",
      environment: this.options.environment,
      release: this.options.release,
      tags: { ...this.tags },
      contexts: { ...this.contexts, runtime: { name: "node", version: process.version } },
      breadcrumbs: [...this.breadcrumbs],
      featureFlags: {},
      user: this.user,
    };
  }
  private async capture(
    input: CaptureOptions & { error?: Error; message?: string },
  ): Promise<string | undefined> {
    try {
      const eventId = randomUUID();
      const event = this.baseEvent(eventId);
      event.level = input.level ?? "error";
      event.message = scrubText(input.message ?? input.error?.message ?? "");
      if (input.error)
        event.exception = {
          kind: input.error.name,
          value: scrubText(input.error.message),
          module: input.error.constructor.name,
          mechanism: input.mechanism ?? "generic",
          handled: input.handled ?? true,
          stacktrace: { frames: stackFrames(input.error) },
        };
      event.request = input.request ? scrubRequest(input.request) : undefined;
      event.tags = { ...event.tags, ...(scrub(input.tags) as Record<string, string> | undefined) };
      event.contexts = {
        ...event.contexts,
        ...(scrub(input.contexts) as Record<string, unknown> | undefined),
      };
      this.enqueue(event);
      return eventId;
    } catch {
      return undefined;
    }
  }
  private enqueue(event: ErrorEvent, signal: "error" | "performance" = "error"): void {
    this.queue.push({
      eventId: event.eventId,
      payload: JSON.stringify(scrub(event)),
      signal,
      attempts: 0,
      nextAttemptAt: Date.now(),
    });
  }
  private async drainOnce(): Promise<boolean> {
    const item = this.queue.next();
    if (!item) return false;
    try {
      if (item.signal === "performance" && this.transport.sendPerformance) {
        await this.transport.sendPerformance(item.payload);
      } else {
        await this.transport.send(item.payload);
      }
      this.queue.remove(item.eventId);
      return true;
    } catch (error) {
      item.attempts += 1;
      if (
        item.attempts > this.options.maxRetries ||
        !(error as Error & { retryable?: boolean }).retryable
      )
        this.queue.remove(item.eventId);
      else {
        item.nextAttemptAt = Date.now() + backoff(this.options.retryDelayMs, item.attempts);
        this.queue.remove(item.eventId);
        this.queue.push(item);
      }
      return false;
    }
  }
}

export function init(options: NodeOptions): AshkarNodeClient {
  return new AshkarNodeClient(options);
}

export { requestContext };
