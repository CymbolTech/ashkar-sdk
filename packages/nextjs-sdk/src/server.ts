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

function requestContext(request: Request, route?: string, statusCode?: number): RequestContext {
  return {
    url: request.url,
    method: request.method,
    route,
    statusCode,
    headers: Object.fromEntries(request.headers.entries()),
  };
}

export function initNextServer(options: NextServerOptions): AshkarNodeClient {
  return init(options);
}

export function captureServerException(
  client: Pick<AshkarNodeClient, "captureException">,
  error: unknown,
  request: Request,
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
    onError: (error: unknown, request: Request, route?: string) =>
      captureServerException(client, error, request, { route }),
    flush: () => client.flush(),
    close: () => client.close(),
  };
}
