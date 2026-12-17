import { appendFile, readFile, writeFile } from "node:fs/promises";
import type { QueueItem } from "./types.js";

export class MemoryQueue {
  private readonly items: QueueItem[] = [];
  constructor(private readonly maxSize: number) {}
  push(item: QueueItem): void {
    this.items.push(item);
    while (this.items.length > Math.max(1, this.maxSize)) this.items.shift();
  }
  remove(eventId: string): void {
    const index = this.items.findIndex((item) => item.eventId === eventId);
    if (index >= 0) this.items.splice(index, 1);
  }
  values(): QueueItem[] {
    return this.items.map((item) => ({ ...item }));
  }
  size(): number {
    return this.items.length;
  }
  next(now = Date.now()): QueueItem | undefined {
    return this.items.find((item) => item.nextAttemptAt <= now);
  }
}

export class DurableQueue extends MemoryQueue {
  private loaded = false;
  constructor(
    maxSize: number,
    private readonly path?: string,
  ) {
    super(maxSize);
  }
  async load(): Promise<void> {
    if (this.loaded || !this.path) return;
    this.loaded = true;
    try {
      const text = await readFile(this.path, "utf8");
      for (const line of text.split("\n").filter(Boolean)) {
        try {
          this.push(JSON.parse(line) as QueueItem);
        } catch {
          /* discard corrupt queue rows */
        }
      }
    } catch {
      /* a missing queue is an empty queue */
    }
  }
  async persist(): Promise<void> {
    if (!this.path) return;
    const rows = `${this.values()
      .map((item) => JSON.stringify(item))
      .join("\n")}\n`;
    await writeFile(this.path, rows, "utf8").catch(() => undefined);
  }
  override push(item: QueueItem): void {
    super.push(item);
    if (this.path) void appendFile(this.path, `${JSON.stringify(item)}\n`).catch(() => undefined);
  }
}
