import * as crypto from "node:crypto";

/**
 * Time-based message deduplication cache.
 * Prevents the same message from being processed twice within a TTL window.
 */
export class MessageDedup {
  private seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 60_000) {
    this.ttlMs = ttlMs;
  }

  /**
   * Generate a stable ID for a message based on its content and approximate time.
   */
  makeId(text: string, senderHint?: string): string {
    const payload = `${senderHint ?? ""}:${text}`;
    return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
  }

  /**
   * Returns true if the message was already seen (duplicate).
   * Otherwise marks it as seen and returns false.
   */
  isDuplicate(id: string): boolean {
    this.prune();
    if (this.seen.has(id)) {
      return true;
    }
    this.seen.set(id, Date.now());
    return false;
  }

  private prune(): void {
    const cutoff = Date.now() - this.ttlMs;
    for (const [id, ts] of this.seen) {
      if (ts < cutoff) {
        this.seen.delete(id);
      }
    }
  }

  clear(): void {
    this.seen.clear();
  }
}
