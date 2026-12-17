interface TransportEvent {
  schemaVersion: number;
  eventId: string;
}

interface QueueItem<T extends TransportEvent> {
  event: T;
  attempts: number;
  nextAttemptAt: number;
}

interface TransportOptions {
  dsn: string;
  projectKey?: string;
  maxQueueSize: number;
  maxRetries: number;
  retryDelayMs: number;
  flushIntervalMs: number;
  storageKey: string;
}

type SendResult = "sent" | "retry" | "discard";

const STORAGE_VERSION = 1;

export class EventTransport<T extends TransportEvent> {
  private readonly options: TransportOptions;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly queue: QueueItem<T>[] = [];
  private readonly storage: Storage | undefined;
  private readonly onOnline = () => {
    void this.flush(true);
  };
  private readonly onPageHide = () => {
    void this.flush(true);
  };
  private timer: number | undefined;
  private retryTimer: number | undefined;
  private flushing = false;
  private destroyed = false;

  constructor(options: TransportOptions) {
    this.options = options;
    this.fetchImpl =
      typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined;
    this.storage = this.getStorage();
    this.restore();
    const firstItem = this.queue[0];
    if (firstItem) {
      const nextAttemptAt = firstItem.nextAttemptAt;
      if (nextAttemptAt > Date.now()) this.scheduleRetry(nextAttemptAt - Date.now());
      else void this.flush();
    }

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onOnline);
      window.addEventListener("pagehide", this.onPageHide);
      if (options.flushIntervalMs > 0) {
        this.timer = window.setInterval(() => {
          void this.flush();
        }, options.flushIntervalMs);
      }
    }
  }

  get size(): number {
    return this.queue.length;
  }

  enqueue(event: T): void {
    if (this.destroyed || this.queue.some((item) => item.event.eventId === event.eventId)) return;
    this.queue.push({ event, attempts: 0, nextAttemptAt: Date.now() });
    while (this.queue.length > this.options.maxQueueSize) this.queue.shift();
    this.persist();
    void this.flush();
  }

  async flush(force = false): Promise<void> {
    if (this.destroyed || this.flushing || !this.queue.length) return;
    this.flushing = true;
    try {
      while (this.queue.length && !this.destroyed) {
        const item = this.queue[0];
        if (!item) break;
        if (!force && item.nextAttemptAt > Date.now()) break;
        const result = await this.send(item);
        if (result === "sent" || result === "discard") {
          this.queue.shift();
          this.persist();
          force = false;
          continue;
        }

        item.attempts += 1;
        if (item.attempts >= this.options.maxRetries) {
          this.queue.shift();
        } else {
          item.nextAttemptAt = Date.now() + this.options.retryDelayMs * 2 ** (item.attempts - 1);
          this.scheduleRetry(item.nextAttemptAt - Date.now());
        }
        this.persist();
        break;
      }
    } finally {
      this.flushing = false;
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onOnline);
      window.removeEventListener("pagehide", this.onPageHide);
      if (this.timer !== undefined) window.clearInterval(this.timer);
      if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer);
    }
  }

  private async send(item: QueueItem<T>): Promise<SendResult> {
    if (!this.fetchImpl) return "retry";
    try {
      const response = await this.fetchImpl(this.options.dsn, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.options.projectKey ? { "x-ashkar-project-key": this.options.projectKey } : {}),
        },
        body: JSON.stringify(item.event),
        keepalive: true,
      });
      if (response.ok) return "sent";
      if (
        response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500
      )
        return "retry";
      return "discard";
    } catch {
      return "retry";
    }
  }

  private getStorage(): Storage | undefined {
    if (typeof window === "undefined") return undefined;
    try {
      return window.localStorage;
    } catch {
      return undefined;
    }
  }

  private restore(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(this.options.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { version?: number; items?: QueueItem<T>[] };
      if (parsed.version !== STORAGE_VERSION || !Array.isArray(parsed.items)) return;
      for (const item of parsed.items.slice(-this.options.maxQueueSize)) {
        if (item?.event?.eventId && item.event.schemaVersion === 1)
          this.queue.push({
            event: item.event,
            attempts: Number.isFinite(item.attempts) ? item.attempts : 0,
            nextAttemptAt: Number.isFinite(item.nextAttemptAt) ? item.nextAttemptAt : Date.now(),
          });
      }
    } catch {
      // A broken or unavailable local queue must never affect the application.
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      if (!this.queue.length) {
        this.storage.removeItem(this.options.storageKey);
        return;
      }
      this.storage.setItem(
        this.options.storageKey,
        JSON.stringify({ version: STORAGE_VERSION, items: this.queue }),
      );
    } catch {
      // Quota and privacy-mode failures are intentionally ignored.
    }
  }

  private scheduleRetry(delay: number): void {
    if (typeof window === "undefined" || this.destroyed || this.retryTimer !== undefined) return;
    this.retryTimer = window.setTimeout(
      () => {
        this.retryTimer = undefined;
        void this.flush();
      },
      Math.max(0, delay),
    );
  }
}
