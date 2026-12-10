import type { SourceHealth, SourceId, SourceState } from '../shared/types.js';
import { UpstreamError } from './upstream.js';

/** A refresh result with a count of upstream records that failed validation. */
export interface Loaded<T> {
  items: T[];
  rejected: number;
}

export interface SourceDef<T> {
  id: SourceId;
  name: string;
  publisher: string;
  /** refresh interval in ms */
  every: number;
  /** data older than this is shown as stale */
  staleAfter: number;
  load: () => Promise<T[] | Loaded<T>>;
  /** fetched per request rather than on a timer */
  onDemand?: boolean;
}

interface Slot<T> {
  def: SourceDef<T>;
  items: T[];
  updatedAt: number | null;
  checkedAt: number | null;
  lastError?: string;
  failures: number;
  /** item count for on-demand sources, which keep no items here */
  count?: number;
  rejected?: number;
  timer?: NodeJS.Timeout;
  inflight?: Promise<void>;
}

const MAX_BACKOFF = 30 * 60_000;

/**
 * Holds the latest good copy of every polled source. Visitors only ever read
 * from here, so traffic to this server never turns into traffic to upstream
 * publishers. A failed refresh keeps the last good data and says so.
 */
export class SourceStore {
  private slots = new Map<SourceId, Slot<unknown>>();
  private running = false;
  /** Told when a source goes down, or comes back after being down. */
  onChange: ((id: SourceId, ok: boolean, error?: string) => void) | null = null;

  constructor(private now: () => number = Date.now) {}

  register<T>(def: SourceDef<T>): void {
    this.slots.set(def.id, {
      def: def as SourceDef<unknown>,
      items: [],
      updatedAt: null,
      checkedAt: null,
      failures: 0,
    });
  }

  items<T>(id: SourceId): T[] {
    return (this.slots.get(id)?.items ?? []) as T[];
  }

  has(id: SourceId): boolean {
    return this.slots.has(id);
  }

  async refresh(id: SourceId): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) return;
    if (slot.inflight) return slot.inflight;
    slot.inflight = (async () => {
      try {
        const result = await slot.def.load();
        const items = Array.isArray(result) ? result : result.items;
        slot.rejected = Array.isArray(result) ? undefined : result.rejected;
        slot.items = items;
        slot.updatedAt = this.now();
        if (slot.failures > 0) this.onChange?.(id, true);
        slot.failures = 0;
        slot.lastError = undefined;
      } catch (err) {
        slot.failures += 1;
        slot.lastError =
          err instanceof UpstreamError ? err.message : 'refresh failed';
        if (slot.failures === 1) this.onChange?.(id, false, slot.lastError);
        if (!(err instanceof UpstreamError)) {
          console.error(`[${id}] unexpected error during refresh`, err);
        }
      } finally {
        slot.checkedAt = this.now();
        slot.inflight = undefined;
      }
    })();
    return slot.inflight;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const [id, slot] of this.slots) {
      if (slot.def.onDemand) continue;
      // Stagger the first round so we never hit every publisher at once.
      const delay = Math.floor(Math.random() * 1500);
      slot.timer = setTimeout(() => this.loop(id), delay);
    }
  }

  stop(): void {
    this.running = false;
    for (const slot of this.slots.values()) clearTimeout(slot.timer);
  }

  private async loop(id: SourceId): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot || !this.running) return;
    await this.refresh(id);
    if (!this.running) return;
    const base = slot.def.every;
    const wait = slot.failures
      ? Math.min(base * 2 ** Math.min(slot.failures, 6), MAX_BACKOFF)
      : base;
    const jitter = Math.floor(wait * 0.1 * Math.random());
    slot.timer = setTimeout(() => this.loop(id), wait + jitter);
    slot.timer.unref?.();
  }

  health(id: SourceId): SourceHealth {
    const slot = this.slots.get(id);
    if (!slot) throw new Error(`unknown source ${id}`);
    return {
      id,
      name: slot.def.name,
      publisher: slot.def.publisher,
      state: this.state(slot),
      updatedAt: slot.updatedAt,
      checkedAt: slot.checkedAt,
      lastError: slot.lastError,
      items: slot.count ?? slot.items.length,
      rejected: slot.rejected,
    };
  }

  allHealth(): SourceHealth[] {
    return [...this.slots.keys()].map((id) => this.health(id));
  }

  /** Mark an on-demand source (one not on a timer) as having just succeeded or failed. */
  report(id: SourceId, ok: boolean, count: number, error?: string): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    slot.checkedAt = this.now();
    if (ok) {
      slot.updatedAt = slot.checkedAt;
      if (slot.failures > 0) this.onChange?.(id, true);
      slot.failures = 0;
      slot.lastError = undefined;
      slot.count = count;
    } else {
      slot.failures += 1;
      slot.lastError = error ?? 'refresh failed';
      if (slot.failures === 1) this.onChange?.(id, false, slot.lastError);
    }
  }

  private state(slot: Slot<unknown>): SourceState {
    if (slot.updatedAt === null) return slot.checkedAt === null ? 'waiting' : 'down';
    const age = this.now() - slot.updatedAt;
    if (age <= slot.def.staleAfter) return 'live';
    if (age <= slot.def.staleAfter * 6) return 'stale';
    return 'down';
  }
}
