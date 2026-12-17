import type { Transport } from "./types.js";

export class FetchTransport implements Transport {
  constructor(
    private readonly endpoint: string,
    private readonly projectKey: string,
    private readonly timeoutMs = 2_000,
  ) {}
  async send(payload: string, signal?: AbortSignal): Promise<void> {
    await this.sendTo("/api/v1/events", payload, signal);
  }
  async sendPerformance(payload: string, signal?: AbortSignal): Promise<void> {
    await this.sendTo("/api/v1/performance", payload, signal);
  }
  private async sendTo(path: string, payload: string, signal?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await fetch(this.endpoint.replace(/\/$/, "") + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "ashkar-node/0.1.0",
          "x-ashkar-project-key": this.projectKey,
        },
        body: payload,
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error(`Ashkar returned HTTP ${response.status}`) as Error & {
          retryable?: boolean;
        };
        error.retryable = response.status === 429 || response.status >= 500;
        throw error;
      }
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
  }
}
