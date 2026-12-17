import { resolveClientIp, scrubRequest } from "@ashkarhq/node";
import type { AshkarService } from "./service.js";
import type { NestExecutionContext, NestFilterOptions } from "./types.js";

export class AshkarExceptionFilter {
  constructor(
    private readonly client: Pick<AshkarService, "captureException">,
    private readonly options: NestFilterOptions = {},
  ) {}
  catch(exception: unknown, host: NestExecutionContext): void {
    const http = host.switchToHttp();
    const request = http.getRequest();
    const response = http.getResponse();
    const forwarded = request.headers?.["x-forwarded-for"];
    const headers = Object.fromEntries(
      Object.entries(request.headers ?? {}).map(([key, value]) => [
        key,
        Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
      ]),
    );
    void this.client.captureException(
      exception instanceof Error ? exception : new Error(String(exception)),
      {
        mechanism: "nestjs",
        handled: false,
        request: scrubRequest({
          url: request.originalUrl ?? request.url,
          method: request.method,
          headers,
          route: request.route?.path,
          statusCode: response.statusCode,
          clientIp: resolveClientIp(
            request.socket?.remoteAddress,
            typeof forwarded === "string" ? forwarded : undefined,
            [],
          ),
        }),
      },
    );
    this.options.delegate?.(exception, host);
  }
}
