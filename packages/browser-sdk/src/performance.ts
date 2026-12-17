import type {
  PerformanceEvent,
  PerformanceSpanData,
  PerformanceStatus,
  PerformanceTransactionData,
  StartSpanOptions,
  StartTransactionOptions,
  TraceContext,
} from "./types.js";
import { safeUrl } from "./utils.js";

type PerformanceCapture = (
  transaction: PerformanceTransactionData,
  measurements: Record<string, number>,
) => void;

interface PerformanceTrackerOptions {
  sampleRate: number;
  slowRequestThresholdMs: number;
  pageLoadTimeoutMs: number;
  capture: PerformanceCapture;
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

interface EventTimingEntry extends PerformanceEntry {
  duration: number;
  interactionId: number;
}

export class AshkarSpan {
  private endTimestamp?: number;
  private status: PerformanceStatus = "unknown";

  constructor(
    private readonly traceId: string,
    private readonly parentSpanId: string,
    private readonly options: StartSpanOptions,
    private readonly sampled: boolean,
    readonly spanId = randomHex(8),
  ) {}

  finish(status: PerformanceStatus = "ok", endTimestamp = Date.now()): void {
    if (this.endTimestamp !== undefined) return;
    this.status = status;
    this.endTimestamp = Math.max(endTimestamp, this.options.startTimestamp ?? endTimestamp);
  }

  setStatus(status: PerformanceStatus): void {
    this.status = status;
  }

  traceContext(): TraceContext {
    return { traceId: this.traceId, spanId: this.spanId, parentSpanId: this.parentSpanId };
  }

  toJSON(fallbackEnd: number): PerformanceSpanData | undefined {
    if (!this.sampled) return undefined;
    const startTimestamp = this.options.startTimestamp ?? fallbackEnd;
    return {
      spanId: this.spanId,
      parentSpanId: this.parentSpanId,
      op: clean(this.options.op, "custom"),
      description: clean(this.options.description, "Unnamed span"),
      startTimestamp,
      endTimestamp: Math.max(this.endTimestamp ?? fallbackEnd, startTimestamp),
      status: this.endTimestamp === undefined ? "cancelled" : this.status,
      data: this.options.data ?? {},
    };
  }
}

export class AshkarTransaction {
  readonly traceId: string;
  readonly spanId: string;
  private readonly spans: AshkarSpan[] = [];
  private readonly measurements: Record<string, number> = {};
  private status: PerformanceStatus = "unknown";
  private endTimestamp?: number;

  constructor(
    private readonly options: StartTransactionOptions,
    private readonly sampled: boolean,
    private readonly capture: PerformanceCapture,
    private readonly onFinish: (transaction: AshkarTransaction) => void,
  ) {
    this.traceId = validTraceId(options.traceId) ? options.traceId!.toLowerCase() : randomHex(16);
    this.spanId = randomHex(8);
  }

  startChild(options: StartSpanOptions): AshkarSpan {
    const span = new AshkarSpan(this.traceId, this.spanId, options, this.sampled);
    this.spans.push(span);
    return span;
  }

  setMeasurement(name: string, value: number): void {
    if (this.endTimestamp !== undefined || !Number.isFinite(value) || value < 0) return;
    const key = name.trim().toLowerCase().slice(0, 40);
    if (key) this.measurements[key] = Math.round(value * 1000) / 1000;
  }

  setStatus(status: PerformanceStatus): void {
    this.status = status;
  }

  traceContext(): TraceContext {
    return {
      traceId: this.traceId,
      spanId: this.spanId,
      parentSpanId: this.options.parentSpanId,
    };
  }

  finish(
    status: PerformanceStatus = this.status === "unknown" ? "ok" : this.status,
    endTimestamp = Date.now(),
  ): void {
    if (this.endTimestamp !== undefined) return;
    const startTimestamp = this.options.startTimestamp ?? endTimestamp;
    this.endTimestamp = Math.max(endTimestamp, startTimestamp);
    this.status = status;
    if (this.sampled) {
      this.capture(
        {
          name: normalizeTransactionName(this.options.name),
          op: clean(this.options.op, "custom"),
          traceId: this.traceId,
          spanId: this.spanId,
          parentSpanId: this.options.parentSpanId,
          startTimestamp,
          endTimestamp: this.endTimestamp,
          status: this.status,
          spans: this.spans
            .map((span) => span.toJSON(this.endTimestamp!))
            .filter((span): span is PerformanceSpanData => Boolean(span)),
        },
        { ...this.measurements },
      );
    }
    this.onFinish(this);
  }

  get finished(): boolean {
    return this.endTimestamp !== undefined;
  }
}

export class PerformanceTracker {
  private active?: AshkarTransaction;
  private readonly observers: PerformanceObserver[] = [];
  private readonly timers: number[] = [];
  private destroyed = false;

  constructor(private readonly options: PerformanceTrackerOptions) {
    if (typeof window !== "undefined" && typeof performance !== "undefined") this.startPageLoad();
  }

  startTransaction(options: StartTransactionOptions): AshkarTransaction {
    const sampled = !this.destroyed && Math.random() < this.options.sampleRate;
    const transaction = new AshkarTransaction(
      options,
      sampled,
      this.options.capture,
      (finished) => {
        if (this.active === finished) this.active = undefined;
      },
    );
    this.active = transaction;
    return transaction;
  }

  startNavigation(url: string): void {
    if (this.destroyed) return;
    this.active?.finish();
    const transaction = this.startTransaction({
      name: routeName(url),
      op: "navigation",
      startTimestamp: Date.now(),
    });
    this.timers.push(window.setTimeout(() => transaction.finish(), 3_000));
  }

  startRequest(
    method: string,
    url: string,
  ): { finish: (statusCode?: number, failed?: boolean) => void } {
    const startTimestamp = Date.now();
    const description = `${method.toUpperCase()} ${normalizeRequestUrl(url)}`;
    const parent = this.active && !this.active.finished ? this.active : undefined;
    const span = parent?.startChild({
      op: "http.client",
      description,
      startTimestamp,
      data: { method: method.toUpperCase(), url: normalizeRequestUrl(url) },
    });
    return {
      finish: (statusCode, failed = false) => {
        const endTimestamp = Date.now();
        const status: PerformanceStatus = failed || (statusCode ?? 0) >= 500 ? "error" : "ok";
        if (span) {
          span.finish(status, endTimestamp);
          return;
        }
        if (endTimestamp - startTimestamp < this.options.slowRequestThresholdMs && status === "ok")
          return;
        const transaction = this.startTransaction({
          name: description,
          op: "http.client",
          startTimestamp,
        });
        const requestSpan = transaction.startChild({
          op: "http.client",
          description,
          startTimestamp,
          data: { method: method.toUpperCase(), url: normalizeRequestUrl(url), statusCode },
        });
        requestSpan.finish(status, endTimestamp);
        transaction.finish(status, endTimestamp);
      },
    };
  }

  traceContext(): TraceContext | undefined {
    return this.active && !this.active.finished ? this.active.traceContext() : undefined;
  }

  traceparent(): string | undefined {
    const trace = this.traceContext();
    return trace ? `00-${trace.traceId}-${trace.spanId}-01` : undefined;
  }

  destroy(): void {
    this.destroyed = true;
    for (const observer of this.observers) observer.disconnect();
    for (const timer of this.timers) window.clearTimeout(timer);
    this.active = undefined;
  }

  private startPageLoad(): void {
    const transaction = this.startTransaction({
      name: routeName(window.location.href),
      op: "pageload",
      startTimestamp: Math.round(performance.timeOrigin),
    });
    const readNavigation = () => {
      const navigation = performance.getEntriesByType("navigation")[0] as
        PerformanceNavigationTiming | undefined;
      if (navigation) {
        transaction.setMeasurement("ttfb", navigation.responseStart - navigation.requestStart);
        transaction.setMeasurement("dom_content_loaded", navigation.domContentLoadedEventEnd);
        transaction.setMeasurement("load", navigation.loadEventEnd || navigation.duration);
      }
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      if (fcp) transaction.setMeasurement("fcp", fcp.startTime);
    };
    if (document.readyState === "complete") readNavigation();
    else window.addEventListener("load", readNavigation, { once: true });

    let cumulativeLayoutShift = 0;
    let interactionLatency = 0;
    this.observe("largest-contentful-paint", (entry) =>
      transaction.setMeasurement("lcp", entry.startTime),
    );
    this.observe("layout-shift", (entry) => {
      const shift = entry as LayoutShiftEntry;
      if (!shift.hadRecentInput) {
        cumulativeLayoutShift += shift.value;
        transaction.setMeasurement("cls", cumulativeLayoutShift);
      }
    });
    this.observe(
      "event",
      (entry) => {
        const event = entry as EventTimingEntry;
        if (event.interactionId > 0) {
          interactionLatency = Math.max(interactionLatency, event.duration);
          transaction.setMeasurement("inp", interactionLatency);
        }
      },
      { durationThreshold: 40 },
    );

    const finish = () => transaction.finish();
    this.timers.push(window.setTimeout(finish, this.options.pageLoadTimeoutMs));
    window.addEventListener("pagehide", finish, { once: true });
  }

  private observe(
    type: string,
    onEntry: (entry: PerformanceEntry) => void,
    extra: Record<string, unknown> = {},
  ): void {
    if (
      typeof PerformanceObserver === "undefined" ||
      !PerformanceObserver.supportedEntryTypes?.includes(type)
    )
      return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) onEntry(entry);
      });
      observer.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
      this.observers.push(observer);
    } catch {
      // Browser support varies; unsupported observers must never affect the host app.
    }
  }
}

export function performanceEndpoint(dsn: string, explicit?: string): string {
  if (explicit) return explicit;
  try {
    const url = new URL(
      dsn,
      typeof window === "undefined" ? "http://localhost" : window.location.href,
    );
    url.pathname = url.pathname.replace(/\/events\/?$/, "/performance");
    return url.toString();
  } catch {
    return dsn.replace(/\/events\/?$/, "/performance");
  }
}

export function buildPerformanceEvent(
  base: Omit<PerformanceEvent, "eventId" | "timestamp" | "transaction" | "measurements">,
  transaction: PerformanceTransactionData,
  measurements: Record<string, number>,
  eventId: string,
): PerformanceEvent {
  return { ...base, eventId, timestamp: transaction.endTimestamp, transaction, measurements };
}

function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values);
  else
    for (let index = 0; index < values.length; index += 1)
      values[index] = Math.floor(Math.random() * 256);
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

function validTraceId(value: string | undefined): boolean {
  return Boolean(value && /^[a-f\d]{32}$/i.test(value) && !/^0+$/.test(value));
}

function clean(value: string | undefined, fallback: string): string {
  return value?.trim().slice(0, 200) || fallback;
}

function routeName(url: string): string {
  try {
    return normalizeTransactionName(new URL(url, window.location.href).pathname || "/");
  } catch {
    return normalizeTransactionName(url);
  }
}

function normalizeRequestUrl(url: string): string {
  const safe = safeUrl(url) ?? "unknown";
  try {
    const parsed = new URL(
      safe,
      typeof window === "undefined" ? "http://localhost" : window.location.href,
    );
    return `${parsed.origin}${normalizeTransactionName(parsed.pathname)}`.slice(0, 500);
  } catch {
    return normalizeTransactionName(safe).slice(0, 500);
  }
}

function normalizeTransactionName(value: string): string {
  return (
    value
      .trim()
      .replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,
        "{uuid}",
      )
      .replace(/\/(?:\d{2,})(?=\/|$)/g, "/{id}")
      .replace(/\/[0-9a-f]{12,}(?=\/|$)/gi, "/{hash}")
      .slice(0, 200) || "/"
  );
}
