import { init } from "@ashkarhq/node";
import type { AshkarNodeClient } from "@ashkarhq/node";
import type { CaptureOptions, NodeOptions, TransactionOptions } from "@ashkarhq/node";

export class AshkarService {
  readonly client: AshkarNodeClient;
  constructor(clientOrOptions: AshkarNodeClient | NodeOptions) {
    this.client =
      "captureException" in clientOrOptions
        ? (clientOrOptions as AshkarNodeClient)
        : init(clientOrOptions);
  }
  captureException(error: Error, options?: CaptureOptions): Promise<string | undefined> {
    return this.client.captureException(error, options);
  }
  captureMessage(message: string, level?: CaptureOptions["level"]): Promise<string | undefined> {
    return this.client.captureMessage(message, level);
  }
  startTransaction(options: TransactionOptions) {
    return this.client.startTransaction(options);
  }
  setUser(user: Record<string, unknown> | undefined): void {
    this.client.setUser(user);
  }
  setTag(key: string, value: string): void {
    this.client.setTag(key, value);
  }
  setContext(key: string, value: unknown): void {
    this.client.setContext(key, value);
  }
  addBreadcrumb(value: Record<string, unknown>): void {
    this.client.addBreadcrumb(value);
  }
  flush(): Promise<void> {
    return this.client.flush();
  }
  close(): Promise<void> {
    return this.client.close();
  }
  async onApplicationShutdown(): Promise<void> {
    await this.flush();
    await this.close();
  }
}
