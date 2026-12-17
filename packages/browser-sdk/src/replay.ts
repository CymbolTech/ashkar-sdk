import { record } from "@rrweb/record";
import type { eventWithTime, listenerHandler } from "@rrweb/types";

import type { ReplayEvent, ReplaySegment, AshkarOptions, ErrorEvent } from "./types.js";
import { EventTransport } from "./transport.js";
import { browserContext, safeUrl, uuid } from "./utils.js";
import type { SessionManager } from "./session.js";

interface ReplayOptions {
  enabled: boolean;
  sessionSampleRate: number;
  onErrorSampleRate: number;
  bufferMs: number;
  afterErrorMs: number;
  flushIntervalMs: number;
  maxSegmentEvents: number;
  maskTextSelector: string;
  blockSelector: string;
}

interface BufferedEvent extends ReplayEvent {
  isCheckout?: boolean;
}

/**
 * A small Ashkar-owned recorder facade around rrweb. It deliberately keeps
 * the browser history in memory and only promotes it to the transport after
 * an error (or when a session was independently sampled).
 */
export class ReplayRecorder {
  private readonly options: ReplayOptions;
  private readonly transport: EventTransport<ReplaySegment>;
  private readonly session: SessionManager;
  private readonly environment?: string;
  private readonly release?: string;
  private readonly user: () => ErrorEvent["user"];
  private readonly replayId = uuid();
  private readonly events: BufferedEvent[] = [];
  private readonly errorEventIds: string[] = [];
  private readonly startedAt = Date.now();
  private sequence = 0;
  private recorder?: listenerHandler;
  private timer?: number;
  private finalizationTimer?: number;
  private promoted = false;
  private destroyed = false;
  private readonly continuouslySampled: boolean;
  private readonly onPageHide = () => {
    void this.flush(true);
  };

  constructor(
    options: AshkarOptions,
    session: SessionManager,
    storageKey: string,
    user: () => ErrorEvent["user"],
  ) {
    this.options = {
      enabled: options.enableReplay === true,
      sessionSampleRate: clampRate(options.replaySessionSampleRate ?? 0),
      onErrorSampleRate: clampRate(options.replayOnErrorSampleRate ?? 1),
      bufferMs: clampInt(options.replayBufferMs ?? 60_000, 5_000, 10 * 60_000),
      afterErrorMs: clampInt(options.replayAfterErrorMs ?? 10_000, 0, 60_000),
      flushIntervalMs: clampInt(options.replayFlushIntervalMs ?? 10_000, 1_000, 60_000),
      maxSegmentEvents: clampInt(options.replayMaxSegmentEvents ?? 250, 25, 1_000),
      maskTextSelector: options.replayMaskTextSelector ?? "*",
      blockSelector:
        options.replayBlockSelector ?? "[data-ashkar-block], img, video, audio, canvas, svg",
    };
    this.transport = new EventTransport<ReplaySegment>({
      dsn: replayEndpoint(options.dsn, options.replayDsn),
      projectKey: options.projectKey,
      maxQueueSize: options.maxQueueSize ?? 50,
      maxRetries: options.maxRetries ?? 3,
      retryDelayMs: options.retryDelayMs ?? 1_000,
      flushIntervalMs: this.options.flushIntervalMs,
      storageKey: `${storageKey}:replay`,
    });
    this.session = session;
    this.environment = options.environment;
    this.release = options.release;
    this.user = user;
    this.continuouslySampled =
      this.options.sessionSampleRate > 0 && Math.random() <= this.options.sessionSampleRate;

    if (
      !this.options.enabled ||
      typeof window === "undefined" ||
      (this.options.onErrorSampleRate <= 0 && !this.continuouslySampled)
    )
      return;
    this.recorder = record({
      emit: (event, isCheckout) => this.accept(event, Boolean(isCheckout)),
      checkoutEveryNms: 30_000,
      maskAllInputs: true,
      maskTextSelector: this.options.maskTextSelector,
      blockSelector: this.options.blockSelector,
      inlineImages: false,
      recordCanvas: false,
      recordCrossOriginIframes: false,
    });
    window.addEventListener("pagehide", this.onPageHide);
    if (this.continuouslySampled) {
      this.timer = window.setInterval(() => {
        void this.flush(false);
      }, this.options.flushIntervalMs);
    }
  }

  get id(): string {
    return this.replayId;
  }
  get size(): number {
    return this.transport.size;
  }

  /** Called only after beforeSend accepted the error event. */
  notifyError(eventId: string): void {
    if (
      this.destroyed ||
      !this.recorder ||
      this.options.onErrorSampleRate <= 0 ||
      Math.random() > this.options.onErrorSampleRate
    )
      return;
    this.promoted = true;
    if (!this.errorEventIds.includes(eventId)) this.errorEventIds.push(eventId);
    if (this.finalizationTimer !== undefined) window.clearTimeout(this.finalizationTimer);
    if (this.continuouslySampled) void this.flush(false);
    this.finalizationTimer = window.setTimeout(() => {
      this.finalizationTimer = undefined;
      void this.flush(!this.continuouslySampled);
    }, this.options.afterErrorMs);
  }

  async flush(final: boolean): Promise<void> {
    if (this.destroyed || !this.recorder || !this.events.length) return;
    const now = Date.now();
    do {
      const batch = this.takeBatch(final);
      if (!batch.length) break;
      const first = batch[0];
      const last = batch[batch.length - 1];
      if (!first || !last) break;
      const isLast = final && this.events.length === 0;
      const context = this.session.context("active");
      const segment: ReplaySegment = {
        schemaVersion: 2,
        eventId: uuid(),
        replayId: this.replayId,
        sequence: this.sequence++,
        startedAt: first.timestamp,
        endedAt: Math.max(last.timestamp, now),
        isFinal: isLast,
        beforeErrorMs: this.options.bufferMs,
        afterErrorMs: this.options.afterErrorMs,
        environment: this.environment,
        release: this.release,
        initialUrl: typeof window === "undefined" ? undefined : safeUrl(window.location.href),
        session: context,
        user: this.user(),
        contexts: browserContext(),
        errorEventIds: [...this.errorEventIds],
        events: batch.map(({ type, timestamp, data }) => ({
          type,
          timestamp,
          data: sanitizeReplayData(data),
        })),
      };
      this.transport.enqueue(segment);
      if (!final) break;
    } while (this.events.length);
    if (final) this.errorEventIds.splice(0);
  }

  destroy(): void {
    if (this.destroyed) return;
    void this.flush(true);
    this.destroyed = true;
    this.recorder?.();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
      if (this.timer !== undefined) window.clearInterval(this.timer);
      if (this.finalizationTimer !== undefined) window.clearTimeout(this.finalizationTimer);
    }
    this.transport.destroy();
  }

  private accept(event: eventWithTime, isCheckout: boolean): void {
    if (this.destroyed) return;
    this.events.push({
      type: Number(event.type),
      timestamp: Number(event.timestamp),
      data: event.data,
      isCheckout,
    });
    this.trim();
    if (this.continuouslySampled && this.events.length >= this.options.maxSegmentEvents)
      void this.flush(false);
  }

  private takeBatch(final: boolean): BufferedEvent[] {
    if (final || this.continuouslySampled) {
      const batch = this.events.splice(
        0,
        Math.min(this.events.length, this.options.maxSegmentEvents),
      );
      return batch;
    }
    return this.events.slice(-this.options.maxSegmentEvents);
  }

  private trim(): void {
    const cutoff = Date.now() - this.options.bufferMs;
    while (
      this.events.length > this.options.maxSegmentEvents * 4 &&
      this.events[0]?.timestamp !== undefined &&
      this.events[0].timestamp < cutoff
    )
      this.events.shift();
    while (this.events.length > this.options.maxSegmentEvents * 8) this.events.shift();
    // Keep a full snapshot at the head of a promoted recording whenever one
    // exists, otherwise rrweb cannot rebuild the DOM after trimming.
    if (this.promoted) {
      const snapshotIndex = this.events.findIndex((event) => event.isCheckout || event.type === 2);
      if (snapshotIndex > 0) this.events.splice(0, snapshotIndex);
    }
  }
}

export function replayEndpoint(dsn: string, override?: string): string {
  if (override) return override;
  try {
    const url = new URL(dsn, typeof window === "undefined" ? undefined : window.location.href);
    url.pathname = url.pathname.replace(/\/events?\/?$/, "/replays");
    if (!url.pathname.endsWith("/replays"))
      url.pathname = `${url.pathname.replace(/\/$/, "")}/replays`;
    return url.href;
  } catch {
    return dsn.replace(/\/events?\/?$/, "/replays");
  }
}

function clampRate(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}
function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(Number.isFinite(value) ? value : min)));
}

function sanitizeReplayData(
  value: unknown,
  key = "",
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (typeof value === "string") {
    if (/^(href|src|action|url|baseURI)$/i.test(key)) return safeUrl(value);
    if (/^(title|alt|placeholder|aria-label|aria-description)$/i.test(key)) return "[Masked]";
    return value;
  }
  if (!value || typeof value !== "object") return value;
  if (depth > 200) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value))
    return value.map((item) => sanitizeReplayData(item, key, seen, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [childKey, item] of Object.entries(value)) {
    if (
      /password|secret|token|authorization|cookie|cardNumber|email|phone|mobile|nationalCode/i.test(
        childKey,
      )
    )
      output[childKey] = "[Filtered]";
    else output[childKey] = sanitizeReplayData(item, childKey, seen, depth + 1);
  }
  return output;
}
