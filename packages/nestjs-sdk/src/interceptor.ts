import { resolveClientIp, scrubRequest } from "@ashkarhq/node";
import type { AshkarService } from "./service.js";
import type {
  NestExecutionContext,
  NestCallHandler,
  NestRequestLike,
  NestResponseLike,
} from "./types.js";

function requestContext(request: NestRequestLike, response: NestResponseLike) {
  return scrubRequest({
    url: request.originalUrl ?? request.url,
    method: request.method,
    headers: Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([key, value]) => [
        key,
        Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
      ]),
    ),
    route: request.route?.path,
    statusCode: response.statusCode,
    clientIp: resolveClientIp(
      request.socket?.remoteAddress,
      typeof request.headers?.["x-forwarded-for"] === "string"
        ? request.headers["x-forwarded-for"]
        : undefined,
      [],
    ),
  });
}

export class AshkarInterceptor {
  constructor(
    private readonly client: Pick<AshkarService, "startTransaction" | "captureException">,
  ) {}
  intercept(context: NestExecutionContext, next: NestCallHandler): unknown {
    const http = context.switchToHttp();
    const request = http.getRequest();
    const response = http.getResponse();
    const name = `${request.method ?? "REQUEST"} ${request.route?.path ?? request.originalUrl ?? request.url ?? "request"}`;
    const transaction = this.client.startTransaction({
      name,
      op: "http.server",
      request: requestContext(request, response),
    });
    const result = next.handle();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      return (result as Promise<unknown>)
        .then((value) => {
          transaction.finish("ok");
          return value;
        })
        .catch((error: unknown) => {
          transaction.finish("error");
          void this.client.captureException(
            error instanceof Error ? error : new Error(String(error)),
            { mechanism: "nestjs", handled: false, request: requestContext(request, response) },
          );
          throw error;
        });
    }
    transaction.finish("ok");
    return result;
  }
}
