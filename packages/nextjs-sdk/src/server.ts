import { init } from "@ashkarhq/node";
import type { AshkarNodeClient, CaptureOptions, NodeOptions, RequestContext } from "@ashkarhq/node";

export type NextServerOptions = NodeOptions;
export interface NextRouteOptions {
  route?: string;
  captureResponseStatus?: boolean;
}
export type NextRouteHandler<T extends Response = Response> = (
  request: Request,
  ...args: unknown[]
) => T | Promise<T>;

/** The request object Next.js passes to `onRequestError` in `instrumentation.ts`. */
export interface NextRequestErrorRequest {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

/** The context object Next.js passes to `onRequestError` in `instrumentation.ts`. */
export interface NextRequestErrorContext {
  routerKind?: string;
  routePath?: string;
  routeType?: string;
  renderSource?: string;
  revalidateReason?: string;
  renderType?: string;
}

export type NextRequestLike = Request | NextRequestErrorRequest;

function isFetchRequest(request: NextRequestLike): request is Request {
  return "url" in request && typeof request.url === "string";
}

// Next.js hands over a Fetch `Headers` object in route handlers and a plain object (Node's
// IncomingHttpHeaders) in `onRequestError`. Read both, and never throw while reporting an error.
function headerRecord(headers: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  if (!headers || typeof headers !== "object") return record;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") record[key] = value;
    else if (Array.isArray(value)) record[key] = value.map(String).join(", ");
  }
  return record;
}

function requestContext(
  request: NextRequestLike,
  route?: string,
  statusCode?: number,
): RequestContext {
  try {
    return {
      url: isFetchRequest(request) ? request.url : request.path,
      method: request.method,
      route,
      statusCode,
      headers: headerRecord(request.headers),
    };
  } catch {
    return { route, statusCode };
  }
}

export function initNextServer(options: NextServerOptions): AshkarNodeClient {
  return init(options);
}

export function captureServerException(
  client: Pick<AshkarNodeClient, "captureException">,
  error: unknown,
  request: NextRequestLike,
  options: NextRouteOptions = {},
): Promise<string | undefined> {
  const normalized = error instanceof Error ? error : new Error(String(error));
  const capture: CaptureOptions = {
    mechanism: "nextjs",
    handled: false,
    request: requestContext(request, options.route),
  };
  return client.captureException(normalized, capture);
}

/**
 * Reports an error from Next.js's `onRequestError` hook:
 *
 *   export const onRequestError = (error, request, context) =>
 *     captureRequestError(ashkar, error, request, context);
 */
export function captureRequestError(
  client: Pick<AshkarNodeClient, "captureException">,
  error: unknown,
  request: NextRequestErrorRequest,
  context: NextRequestErrorContext = {},
): Promise<string | undefined> {
  const normalized = error instanceof Error ? error : new Error(String(error));
  const tags: Record<string, string> = {};
  for (const [key, value] of Object.entries(context)) {
    if (typeof value === "string" && value) tags[`next.${key}`] = value;
  }
  return client.captureException(normalized, {
    mechanism: "onRequestError",
    handled: false,
    request: requestContext(request, context.routePath),
    tags,
  });
}

export function withAshkarRoute<T extends Response>(
  client: Pick<AshkarNodeClient, "captureException">,
  handler: NextRouteHandler<T>,
  options: NextRouteOptions = {},
) {
  return async (request: Request, ...args: unknown[]): Promise<T> => {
    try {
      return await handler(request, ...args);
    } catch (error) {
      await captureServerException(client, error, request, options);
      throw error;
    }
  };
}

export function registerNextInstrumentation(
  client: Pick<AshkarNodeClient, "captureException" | "flush" | "close">,
) {
  return {
    onRequest: (request: Request, route?: string) => ({ request, route }),
    onError: (error: unknown, request: NextRequestLike, route?: string) =>
      captureServerException(client, error, request, { route }),
    flush: () => client.flush(),
    close: () => client.close(),
  };
}
