import { vault } from './vault';

// The activity log: everything that happens in Marsad on this device, from
// unlocking and backups to cameras, recognition, teaching, alerts, searches
// and settings. It is kept in the encrypted store like everything else, and
// it is tamper-evident: each entry carries a SHA-256 hash of the one before
// it, so an entry changed or removed in the middle breaks the chain, and the
// log says so.
//
// Nothing here leaves the device. Up to 10,000 entries are kept, for 180 days.

export interface LogEntry {
  /** time, ms */
  t: number;
  /** what happened, a fixed key like "camera.add" */
  k: string;
  /** a short detail, like a camera name */
  d?: string;
  /** hash of this entry and the one before it (hex, 128 bits) */
  h: string;
}

const MAX = 10_000;
const KEEP_MS = 180 * 86_400_000;
const GENESIS = '0'.repeat(32);

let entries: LogEntry[] = [];
let loaded = false;
let pending: { t: number; k: string; d?: string }[] = [];
let chain: Promise<void> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

export async function entryHash(prev: string, t: number, k: string, d?: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${prev}\u0000${t}\u0000${k}\u0000${d ?? ''}`);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isLog(v: unknown): v is LogEntry[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX &&
    v.every((e) => e && typeof e.t === 'number' && typeof e.k === 'string' && e.k.length <= 40 && (e.d === undefined || (typeof e.d === 'string' && e.d.length <= 300)) && typeof e.h === 'string' && /^[0-9a-f]{32}$/.test(e.h))
  );
}

/**
 * Check the chain. Returns the index of the first entry that does not follow
 * from the one before it, or -1 when the whole log is intact. The first entry
 * kept may follow one that was trimmed for age, so its own hash is trusted.
 */
export async function verifyLog(list: LogEntry[]): Promise<number> {
  for (let i = 1; i < list.length; i += 1) {
    const e = list[i];
    if ((await entryHash(list[i - 1].h, e.t, e.k, e.d)) !== e.h) return i;
  }
  return -1;
}

function emit() {
  for (const fn of listeners) fn();
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (vault.state === 'open') vault.put('log', entries);
  }, 3_000);
}

async function append(t: number, k: string, d?: string) {
  const prev = entries.at(-1)?.h ?? GENESIS;
  const h = await entryHash(prev, t, k, d);
  // A new array each time, so views that hold the old one see the change.
  let next = [...entries, { t, k, d, h }];
  const cutoff = Date.now() - KEEP_MS;
  if (next.length > MAX || (next[0] && next[0].t < cutoff)) next = next.filter((e) => e.t >= cutoff).slice(-MAX);
  entries = next;
  emit();
  scheduleSave();
}

/** Record something. Before the store is open, entries wait in memory. */
export function logEvent(k: string, d?: string, at?: number): void {
  const t = at ?? Date.now();
  const detail = d === undefined ? undefined : String(d).replace(/\s+/g, ' ').slice(0, 300);
  if (!loaded) {
    pending.push({ t, k, d: detail });
    if (pending.length > 200) pending = pending.slice(-200);
    return;
  }
  chain = chain.then(() => append(t, k, detail));
}

/** Load the saved log once the store is open, then add what happened meanwhile. */
export async function loadLog(): Promise<void> {
  if (loaded) return;
  const saved = vault.state === 'open' ? await vault.get('log', isLog) : null;
  entries = saved ?? [];
  loaded = true;
  const queued = pending;
  pending = [];
  for (const e of queued) chain = chain.then(() => append(e.t, e.k, e.d));
  await chain;
  emit();
}

/** Forget the in-memory copy (after locking or erasing). */
export function resetLog(): void {
  entries = [];
  loaded = false;
  emit();
}

// Save the last entries before the store locks.
vault.onLock((reason) => {
  logEvent(reason === 'idle' ? 'vault.autolock' : 'vault.lock');
  return chain.then(() => {
    flushLog();
    resetLog();
  });
});

export function flushLog(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (vault.state === 'open' && loaded) vault.put('log', entries);
}

export function logEntries(): LogEntry[] {
  return entries;
}

export function subscribeLog(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The log as CSV, for keeping elsewhere. */
export function logCsv(list: LogEntry[], label: (k: string) => string): string {
  // A leading = + - @ would make a spreadsheet run the cell as a formula.
  const q = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  const rows = list.map((e) => [new Date(e.t).toISOString(), e.k, label(e.k), e.d ?? '', e.h].map(q).join(','));
  return ['time,event,description,detail,hash', ...rows].join('\n');
}
