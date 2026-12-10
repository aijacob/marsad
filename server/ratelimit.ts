// Token bucket per client and per bucket name. Memory is bounded: when the
// table fills up, idle entries are swept first and the oldest go after that,
// so a flood of spoofed addresses cannot grow it without limit.

interface Bucket {
  tokens: number;
  updated: number;
}

export interface Limit {
  /** requests allowed per window */
  limit: number;
  /** window in ms */
  windowMs: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private readonly maxEntries = 50_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns 0 when allowed, otherwise the number of seconds to wait. */
  take(key: string, { limit, windowMs }: Limit): number {
    const t = this.now();
    const rate = limit / windowMs;
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxEntries) this.sweep(t, windowMs);
      b = { tokens: limit, updated: t };
      this.buckets.set(key, b);
    } else {
      b.tokens = Math.min(limit, b.tokens + (t - b.updated) * rate);
      b.updated = t;
      // Refresh insertion order so the oldest-first eviction stays LRU-ish.
      this.buckets.delete(key);
      this.buckets.set(key, b);
    }
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000));
  }

  get size(): number {
    return this.buckets.size;
  }

  private sweep(t: number, windowMs: number): void {
    for (const [k, b] of this.buckets) {
      if (t - b.updated > windowMs) this.buckets.delete(k);
    }
    // Still full: drop the oldest tenth.
    if (this.buckets.size >= this.maxEntries) {
      const drop = Math.ceil(this.maxEntries / 10);
      let i = 0;
      for (const k of this.buckets.keys()) {
        if (i++ >= drop) break;
        this.buckets.delete(k);
      }
    }
  }
}
