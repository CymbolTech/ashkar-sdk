export type EventLevel = "fatal" | "error" | "warning" | "info" | "debug";
export type SessionStatus = "active" | "exited" | "crashed";
export type PerformanceStatus = "ok" | "error" | "cancelled" | "unknown";
export type BreadcrumbType =
  "default" | "navigation" | "http" | "ui" | "console" | "system" | "error";

export interface SessionContext {
  id: string;
  tabId: string;
  startedAt: number;
  lastActivityAt: number;
  sequence: number;
  status?: SessionStatus;
  route?: string;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
}

export interface StackFrame {
  filename?: string;
  function?: string;
  lineno?: number;
  colno?: number;
  source?: string;
  symbolicated?: boolean;
  sourceMapId?: string;
  generatedFilename?: string;
  generatedFunction?: string;
  generatedLineno?: number;
  generatedColno?: number;
}

export interface ErrorEvent {
  schemaVersion: 1;
  eventId: string;
  timestamp: number;
  level: EventLevel;
  platform: "javascript";
  environment?: string;
  release?: string;
  fingerprint?: string[];
  message?: string;
  exception?: {
    kind?: string;
    value?: string;
    stacktrace?: { frames: StackFrame[] };
  };
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  breadcrumbs: Breadcrumb[];
  session?: SessionContext;
  trace?: TraceContext;
  featureFlags: Record<string, string>;
  /** ipAddress is populated by Ashkar ingestion; browser values are overwritten. */
  user?: { id?: string; username?: string; email?: string; ipAddress?: string };
  request?: { url?: string; method?: string; statusCode?: number };
}

export interface Breadcrumb {
  id?: string;
  timestamp?: number;
  sequence?: number;
  type?: BreadcrumbType;
  category?: string;
  message?: string;
  level?: EventLevel;
  data?: Record<string, unknown>;
}

export interface PerformanceSpanData {
  spanId: string;
  parentSpanId?: string;
  op: string;
  description: string;
  startTimestamp: number;
  endTimestamp: number;
  status: PerformanceStatus;
  data: Record<string, unknown>;
}

export interface PerformanceTransactionData {
  name: string;
  op: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startTimestamp: number;
  endTimestamp: number;
  status: PerformanceStatus;
  spans: PerformanceSpanData[];
}

export interface PerformanceEvent {
  schemaVersion: 1;
  eventId: string;
  timestamp: number;
  platform: "javascript";
  environment?: string;
  release?: string;
  transaction: PerformanceTransactionData;
  measurements: Record<string, number>;
  tags: Record<string, string>;
  contexts: Record<string, unknown>;
  featureFlags: Record<string, string>;
  breadcrumbs: Breadcrumb[];
  session?: SessionContext;
  user?: ErrorEvent["user"];
}

export interface ReplayEvent {
  type: number;
  timestamp: number;
  data: unknown;
}

export interface ReplaySegment {
  schemaVersion: 1 | 2;
  eventId: string;
  replayId: string;
  sequence: number;
  startedAt: number;
  endedAt: number;
  isFinal: boolean;
  beforeErrorMs: number;
  afterErrorMs: number;
  environment?: string;
  release?: string;
  initialUrl?: string;
  session: SessionContext;
  user?: ErrorEvent["user"];
  contexts: Record<string, unknown>;
  errorEventIds: string[];
  events: ReplayEvent[];
}

export interface StartTransactionOptions {
  name: string;
  op?: string;
  traceId?: string;
  parentSpanId?: string;
  startTimestamp?: number;
}

export interface StartSpanOptions {
  op: string;
  description: string;
  data?: Record<string, unknown>;
  startTimestamp?: number;
}

export interface AshkarOptions {
  dsn: string;
  projectKey?: string;
  environment?: string;
  release?: string;
  /** Stable custom grouping components. Prefer business concepts over IDs. */
  fingerprint?: string[];
  sampleRate?: number;
  enabled?: boolean;
  maxBreadcrumbs?: number;
  maxQueueSize?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  flushIntervalMs?: number;
  maxEventsPerMinute?: number;
  sessionIdleTimeoutMs?: number;
  enablePerformance?: boolean;
  tracesSampleRate?: number;
  slowRequestThresholdMs?: number;
  pageLoadTransactionTimeoutMs?: number;
  performanceDsn?: string;
  /** Privacy-first session replay. Disabled unless explicitly enabled. */
  enableReplay?: boolean;
  /** Fraction of sessions that continuously upload replay segments. */
  replaySessionSampleRate?: number;
  /** Fraction of error events that promote the in-memory buffer to a replay. */
  replayOnErrorSampleRate?: number;
  replayBufferMs?: number;
  /** Continue recording briefly after an error so the resulting failure state is visible. */
  replayAfterErrorMs?: number;
  replayFlushIntervalMs?: number;
  replayMaxSegmentEvents?: number;
  replayMaskTextSelector?: string;
  replayBlockSelector?: string;
  replayDsn?: string;
  tracePropagationTargets?: Array<string | RegExp>;
  beforeSend?: (event: ErrorEvent) => ErrorEvent | null | Promise<ErrorEvent | null>;
  beforeSendPerformance?: (
    event: PerformanceEvent,
  ) => PerformanceEvent | null | Promise<PerformanceEvent | null>;
  captureGlobalErrors?: boolean;
  captureUnhandledRejections?: boolean;
  captureFetch?: boolean;
  captureXHR?: boolean;
  captureConsole?: boolean;
  captureNavigation?: boolean;
  captureClicks?: boolean;
  capturePageLifecycle?: boolean;
  captureFailedRequests?: boolean;
  storageKey?: string;
}
