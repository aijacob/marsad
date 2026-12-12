import {
  acceptableKdf,
  isSealed,
  isStoredDeviceKeys,
  keysFromPassphrase,
  newDeviceKeys,
  newKdfParams,
  open,
  seal,
  unwrapDeviceKeys,
  type KdfParams,
  type KeySet,
  type Sealed,
} from './crypto';

// The encrypted store. Records live in IndexedDB as ciphertext, sealed in
// format 3 (AES-256-GCM inside XChaCha20-Poly1305, under an HMAC-SHA-512
// seal; see crypto.ts). The keys either live there too, non-extractable or
// wrapped (device mode), or are derived from a passphrase and held only in
// memory while unlocked (passphrase mode).
//
// Guessing a passphrase at the lock screen gets slower with every wrong
// try, and the owner can choose to have everything erased after a number of
// wrong tries. An idle timer can lock it again. Data saved by earlier
// versions is moved to format 3 the first time it is opened.
//
// Without a secure context WebCrypto is not available, and Marsad refuses to
// fall back to plaintext: nothing is saved and the interface says why.
// Nothing is ever written to localStorage, cookies or the server.

export type VaultState = 'starting' | 'open' | 'locked' | 'unavailable';
export type VaultMode = 'device' | 'passphrase';

interface Meta {
  v: 3;
  mode: VaultMode;
  kdf?: KdfParams;
  check?: Sealed;
  /** wrong passphrases in a row, and when the next try is allowed */
  failures?: number;
  lockedUntil?: number;
  /** when the recent wrong passphrases were tried, for the activity log */
  failedAt?: number[];
  /** erase everything after this many wrong passphrases in a row; 0 means never */
  wipeAfter?: number;
}

/** What earlier versions stored. */
interface LegacyMeta {
  mode: VaultMode;
  salt?: Uint8Array;
  check?: unknown;
}

export type UnlockResult = { ok: true; failuresBefore: number } | { ok: false; waitMs: number; failures: number; wiped: boolean; left?: number };

const DB = 'marsad';
const STORE = 'vault';
// Sightings carry pictures, so they are spread over eight records: saving a
// new one re-encrypts one eighth of them, not all.
export const SIGHTING_SHARDS = ['sightings-0', 'sightings-1', 'sightings-2', 'sightings-3', 'sightings-4', 'sightings-5', 'sightings-6', 'sightings-7'] as const;
export const RECORDS = ['prefs', 'areas', 'seen', 'mycams', 'pins', 'apikeys', 'sightings', 'knowledge', 'log', ...SIGHTING_SHARDS] as const;
export type RecordName = (typeof RECORDS)[number];
const CHECK = 'passphrase-check';

/** Wait before the next try, after this many wrong passphrases in a row. */
export function unlockDelay(failures: number): number {
  if (failures < 3) return 0;
  return Math.min(30 * 60_000, 15_000 * 2 ** (failures - 3));
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('database blocked'));
  });
}

type Listener = () => void;

class Vault {
  state: VaultState = 'starting';
  mode: VaultMode = 'device';
  reason = '';
  /** what happened while opening, for the activity log */
  /** things the activity log should hear about once it is open */
  events: { kind: string; detail?: string; t?: number }[] = [];
  private db: IDBDatabase | null = null;
  private keys: KeySet | null = null;
  private legacy: LegacyMeta | null = null;
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();
  private locking: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleMs = 0;
  private lockListeners = new Set<(reason: 'manual' | 'idle') => void | Promise<void>>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLock(fn: (reason: 'manual' | 'idle') => void | Promise<void>): () => void {
    this.lockListeners.add(fn);
    return () => this.lockListeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private raw(name: string): Promise<unknown> {
    const tx = this.db!.transaction(STORE, 'readonly');
    return req(tx.objectStore(STORE).get(name));
  }

  private write(entries: [string, unknown][], remove: string[] = []): Promise<void> {
    const tx = this.db!.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    for (const [k, v] of entries) os.put(v, k);
    for (const k of remove) os.delete(k);
    return new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }

  private async meta(): Promise<Meta | null> {
    const m = (await this.raw('meta')) as Meta | undefined;
    return m && m.v === 3 ? m : null;
  }

  async init(): Promise<void> {
    if (!window.isSecureContext || !globalThis.crypto?.subtle || !('indexedDB' in window)) {
      this.state = 'unavailable';
      this.reason = 'Saving needs a secure (HTTPS) connection, so nothing you set up here will be kept after you close the tab.';
      this.emit();
      return;
    }
    try {
      this.db = await openDb();
      const raw = (await this.raw('meta')) as (Meta | LegacyMeta) | undefined;
      if (raw && (raw as Meta).v === 3) {
        const meta = raw as Meta;
        if (meta.mode === 'passphrase' && meta.kdf && meta.check) {
          this.mode = 'passphrase';
          this.state = 'locked';
        } else {
          const stored = await this.raw('device-keys');
          if (isStoredDeviceKeys(stored)) {
            this.keys = await unwrapDeviceKeys(stored);
          } else {
            await this.freshDevice();
          }
          this.mode = 'device';
          this.state = 'open';
        }
      } else if (raw && raw.mode === 'passphrase') {
        // An earlier version's passphrase store: moved on first unlock.
        this.legacy = raw as LegacyMeta;
        this.mode = 'passphrase';
        this.state = 'locked';
      } else if (raw) {
        await this.migrateDevice();
      } else {
        await this.freshDevice();
        this.mode = 'device';
        this.state = 'open';
      }
    } catch {
      this.state = 'unavailable';
      this.reason = 'This browser is blocking local storage, so nothing you set up here will be kept after you close the tab.';
    }
    this.emit();
  }

  private async freshDevice() {
    const { keys, stored } = await newDeviceKeys();
    await this.write([['device-keys', stored], ['meta', { v: 3, mode: 'device' } satisfies Meta]], [...RECORDS]);
    this.keys = keys;
  }

  /** Read everything saved under an earlier format with its own keys. */
  private async readLegacy(oldKeys: unknown): Promise<[RecordName, unknown][]> {
    const v2 = await import('./crypto-v2');
    const out: [RecordName, unknown][] = [];
    for (const name of RECORDS) {
      const rec = await this.raw(name);
      if (!v2.isSealed(rec)) continue;
      try {
        out.push([name, await v2.open(oldKeys as Parameters<typeof v2.open>[0], name, rec)]);
      } catch {
        /* unreadable: dropped */
      }
    }
    return out;
  }

  private async migrateDevice() {
    const old = await this.raw('device-keys');
    const values = old ? await this.readLegacy(old) : [];
    const { keys, stored } = await newDeviceKeys();
    const sealed: [string, unknown][] = [];
    for (const [name, value] of values) sealed.push([name, await seal(keys, name, value)]);
    await this.write([...sealed, ['device-keys', stored], ['meta', { v: 3, mode: 'device' } satisfies Meta]], RECORDS.filter((r) => !values.some(([n]) => n === r)));
    this.keys = keys;
    this.mode = 'device';
    this.state = 'open';
    if (values.length) this.events.push({ kind: 'vault.migrated', detail: String(values.length) });
  }

  async get<T>(name: RecordName, validate: (v: unknown) => v is T): Promise<T | null> {
    if (this.state !== 'open' || !this.keys) return null;
    const rec = await this.raw(name);
    if (!isSealed(rec)) return null;
    try {
      const value = await open(this.keys, name, rec);
      return validate(value) ? value : null;
    } catch {
      return null;
    }
  }

  /** Writes are serialised so two quick saves can never land out of order. */
  put(name: RecordName, value: unknown): Promise<void> {
    const job = this.queue.then(async () => {
      if (this.state !== 'open' || !this.keys) return;
      await this.write([[name, await seal(this.keys, name, value)]]);
    });
    this.queue = job.catch(() => {});
    return job;
  }

  /** How long until another passphrase may be tried, ms. */
  async waitBeforeUnlock(): Promise<number> {
    const m = await this.meta();
    return Math.max(0, (m?.lockedUntil ?? 0) - Date.now());
  }

  async unlock(passphrase: string): Promise<UnlockResult> {
    const meta = await this.meta();
    const wait = Math.max(0, (meta?.lockedUntil ?? 0) - Date.now());
    if (wait > 0) return { ok: false, waitMs: wait, failures: meta?.failures ?? 0, wiped: false };

    if (this.legacy) return this.unlockLegacy(passphrase);
    if (!meta?.kdf || !meta.check || !acceptableKdf(meta.kdf)) return { ok: false, waitMs: 0, failures: 0, wiped: false };
    const keys = await keysFromPassphrase(passphrase, meta.kdf);
    try {
      await open(keys, CHECK, meta.check);
    } catch {
      keys.xc.fill(0);
      return this.failed(meta);
    }
    const failuresBefore = meta.failures ?? 0;
    // Wrong tries made while locked reach the log now, with their own times.
    for (const t of (Array.isArray(meta.failedAt) ? meta.failedAt : []).slice(-50)) if (Number.isFinite(t)) this.events.push({ kind: 'vault.unlock.failed', t });
    if (failuresBefore || meta.lockedUntil || meta.failedAt?.length) await this.write([['meta', { ...meta, failures: 0, lockedUntil: 0, failedAt: [] }]]);
    this.keys = keys;
    this.state = 'open';
    this.armIdle();
    this.emit();
    return { ok: true, failuresBefore };
  }

  private async failed(meta: Meta): Promise<UnlockResult> {
    const failures = (meta.failures ?? 0) + 1;
    if (meta.wipeAfter && failures >= meta.wipeAfter) {
      await this.wipe();
      return { ok: false, waitMs: 0, failures, wiped: true };
    }
    const waitMs = unlockDelay(failures);
    const failedAt = [...(meta.failedAt ?? []), Date.now()].slice(-50);
    await this.write([['meta', { ...meta, failures, failedAt, lockedUntil: waitMs ? Date.now() + waitMs : 0 }]]);
    return { ok: false, waitMs, failures, wiped: false, left: meta.wipeAfter ? meta.wipeAfter - failures : undefined };
  }

  private async unlockLegacy(passphrase: string): Promise<UnlockResult> {
    const v2 = await import('./crypto-v2');
    const lm = this.legacy!;
    if (!(lm.salt instanceof Uint8Array) || !v2.isSealed(lm.check)) return { ok: false, waitMs: 0, failures: 0, wiped: false };
    const oldKeys = await v2.keysFromPassphrase(passphrase, lm.salt);
    try {
      await v2.open(oldKeys, CHECK, lm.check);
    } catch {
      return { ok: false, waitMs: 0, failures: 0, wiped: false };
    }
    // Right passphrase: move everything to format 3, under the same passphrase.
    const values = await this.readLegacy(oldKeys);
    const kdf = newKdfParams();
    const keys = await keysFromPassphrase(passphrase, kdf);
    const sealed: [string, unknown][] = [];
    for (const [name, value] of values) sealed.push([name, await seal(keys, name, value)]);
    const check = await seal(keys, CHECK, 'ok');
    await this.write([...sealed, ['meta', { v: 3, mode: 'passphrase', kdf, check } satisfies Meta]], ['device-keys', ...RECORDS.filter((r) => !values.some(([n]) => n === r))]);
    this.legacy = null;
    this.keys = keys;
    this.state = 'open';
    this.events.push({ kind: 'vault.migrated', detail: String(values.length) });
    this.armIdle();
    this.emit();
    return { ok: true, failuresBefore: 0 };
  }

  lock(reason: 'manual' | 'idle' = 'manual'): Promise<void> {
    if (this.mode !== 'passphrase' || this.state !== 'open') return Promise.resolve();
    if (this.locking) return this.locking;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.locking = (async () => {
      // Listeners may save last things (the activity log). Their writes join
      // the queue, and the queue is drained before the keys are dropped.
      await Promise.all([...this.lockListeners].map((fn) => Promise.resolve(fn(reason)).catch(() => {})));
      await this.queue;
      this.keys?.xc.fill(0);
      this.keys = null;
      this.state = 'locked';
      this.emit();
    })().finally(() => {
      this.locking = null;
    });
    return this.locking;
  }

  // --- idle lock ---------------------------------------------------------------

  /** Lock after this many minutes without a key press, click or touch; 0 turns it off. */
  setAutoLock(minutes: number): void {
    this.idleMs = Math.max(0, minutes) * 60_000;
    this.armIdle();
  }

  private armIdle = () => {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.idleMs || this.mode !== 'passphrase' || this.state !== 'open') return;
    this.idleTimer = setTimeout(() => this.lock('idle'), this.idleMs);
  };

  /** Called on user activity. */
  touch(): void {
    if (this.idleMs && this.state === 'open') this.armIdle();
  }

  // --- passphrase and keys --------------------------------------------------

  private async readAll(): Promise<[RecordName, unknown][]> {
    const out: [RecordName, unknown][] = [];
    for (const name of RECORDS) {
      const rec = await this.raw(name);
      if (isSealed(rec) && this.keys) {
        try {
          out.push([name, await open(this.keys, name, rec)]);
        } catch {
          /* unreadable record, drop it */
        }
      }
    }
    return out;
  }

  /** Re-encrypt every record under new keys in one transaction. */
  private async rekey(next: KeySet, meta: Meta, extra: [string, unknown][], remove: string[]) {
    const values = await this.readAll();
    const sealed: [string, unknown][] = [];
    for (const [name, value] of values) sealed.push([name, await seal(next, name, value)]);
    await this.write([...sealed, ['meta', meta], ...extra], remove);
    this.keys?.xc.fill(0);
    this.keys = next;
  }

  async setPassphrase(passphrase: string): Promise<void> {
    if (this.state !== 'open') throw new Error('Unlock first');
    const kdf = newKdfParams();
    const keys = await keysFromPassphrase(passphrase, kdf);
    const check = await seal(keys, CHECK, 'ok');
    const old = await this.meta();
    // The device keys are deleted in the same transaction, so the data
    // cannot be opened without the passphrase from this moment on.
    await this.rekey(keys, { v: 3, mode: 'passphrase', kdf, check, wipeAfter: old?.wipeAfter ?? 0 }, [], ['device-keys']);
    this.mode = 'passphrase';
    this.armIdle();
    this.emit();
  }

  async removePassphrase(): Promise<void> {
    if (this.state !== 'open') throw new Error('Unlock first');
    const { keys, stored } = await newDeviceKeys();
    await this.rekey(keys, { v: 3, mode: 'device' }, [['device-keys', stored]], []);
    this.mode = 'device';
    this.armIdle();
    this.emit();
  }

  /** Erase everything after this many wrong passphrases in a row (0 = never). */
  async setWipeAfter(n: number): Promise<void> {
    if (this.state !== 'open') throw new Error('Unlock first');
    const m = await this.meta();
    if (!m) return;
    await this.write([['meta', { ...m, wipeAfter: Math.max(0, Math.min(50, Math.round(n))) }]]);
    this.emit();
  }

  async wipeAfter(): Promise<number> {
    return (await this.meta())?.wipeAfter ?? 0;
  }

  /** Everything saved, decrypted, for an encrypted backup file. */
  async exportAll(): Promise<Record<string, unknown>> {
    if (this.state !== 'open') throw new Error('Unlock first');
    return Object.fromEntries(await this.readAll());
  }

  /** Delete every saved record and key on this device. */
  async wipe(): Promise<void> {
    this.keys?.xc.fill(0);
    this.keys = null;
    this.db?.close();
    this.db = null;
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase(DB);
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('marsad:')) localStorage.removeItem(k);
    } catch {
      /* storage blocked */
    }
  }
}

export const vault = new Vault();
