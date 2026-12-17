import type { NodeOptions, RequestContext, Transport } from "@ashkarhq/node";

export interface NestExecutionContext {
  switchToHttp(): { getRequest(): NestRequestLike; getResponse(): NestResponseLike };
  getClass?(): { name?: string };
  getHandler?(): { name?: string };
}

export interface NestRequestLike {
  method?: string;
  originalUrl?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  route?: { path?: string };
}

export interface NestResponseLike {
  statusCode?: number;
}
export interface NestCallHandler {
  handle(): unknown;
}
export interface NestAsyncOptions extends NodeOptions {
  imports?: unknown[];
  providers?: unknown[];
  inject?: unknown[];
  useFactory?: (...args: unknown[]) => NodeOptions | Promise<NodeOptions>;
}
export interface NestFilterOptions {
  delegate?: (exception: unknown, host: NestExecutionContext) => void;
}
export type NestRequestContext = RequestContext;
export type { Transport };
