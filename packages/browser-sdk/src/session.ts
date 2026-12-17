import type { SessionContext, SessionStatus } from "./types.js";
import { safeNavigationUrl, uuid } from "./utils.js";

interface StoredSession {
  version: 1;
  id: string;
  startedAt: number;
  lastActivityAt: number;
}

export class SessionManager {
  private readonly storage: Storage | undefined;
  private readonly tabStorage: Storage | undefined;
  private readonly storageKey: string;
  private readonly tabStorageKey: string;
  private readonly idleTimeoutMs: number;
  private record: StoredSession;
  private tabId: string;
  private sequence: number;

  constructor(storageKey: string, idleTimeoutMs: number) {
    this.storageKey = `${storageKey}:session`;
    this.tabStorageKey = `${storageKey}:tab`;
    this.idleTimeoutMs = Math.max(60_000, idleTimeoutMs);
    this.storage = storage("localStorage");
    this.tabStorage = storage("sessionStorage");
    this.record = this.readSession() ?? this.createSession();
    this.tabId = this.readTabId() ?? uuid();
    this.sequence = this.readSequence();
    this.persist();
  }

  nextSequence(): number {
    this.sequence += 1;
    this.touch();
    this.persistTab();
    return this.sequence;
  }

  touch(): void {
    const now = Date.now();
    const latest = this.readSession();
    if (!latest || now - latest.lastActivityAt > this.idleTimeoutMs) {
      this.record = this.createSession();
      this.sequence = 0;
    } else {
      this.record = latest;
      this.record.lastActivityAt = now;
    }
    this.persist();
  }

  context(status: SessionStatus = "active"): SessionContext {
    const sequence = this.nextSequence();
    return {
      id: this.record.id,
      tabId: this.tabId,
      startedAt: this.record.startedAt,
      lastActivityAt: this.record.lastActivityAt,
      sequence,
      status,
      route: typeof window === "undefined" ? undefined : safeNavigationUrl(window.location.href),
    };
  }

  get id(): string {
    return this.record.id;
  }

  private createSession(): StoredSession {
    const now = Date.now();
    return { version: 1, id: uuid(), startedAt: now, lastActivityAt: now };
  }

  private readSession(): StoredSession | undefined {
    try {
      const raw = this.storage?.getItem(this.storageKey);
      if (!raw) return undefined;
      const value = JSON.parse(raw) as Partial<StoredSession>;
      if (
        value.version !== 1 ||
        typeof value.id !== "string" ||
        !Number.isFinite(value.startedAt) ||
        !Number.isFinite(value.lastActivityAt)
      )
        return undefined;
      return value as StoredSession;
    } catch {
      return undefined;
    }
  }

  private readTabId(): string | undefined {
    try {
      return this.tabStorage?.getItem(this.tabStorageKey) || undefined;
    } catch {
      return undefined;
    }
  }

  private readSequence(): number {
    try {
      const value = Number(this.tabStorage?.getItem(`${this.tabStorageKey}:sequence`));
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  private persist(): void {
    try {
      this.storage?.setItem(this.storageKey, JSON.stringify(this.record));
    } catch {
      // Storage can be unavailable in privacy mode; the in-memory session remains valid.
    }
    this.persistTab();
  }

  private persistTab(): void {
    try {
      this.tabStorage?.setItem(this.tabStorageKey, this.tabId);
      this.tabStorage?.setItem(`${this.tabStorageKey}:sequence`, String(this.sequence));
    } catch {
      // Session storage is an optimization, not a requirement.
    }
  }
}

function storage(key: "localStorage" | "sessionStorage"): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window[key];
  } catch {
    return undefined;
  }
}
