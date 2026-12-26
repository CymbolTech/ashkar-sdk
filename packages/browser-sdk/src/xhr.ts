import { requestDetails } from "./utils.js";

type RequestTiming = { finish: (statusCode?: number, failed?: boolean) => void };

export interface XhrRequestStart {
  method: string;
  url?: string;
}

export interface XhrRequestEnd extends XhrRequestStart {
  /** 0 when the request failed without a response (network error, abort, CORS). */
  status: number;
  durationMs: number;
}

export interface XhrHooks {
  isOwnRequest(url: string | undefined): boolean;
  traceparent(url: string | undefined): string | undefined;
  startTiming(method: string, url: string): RequestTiming | undefined;
  onStart(request: XhrRequestStart): void;
  onEnd(request: XhrRequestEnd): void;
}

interface TrackedRequest {
  url?: string;
  method?: string;
  sent: boolean;
  own: boolean;
  startedAt: number;
  timing?: RequestTiming;
}

type XhrPrototype = Pick<XMLHttpRequest, "open" | "send">;

/**
 * Records XHR requests as start/end pairs.
 *
 * The `loadend` listener is added in `open()`, not in `send()`. Libraries such as axios assign
 * `xhr.onloadend` between `open()` and `send()` and reject their promise inside it, and the app
 * usually reports that rejection right away. A listener added in `send()` would run after the
 * library's handler, so the reported error would miss the response it failed on.
 */
export function instrumentXhr(prototype: XhrPrototype, hooks: XhrHooks): () => void {
  const originalOpen = prototype.open;
  const originalSend = prototype.send;
  const requests = new WeakMap<XMLHttpRequest, TrackedRequest>();

  const finish = (xhr: XMLHttpRequest) => {
    const request = requests.get(xhr);
    if (!request?.sent) return;
    request.sent = false;
    if (request.own) return;
    const status = xhr.status;
    const method = request.method ?? "GET";
    request.timing?.finish(status || undefined, status === 0);
    hooks.onEnd({ method, url: request.url, status, durationMs: Date.now() - request.startedAt });
  };

  prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const details = requestDetails(url, { method });
    const previous = requests.get(this);
    requests.set(this, { ...details, sent: false, own: false, startedAt: 0 });
    // Reused XHR objects call open() again; one listener per object reads the latest request.
    if (!previous) this.addEventListener("loadend", () => finish(this));
    return (originalOpen as unknown as (...args: unknown[]) => void).call(
      this,
      method,
      url,
      ...rest,
    );
  } as typeof originalOpen;

  prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const request = requests.get(this);
    if (request) {
      const method = request.method ?? "GET";
      request.sent = true;
      request.startedAt = Date.now();
      request.own = hooks.isOwnRequest(request.url);
      if (!request.own) {
        request.timing = request.url ? hooks.startTiming(method, request.url) : undefined;
        const traceparent = hooks.traceparent(request.url);
        if (traceparent) {
          try {
            this.setRequestHeader("traceparent", traceparent);
          } catch {
            /* Cross-origin policy may reject custom headers. */
          }
        }
        hooks.onStart({ method, url: request.url });
      }
    }
    return (
      originalSend as unknown as (body?: Document | XMLHttpRequestBodyInit | null) => void
    ).call(this, body);
  } as typeof originalSend;

  return () => {
    prototype.open = originalOpen;
    prototype.send = originalSend;
  };
}
