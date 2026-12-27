export type EventLevel = "fatal" | "error" | "warning" | "info" | "debug";

export interface StackFrame {
  filename?: string;
  function?: string;
  lineno?: number;
  colno?: number;
  module?: string;
  package?: string;
  inApp?: boolean;
  native?: boolean;
}

export interface RequestContext {
  url?: string;
  method?: string;
  statusCode?: number;
  queryString?: string;
  headers?: Record<string, string>;
  route?: string;
  clientIp?: string;
}

export interface CaptureOptions {
  level?: EventLevel;
  mechanism?: string;
  handled?: boolean;
  request?: RequestContext;
  tags?: Record<string, string>;
  contexts?: Record<string, unknown>;
}

export interface TransactionOptions {
  name: string;
  op?: string;
  traceId?: string;
  parentSpanId?: string;
  request?: RequestContext;
}

export interface Transport {
  send(payload: string, signal?: AbortSignal): Promise<void>;
  sendPerformance?(payload: string, signal?: AbortSignal): Promise<void>;
}

export interface QueueItem {
  eventId: string;
  payload: string;
  signal?: "error" | "performance";
  attempts: number;
  nextAttemptAt: number;
}

export interface NodeOptions {
  projectKey: string;
  dsn?: string;
  /** @deprecated Use `dsn`. Kept because earlier docs used this name. */
  endpoint?: string;
  environment?: string;
  release?: string;
  queuePath?: string;
  maxQueueSize?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  trustedProxies?: string[];
  transport?: Transport;
  startWorker?: boolean;
  flushTimeoutMs?: number;
}

export interface ErrorEvent {
  schemaVersion: 1;
  eventId: string;
  timestamp: number;
  level: EventLevel;
  platform: "node";
  environment?: string;
  release?: string;
  message?: string;
  exception?: {
    kind?: string;
    value?: string;
    module?: string;
    threadId?: string;
    mechanism?: string;
    handled?: boolean;
    stacktrace?: { frames: StackFrame[] };
  };
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  breadcrumbs: Array<Record<string, unknown>>;
  featureFlags: Record<string, string>;
  user?: Record<string, unknown>;
  request?: RequestContext;
  transaction?: {
    name: string;
    op: string;
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    startTimestamp: number;
    endTimestamp?: number;
    status?: string;
  };
}
