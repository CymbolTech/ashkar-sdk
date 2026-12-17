import type {
  AshkarOptions,
  Breadcrumb,
  ErrorEvent,
  EventLevel,
  PerformanceEvent,
  PerformanceTransactionData,
  SessionStatus,
  StartTransactionOptions,
} from "./types.js";
import {
  AshkarTransaction,
  buildPerformanceEvent,
  performanceEndpoint,
  PerformanceTracker,
} from "./performance.js";
import { SessionManager } from "./session.js";
import { EventTransport } from "./transport.js";
import { replayEndpoint, ReplayRecorder } from "./replay.js";
import {
  browserContext,
  errorToException,
  formatValue,
  MAX_MESSAGE_LENGTH,
  primeBrowserClientHints,
  requestDetails,
  safeNavigationUrl,
  scrub,
  uuid,
} from "./utils.js";

const CAPTURED_ERROR = Symbol("ashkar.capturedError");
type CapturedError = Error & { [CAPTURED_ERROR]?: boolean };
type NormalizedOptions = AshkarOptions & {
  sampleRate: number;
  maxBreadcrumbs: number;
  maxQueueSize: number;
  maxRetries: number;
  retryDelayMs: number;
  flushIntervalMs: number;
  maxEventsPerMinute: number;
  captureGlobalErrors: boolean;
  captureUnhandledRejections: boolean;
  captureFetch: boolean;
  captureXHR: boolean;
  captureConsole: boolean;
  captureNavigation: boolean;
  captureClicks: boolean;
  capturePageLifecycle: boolean;
  captureFailedRequests: boolean;
  sessionIdleTimeoutMs: number;
  enablePerformance: boolean;
  tracesSampleRate: number;
  slowRequestThresholdMs: number;
  pageLoadTransactionTimeoutMs: number;
  enableReplay: boolean;
  replaySessionSampleRate: number;
  replayOnErrorSampleRate: number;
};

function asError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error(typeof value === "string" ? value : formatValue(value));
}

export class AshkarClient {
  private readonly options: NormalizedOptions;
  private readonly breadcrumbs: Breadcrumb[] = [];
  private readonly tags: Record<string, string> = {};
  private readonly contexts: Record<string, unknown> = {};
  private readonly featureFlags: Record<string, string> = {};
  private user: ErrorEvent["user"];
  private fingerprint: string[] | undefined;
  private readonly cleanup: Array<() => void> = [];
  private readonly errorTransport: EventTransport<ErrorEvent>;
  private readonly performanceTransport: EventTransport<PerformanceEvent>;
  private readonly session: SessionManager;
  private readonly performance?: PerformanceTracker;
  private readonly replay: ReplayRecorder;
  private readonly capturedAt: number[] = [];
  private sessionStatus: SessionStatus = "active";
  private destroyed = false;

  constructor(options: AshkarOptions) {
    this.options = {
      sampleRate: 1,
      maxBreadcrumbs: 50,
      maxQueueSize: 50,
      maxRetries: 3,
      retryDelayMs: 1_000,
      flushIntervalMs: 30_000,
      maxEventsPerMinute: 100,
      captureGlobalErrors: true,
      captureUnhandledRejections: true,
      captureFetch: true,
      captureXHR: true,
      captureConsole: true,
      captureNavigation: true,
      captureClicks: true,
      capturePageLifecycle: true,
      captureFailedRequests: true,
      sessionIdleTimeoutMs: 30 * 60_000,
      enablePerformance: true,
      tracesSampleRate: 0.2,
      slowRequestThresholdMs: 1_000,
      pageLoadTransactionTimeoutMs: 8_000,
      enableReplay: false,
      replaySessionSampleRate: 0,
      replayOnErrorSampleRate: 1,
      ...options,
    };
    this.options.sampleRate = Math.max(0, Math.min(1, this.options.sampleRate));
    this.options.maxBreadcrumbs = Math.max(0, Math.floor(this.options.maxBreadcrumbs));
    this.options.maxQueueSize = Math.max(1, Math.floor(this.options.maxQueueSize));
    this.options.maxRetries = Math.max(1, Math.floor(this.options.maxRetries));
    this.options.maxEventsPerMinute = Math.max(1, Math.floor(this.options.maxEventsPerMinute));
    this.options.sessionIdleTimeoutMs = Math.max(
      60_000,
      Math.floor(this.options.sessionIdleTimeoutMs),
    );
    this.options.tracesSampleRate = Math.max(0, Math.min(1, this.options.tracesSampleRate));
    this.options.slowRequestThresholdMs = Math.max(
      0,
      Math.floor(this.options.slowRequestThresholdMs),
    );
    this.options.pageLoadTransactionTimeoutMs = Math.max(
      1_000,
      Math.floor(this.options.pageLoadTransactionTimeoutMs),
    );
    this.fingerprint = normalizeFingerprint(this.options.fingerprint);
    const storageKey =
      this.options.storageKey ??
      `ashkar.queue:${this.options.dsn}:${this.options.projectKey ?? "default"}`;
    this.session = new SessionManager(storageKey, this.options.sessionIdleTimeoutMs);
    this.errorTransport = new EventTransport<ErrorEvent>({
      dsn: this.options.dsn,
      projectKey: this.options.projectKey,
      maxQueueSize: this.options.maxQueueSize,
      maxRetries: this.options.maxRetries,
      retryDelayMs: this.options.retryDelayMs,
      flushIntervalMs: this.options.flushIntervalMs,
      storageKey,
    });
    this.performanceTransport = new EventTransport<PerformanceEvent>({
      dsn: performanceEndpoint(this.options.dsn, this.options.performanceDsn),
      projectKey: this.options.projectKey,
      maxQueueSize: this.options.maxQueueSize,
      maxRetries: this.options.maxRetries,
      retryDelayMs: this.options.retryDelayMs,
      flushIntervalMs: this.options.flushIntervalMs,
      storageKey: `${storageKey}:performance`,
    });
    this.replay = new ReplayRecorder(this.options, this.session, storageKey, () => this.user);

    if (typeof window === "undefined" || this.options.enabled === false) return;
    void primeBrowserClientHints();
    if (this.options.capturePageLifecycle) this.installPageLifecycle();
    if (this.options.enablePerformance) {
      this.performance = new PerformanceTracker({
        sampleRate: this.options.tracesSampleRate,
        slowRequestThresholdMs: this.options.slowRequestThresholdMs,
        pageLoadTimeoutMs: this.options.pageLoadTransactionTimeoutMs,
        capture: (transaction, measurements) => {
          void this.capturePerformance(transaction, measurements);
        },
      });
    }
    this.addBreadcrumb({
      type: "system",
      category: "session",
      message: "Browser session started",
      level: "info",
      data: { sessionId: this.session.id },
    });
    if (this.options.captureGlobalErrors) this.installGlobalErrors();
    if (this.options.captureUnhandledRejections) this.installUnhandledRejections();
    if (this.options.captureFetch) this.installFetch();
    if (this.options.captureXHR) this.installXHR();
    if (this.options.captureConsole) this.installConsole();
    if (this.options.captureNavigation) this.installNavigation();
    if (this.options.captureClicks) this.installClicks();
  }

  setUser(user: ErrorEvent["user"]): void {
    this.user = user;
  }

  setTag(key: string, value: string): void {
    this.tags[key] = value.slice(0, 200);
  }

  setContext(key: string, value: unknown): void {
    this.contexts[key] = value;
  }

  setFeatureFlag(name: string, value: string | number | boolean): void {
    const key = name.trim().slice(0, 100);
    if (key) this.featureFlags[key] = String(value).slice(0, 200);
  }

  removeFeatureFlag(name: string): void {
    delete this.featureFlags[name];
  }

  startTransaction(options: StartTransactionOptions): AshkarTransaction {
    return (
      this.performance?.startTransaction(options) ??
      new AshkarTransaction(
        options,
        false,
        () => {},
        () => {},
      )
    );
  }

  setFingerprint(fingerprint?: string[]): void {
    this.fingerprint = normalizeFingerprint(fingerprint);
  }

  addBreadcrumb(breadcrumb: Breadcrumb): void {
    if (this.destroyed || this.options.maxBreadcrumbs === 0) return;
    this.breadcrumbs.push(
      scrub({
        ...breadcrumb,
        id: breadcrumb.id ?? uuid(),
        timestamp: breadcrumb.timestamp || Date.now(),
        sequence: this.session.nextSequence(),
        type: breadcrumb.type ?? breadcrumbType(breadcrumb.category),
        message: breadcrumb.message?.slice(0, MAX_MESSAGE_LENGTH),
      }) as Breadcrumb,
    );
    while (this.breadcrumbs.length > this.options.maxBreadcrumbs) this.breadcrumbs.shift();
  }

  async captureException(error: Error, level: EventLevel = "error"): Promise<string | undefined> {
    return this.captureExceptionWithRequest(error, level);
  }

  async captureMessage(message: string, level: EventLevel = "info"): Promise<string | undefined> {
    return this.capture({ level, message: message.slice(0, MAX_MESSAGE_LENGTH) });
  }

  async flush(): Promise<void> {
    await Promise.all([
      this.errorTransport.flush(true),
      this.performanceTransport.flush(true),
      this.replay.flush(false),
    ]);
  }

  getQueueSize(): number {
    return this.errorTransport.size + this.performanceTransport.size + this.replay.size;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const removeListener of this.cleanup.splice(0)) removeListener();
    this.performance?.destroy();
    this.errorTransport.destroy();
    this.performanceTransport.destroy();
    this.replay.destroy();
  }

  private async captureExceptionWithRequest(
    error: Error,
    level: EventLevel,
    request?: ErrorEvent["request"],
  ): Promise<string | undefined> {
    return this.capture({
      level,
      message: error.message,
      exception: errorToException(error),
      request,
    });
  }

  private async capture(
    partial: Pick<ErrorEvent, "level"> & Partial<ErrorEvent>,
  ): Promise<string | undefined> {
    if (
      this.destroyed ||
      this.options.enabled === false ||
      Math.random() > this.options.sampleRate ||
      !this.allowEvent()
    )
      return undefined;

    let event: ErrorEvent = {
      schemaVersion: 1,
      eventId: uuid(),
      timestamp: Date.now(),
      platform: "javascript",
      environment: this.options.environment,
      release: this.options.release,
      fingerprint: this.fingerprint,
      tags: { ...this.tags },
      contexts: { ...this.contexts, ...browserContext() },
      breadcrumbs: [...this.breadcrumbs],
      session: this.session.context(partial.level === "fatal" ? "crashed" : this.sessionStatus),
      trace: this.performance?.traceContext(),
      featureFlags: { ...this.featureFlags },
      user: this.user,
      ...partial,
    };

    event = scrub(event) as ErrorEvent;
    let prepared: ErrorEvent | null;
    try {
      prepared = this.options.beforeSend ? await this.options.beforeSend(event) : event;
    } catch {
      return undefined;
    }
    if (!prepared) return undefined;
    this.errorTransport.enqueue(prepared);
    this.replay.notifyError(prepared.eventId);
    return prepared.eventId;
  }

  private allowEvent(): boolean {
    const cutoff = Date.now() - 60_000;
    while (this.capturedAt[0] !== undefined && this.capturedAt[0] < cutoff) this.capturedAt.shift();
    if (this.capturedAt.length >= this.options.maxEventsPerMinute) return false;
    this.capturedAt.push(Date.now());
    return true;
  }

  private installGlobalErrors(): void {
    const onError = (event: globalThis.ErrorEvent) => {
      const error = asError(event.error ?? event.message);
      if ((error as CapturedError)[CAPTURED_ERROR]) return;
      void this.captureException(error);
    };
    window.addEventListener("error", onError);
    this.cleanup.push(() => window.removeEventListener("error", onError));
  }

  private installUnhandledRejections(): void {
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const error = asError(event.reason);
      if ((error as CapturedError)[CAPTURED_ERROR]) return;
      void this.captureException(error);
    };
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    this.cleanup.push(() => window.removeEventListener("unhandledrejection", onUnhandledRejection));
  }

  private installFetch(): void {
    const originalFetch = window.fetch.bind(window);
    const wrappedFetch: typeof window.fetch = async (input, init) => {
      const request = requestDetails(input, init);
      const ownRequest = this.isOwnRequest(request.url);
      const startedAt = Date.now();
      const method = request.method ?? "GET";
      const requestPerformance =
        !ownRequest && request.url
          ? this.performance?.startRequest(method, request.url)
          : undefined;
      let tracedInit = init;
      const traceparent =
        !ownRequest && this.shouldPropagateTrace(request.url)
          ? this.performance?.traceparent()
          : undefined;
      if (traceparent) {
        const tracedHeaders = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        tracedHeaders.set("traceparent", traceparent);
        tracedInit = { ...init, headers: tracedHeaders };
      }
      if (!ownRequest)
        this.addBreadcrumb({
          type: "http",
          category: "http",
          message: `${method} ${request.url ?? "unknown"}`,
          level: "info",
          data: { phase: "start", method, url: request.url },
        });
      try {
        const response = await originalFetch(input, tracedInit);
        if (!ownRequest) {
          requestPerformance?.finish(response.status);
          this.addBreadcrumb({
            type: "http",
            category: "http",
            message: `${method} ${request.url ?? "unknown"} → ${response.status}`,
            level: response.ok ? "info" : "warning",
            data: {
              phase: "end",
              method,
              url: request.url,
              status: response.status,
              durationMs: Date.now() - startedAt,
            },
          });
          if (!response.ok && response.status >= 500 && this.options.captureFailedRequests) {
            void this.captureMessageWithRequest(
              `HTTP ${response.status} ${method} ${request.url ?? "unknown"}`,
              "error",
              { ...request, statusCode: response.status },
            );
          }
        }
        return response;
      } catch (reason: unknown) {
        const error = asError(reason);
        if (!ownRequest) {
          requestPerformance?.finish(undefined, true);
          (error as CapturedError)[CAPTURED_ERROR] = true;
          this.addBreadcrumb({
            type: "http",
            category: "http",
            message: `${method} ${request.url ?? "unknown"} failed`,
            level: "error",
            data: { phase: "end", method, url: request.url, durationMs: Date.now() - startedAt },
          });
          if (this.options.captureFailedRequests)
            void this.captureExceptionWithRequest(error, "error", request);
        }
        throw reason;
      }
    };
    window.fetch = wrappedFetch;
    this.cleanup.push(() => {
      window.fetch = originalFetch;
    });
  }

  private installXHR(): void {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    const requests = new WeakMap<
      XMLHttpRequest,
      {
        url?: string;
        method?: string;
        startedAt: number;
        performance?: { finish: (statusCode?: number, failed?: boolean) => void };
      }
    >();
    // Native XHR callbacks receive their own `this`; retain the client instance explicitly.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const client = this;
    XMLHttpRequest.prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      const request = requestDetails(url, { method });
      requests.set(this, { ...request, startedAt: 0 });
      return (originalOpen as unknown as (...args: unknown[]) => void).call(
        this,
        method,
        url,
        ...rest,
      );
    } as typeof originalOpen;
    XMLHttpRequest.prototype.send = function (
      this: XMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null,
    ) {
      const request = requests.get(this);
      if (request) {
        request.startedAt = Date.now();
        const ownRequest = client.isOwnRequest(request.url);
        const method = request.method ?? "GET";
        if (!ownRequest && request.url)
          request.performance = client.performance?.startRequest(method, request.url);
        if (!ownRequest && client.shouldPropagateTrace(request.url)) {
          const traceparent = client.performance?.traceparent();
          if (traceparent) {
            try {
              this.setRequestHeader("traceparent", traceparent);
            } catch {
              /* Cross-origin policy may reject custom headers. */
            }
          }
        }
        if (!ownRequest)
          client.addBreadcrumb({
            type: "http",
            category: "http",
            message: `${method} ${request.url ?? "unknown"}`,
            level: "info",
            data: { phase: "start", method, url: request.url },
          });
        const onLoadEnd = () => {
          const status = this.status;
          if (ownRequest) return;
          request.performance?.finish(status || undefined, status === 0);
          client.addBreadcrumb({
            type: "http",
            category: "http",
            message: `${method} ${request.url ?? "unknown"} → ${status || "network error"}`,
            level: status >= 400 || status === 0 ? "warning" : "info",
            data: {
              phase: "end",
              method,
              url: request.url,
              status,
              durationMs: Date.now() - request.startedAt,
            },
          });
          if (client.options.captureFailedRequests && (status === 0 || status >= 500)) {
            void client.captureMessageWithRequest(
              `XHR ${status || "network error"} ${request.method ?? "GET"} ${request.url ?? "unknown"}`,
              "error",
              { url: request.url, method: request.method, statusCode: status || undefined },
            );
          }
        };
        this.addEventListener("loadend", onLoadEnd, { once: true });
      }
      return (
        originalSend as unknown as (body?: Document | XMLHttpRequestBodyInit | null) => void
      ).call(this, body);
    } as typeof originalSend;
    this.cleanup.push(() => {
      XMLHttpRequest.prototype.open = originalOpen;
      XMLHttpRequest.prototype.send = originalSend;
    });
  }

  private installConsole(): void {
    for (const level of ["error", "warn"] as const) {
      const original = console[level];
      console[level] = ((...args: unknown[]) => {
        original(...args);
        this.addBreadcrumb({
          type: "console",
          category: "console",
          message: args.map(formatValue).join(" ").slice(0, MAX_MESSAGE_LENGTH),
          level: level === "error" ? "error" : "warning",
          data: { level },
        });
      }) as typeof original;
      this.cleanup.push(() => {
        console[level] = original;
      });
    }
  }

  private installNavigation(): void {
    const history = window.history;
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    const recordNavigation = (from: string, kind: string) => {
      const to = safeNavigationUrl(window.location.href);
      if (from !== to) {
        this.addBreadcrumb({
          type: "navigation",
          category: "navigation",
          message: `${kind}: ${from} → ${to}`,
          level: "info",
          data: { from, to, kind },
        });
        if (to) this.performance?.startNavigation(to);
      }
    };
    history.pushState = function (this: History, ...args: Parameters<History["pushState"]>) {
      const from = safeNavigationUrl(window.location.href) ?? "unknown";
      const result = originalPushState.apply(this, args);
      recordNavigation(from, "pushState");
      return result;
    };
    history.replaceState = function (this: History, ...args: Parameters<History["replaceState"]>) {
      const from = safeNavigationUrl(window.location.href) ?? "unknown";
      const result = originalReplaceState.apply(this, args);
      recordNavigation(from, "replaceState");
      return result;
    };
    const onPopState = () => recordNavigation("history", "popstate");
    const onHashChange = () => recordNavigation("hash", "hashchange");
    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onHashChange);
    this.cleanup.push(() => {
      history.pushState = originalPushState;
      history.replaceState = originalReplaceState;
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
    });
  }

  private installClicks(): void {
    const onClick = (event: MouseEvent) => {
      const target =
        event.target instanceof Element
          ? event.target.closest("button,a,[role=button],input,select,textarea")
          : null;
      if (!target) return;
      const descriptor = elementDescriptor(target);
      this.addBreadcrumb({
        type: "ui",
        category: "ui.click",
        message: descriptor,
        level: "info",
        data: { element: descriptor, route: safeNavigationUrl(window.location.href) },
      });
    };
    document.addEventListener("click", onClick, true);
    this.cleanup.push(() => document.removeEventListener("click", onClick, true));
  }

  private installPageLifecycle(): void {
    const recordVisibility = () =>
      this.addBreadcrumb({
        type: "system",
        category: "page.visibility",
        message: `Page became ${document.visibilityState}`,
        level: "info",
        data: { state: document.visibilityState },
      });
    const recordOnline = () =>
      this.addBreadcrumb({
        type: "system",
        category: "network",
        message: "Browser is online",
        level: "info",
        data: { online: true },
      });
    const recordOffline = () =>
      this.addBreadcrumb({
        type: "system",
        category: "network",
        message: "Browser is offline",
        level: "warning",
        data: { online: false },
      });
    const recordPageShow = () => {
      this.sessionStatus = "active";
    };
    const recordPageHide = (event: PageTransitionEvent) => {
      this.sessionStatus = "exited";
      this.addBreadcrumb({
        type: "system",
        category: "page.lifecycle",
        message: "Page hidden",
        level: "info",
        data: { persisted: event.persisted },
      });
    };
    document.addEventListener("visibilitychange", recordVisibility);
    window.addEventListener("online", recordOnline);
    window.addEventListener("offline", recordOffline);
    window.addEventListener("pageshow", recordPageShow);
    window.addEventListener("pagehide", recordPageHide);
    this.cleanup.push(() => {
      document.removeEventListener("visibilitychange", recordVisibility);
      window.removeEventListener("online", recordOnline);
      window.removeEventListener("offline", recordOffline);
      window.removeEventListener("pageshow", recordPageShow);
      window.removeEventListener("pagehide", recordPageHide);
    });
  }

  private async capturePerformance(
    transaction: PerformanceTransactionData,
    measurements: Record<string, number>,
  ): Promise<void> {
    if (this.destroyed || this.options.enabled === false) return;
    let event = buildPerformanceEvent(
      {
        schemaVersion: 1,
        platform: "javascript",
        environment: this.options.environment,
        release: this.options.release,
        tags: { ...this.tags },
        contexts: { ...this.contexts, ...browserContext() },
        featureFlags: { ...this.featureFlags },
        breadcrumbs: [...this.breadcrumbs],
        session: this.session.context(this.sessionStatus),
        user: this.user,
      },
      transaction,
      measurements,
      uuid(),
    );
    event = scrub(event) as PerformanceEvent;
    try {
      const prepared = this.options.beforeSendPerformance
        ? await this.options.beforeSendPerformance(event)
        : event;
      if (prepared) this.performanceTransport.enqueue(prepared);
    } catch {
      // User callbacks cannot affect the host application.
    }
  }

  private async captureMessageWithRequest(
    message: string,
    level: EventLevel,
    request: ErrorEvent["request"],
  ): Promise<string | undefined> {
    return this.capture({ level, message: message.slice(0, MAX_MESSAGE_LENGTH), request });
  }

  private isOwnRequest(url: string | undefined): boolean {
    if (!url || typeof window === "undefined") return false;
    try {
      const pathname = new URL(url, window.location.href).pathname;
      return (
        pathname === new URL(this.options.dsn, window.location.href).pathname ||
        pathname ===
          new URL(
            performanceEndpoint(this.options.dsn, this.options.performanceDsn),
            window.location.href,
          ).pathname ||
        pathname ===
          new URL(replayEndpoint(this.options.dsn, this.options.replayDsn), window.location.href)
            .pathname
      );
    } catch {
      return url === this.options.dsn;
    }
  }

  private shouldPropagateTrace(url: string | undefined): boolean {
    if (!url || typeof window === "undefined") return false;
    try {
      const target = new URL(url, window.location.href);
      if (!this.options.tracePropagationTargets?.length)
        return target.origin === window.location.origin;
      return this.options.tracePropagationTargets.some((matcher) =>
        typeof matcher === "string" ? target.href.startsWith(matcher) : matcher.test(target.href),
      );
    } catch {
      return false;
    }
  }
}

function normalizeFingerprint(fingerprint: string[] | undefined): string[] | undefined {
  const normalized = fingerprint
    ?.map((value) => value.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 10);
  return normalized?.length ? normalized : undefined;
}

function breadcrumbType(category: string | undefined): Breadcrumb["type"] {
  if (!category) return "default";
  if (category.startsWith("http")) return "http";
  if (category.startsWith("navigation")) return "navigation";
  if (category.startsWith("ui")) return "ui";
  if (category.startsWith("console")) return "console";
  if (category.startsWith("error")) return "error";
  if (category.startsWith("page") || category === "network" || category === "session")
    return "system";
  return "default";
}

function elementDescriptor(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const role = element.getAttribute("role");
  const testId = element.getAttribute("data-testid");
  const name = element.getAttribute("name");
  const rawId = element.id;
  const stableId = rawId && !/\d{3,}|[0-9a-f]{8}-/i.test(rawId) ? rawId : undefined;
  const attribute = testId
    ? `[data-testid="${testId.slice(0, 80)}"]`
    : stableId
      ? `#${stableId.slice(0, 80)}`
      : name
        ? `[name="${name.slice(0, 80)}"]`
        : role
          ? `[role="${role.slice(0, 40)}"]`
          : "";
  return `${tag}${attribute}`.slice(0, 200);
}
