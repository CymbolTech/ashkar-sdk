import type { AshkarNodeClient, AshkarTransaction } from "@ashkarhq/node";
import { resolveClientIp, scrubRequest } from "@ashkarhq/node";

export interface ExpressRequestLike {
  method?: string;
  originalUrl?: string;
  url?: string;
  route?: { path?: string };
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  ip?: string;
}

export interface ExpressResponseLike {
  statusCode?: number;
  on?: (event: "finish" | "close", listener: () => void) => void;
}

export type ExpressNext = (error?: unknown) => void;
export type ExpressClient = Pick<AshkarNodeClient, "startTransaction" | "captureException">;

export interface ExpressOptions {
  trustedProxies?: string[];
  route?: (request: ExpressRequestLike) => string | undefined;
  transactionName?: (request: ExpressRequestLike) => string;
}

function headerValue(request: ExpressRequestLike, name: string): string | undefined {
  const value = request.headers?.[name] ?? request.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function requestContext(
  request: ExpressRequestLike,
  response?: ExpressResponseLike,
  options: ExpressOptions = {},
) {
  const route = options.route?.(request) ?? request.route?.path;
  const peer = request.socket?.remoteAddress ?? request.ip;
  return scrubRequest({
    url: request.originalUrl ?? request.url,
    method: request.method,
    route,
    statusCode: response?.statusCode,
    headers: Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([key, value]) => [
        key,
        Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
      ]),
    ),
    clientIp: resolveClientIp(
      peer,
      headerValue(request, "x-forwarded-for"),
      options.trustedProxies,
    ),
  });
}

export function ashkarRequest(client: ExpressClient, options: ExpressOptions = {}) {
  return (request: ExpressRequestLike, response: ExpressResponseLike, next: ExpressNext): void => {
    const route =
      options.route?.(request) ??
      request.route?.path ??
      request.originalUrl ??
      request.url ??
      "request";
    const transaction: AshkarTransaction = client.startTransaction({
      name: options.transactionName?.(request) ?? `${request.method ?? "REQUEST"} ${route}`,
      op: "http.server",
      request: requestContext(request, response, options),
    });
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      transaction.finish((response.statusCode ?? 200) >= 500 ? "error" : "ok");
    };
    response.on?.("finish", finish);
    response.on?.("close", finish);
    next();
  };
}

export function ashkarError(client: ExpressClient, options: ExpressOptions = {}) {
  return (
    error: unknown,
    request: ExpressRequestLike,
    response: ExpressResponseLike,
    next: ExpressNext,
  ): void => {
    const normalized = error instanceof Error ? error : new Error(String(error));
    void client.captureException(normalized, {
      mechanism: "express",
      handled: false,
      request: requestContext(request, response, options),
    });
    next(error);
  };
}

export { requestContext };
