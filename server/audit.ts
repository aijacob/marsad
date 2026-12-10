import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { openBuffer, sealBuffer, sealOf, serverKeys, type ServerKeys } from './seal.js';

// The server's audit log: what it did and what it refused, kept on the data
// volume. Each line is one entry under the three layers in seal.ts, and each
// entry's seal also covers the seal of the entry before it, so lines cannot
// be removed, reordered or changed without the break showing. Each file
// begins with the seal it follows from, so a rotated file can be checked on
// its own and the files can be checked as one chain.
//
// It never records IP addresses, user agents, places, areas, cameras or
// anything else about who used the server or what they looked at. Noisy
// events (rate limits, refused hosts) are counted and written once a minute.
//
// Read it with: node dist/server/audit-cli.js

const AAD = Buffer.from('MSAUDIT1');
const HEAD = '#after ';

export interface AuditEntry {
  t: number;
  k: string;
  d?: string;
}

const b64u = (b: Buffer) => b.toString('base64url');

/** The root secret for the audit keys: MARSAD_SECRET, or a random key kept on the volume. */
export async function auditSecret(secret: string | undefined, keyFile: string): Promise<{ secret: Buffer; created: boolean }> {
  if (secret) return { secret: Buffer.from(secret, 'utf8'), created: false };
  if (existsSync(keyFile)) {
    const raw = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64url');
    if (raw.length < 32) throw new Error(`${keyFile} is not a Marsad server key`);
    return { secret: raw, created: false };
  }
  const key = randomBytes(64);
  await mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  await writeFile(keyFile, b64u(key) + '\n', { mode: 0o600, flag: 'wx' });
  return { secret: key, created: true };
}

export function auditKeys(secret: Buffer): ServerKeys {
  return serverKeys('audit log', secret);
}

export class AuditLog {
  private prev: Buffer = Buffer.alloc(64);
  private size = 0;
  private writing: Promise<void> = Promise.resolve();
  private counts = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private ready = false;

  constructor(
    private file: string,
    private keys: ServerKeys,
    private opts: { maxBytes: number; keep: number } = { maxBytes: 10 * 1024 * 1024, keep: 5 },
  ) {}

  /** Pick up the chain where the last run left it. */
  async open(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    let restart: string | null = null;
    try {
      const text = await readFile(this.file, 'utf8');
      this.size = Buffer.byteLength(text);
      const lines = text.split('\n').filter(Boolean);
      const last = lines.at(-1);
      if (last && !last.startsWith(HEAD)) {
        const sealed = Buffer.from(last, 'base64url');
        // The last line must open with the current keys, or the chain is lost.
        const before = lines.length > 1 ? lines.at(-2)! : '';
        const bind = before.startsWith(HEAD) ? Buffer.from(before.slice(HEAD.length), 'base64url') : before ? sealOf(Buffer.from(before, 'base64url')) : Buffer.alloc(64);
        try {
          openBuffer(this.keys, AAD, sealed, bind);
          this.prev = sealOf(sealed);
        } catch {
          restart = 'The previous log could not be opened with the current key; it was set aside.';
        }
      } else if (last?.startsWith(HEAD)) {
        this.prev = Buffer.from(last.slice(HEAD.length), 'base64url');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (restart) {
      await rename(this.file, `${this.file}.unreadable-${Date.now()}`);
      this.prev = Buffer.alloc(64);
      this.size = 0;
    }
    if (this.size === 0) await this.startFile();
    this.ready = true;
    if (restart) this.record('audit.restart', restart);
    this.timer = setInterval(() => this.flushCounts(), 60_000);
    this.timer.unref();
  }

  private async startFile(): Promise<void> {
    const head = `${HEAD}${b64u(this.prev)}\n`;
    await writeFile(this.file, head, { mode: 0o600 });
    this.size = head.length;
  }

  private async rotate(): Promise<void> {
    for (let i = this.opts.keep - 1; i >= 1; i -= 1) {
      const from = `${this.file}.${i}`;
      if (existsSync(from)) await rename(from, `${this.file}.${i + 1}`);
    }
    await rm(`${this.file}.${this.opts.keep}`, { force: true });
    if (this.opts.keep >= 1) await rename(this.file, `${this.file}.1`);
    await this.startFile();
  }

  /** Write one entry. Returns when it is on disk. */
  record(k: string, d?: string): Promise<void> {
    if (!this.ready) return Promise.resolve();
    const entry: AuditEntry = { t: Date.now(), k, ...(d ? { d: d.replace(/\s+/g, ' ').slice(0, 500) } : {}) };
    this.writing = this.writing
      .then(async () => {
        const sealed = sealBuffer(this.keys, AAD, Buffer.from(JSON.stringify(entry)), this.prev);
        const line = `${b64u(sealed)}\n`;
        await appendFile(this.file, line, { mode: 0o600 });
        this.prev = sealOf(sealed);
        this.size += line.length;
        if (this.size > this.opts.maxBytes) await this.rotate();
      })
      .catch((err: unknown) => {
        console.error('audit: could not write:', (err as Error).message);
      });
    return this.writing;
  }

  /** Count a noisy event; the total is written once a minute. */
  count(k: string): void {
    if (!this.ready) return;
    this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
  }

  private flushCounts(): void {
    for (const [k, n] of this.counts) void this.record(k, `${n} in the last minute`);
    this.counts.clear();
  }

  /** Write what is counted, then a last entry if given, and wait for the disk. */
  async close(last?: { k: string; d?: string }): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.flushCounts();
    if (last) void this.record(last.k, last.d);
    this.ready = false;
    await this.writing;
  }
}

/** Something that can be told about events; does nothing when the log is off. */
export interface Audit {
  record(k: string, d?: string): void;
  count(k: string): void;
}

export const NO_AUDIT: Audit = { record() {}, count() {} };

// --- reading ----------------------------------------------------------------

export interface AuditFile {
  file: string;
  entries: AuditEntry[];
  /** the seal this file says it follows */
  after: Buffer;
  /** the seal of its last entry */
  last: Buffer;
  /** line number (1-based) of the first entry that does not check out, or 0 */
  broken: number;
}

export function readAuditText(file: string, text: string, keys: ServerKeys): AuditFile {
  const lines = text.split('\n').filter(Boolean);
  const out: AuditFile = { file, entries: [], after: Buffer.alloc(64), last: Buffer.alloc(64), broken: 0 };
  let prev = out.after;
  lines.forEach((line, i) => {
    if (out.broken) return;
    if (line.startsWith(HEAD)) {
      if (i !== 0) {
        out.broken = i + 1;
        return;
      }
      out.after = prev = Buffer.from(line.slice(HEAD.length), 'base64url');
      return;
    }
    try {
      const sealed = Buffer.from(line, 'base64url');
      const e = JSON.parse(openBuffer(keys, AAD, sealed, prev).toString()) as AuditEntry;
      out.entries.push(e);
      prev = sealOf(sealed);
    } catch {
      out.broken = i + 1;
    }
  });
  out.last = prev;
  return out;
}

/** Every file of the log, oldest first, each checked, and the joins between them. */
export async function readAudit(file: string, keys: ServerKeys, keep = 100): Promise<{ files: AuditFile[]; joins: boolean[] }> {
  const names: string[] = [];
  for (let i = keep; i >= 1; i -= 1) if (existsSync(`${file}.${i}`)) names.push(`${file}.${i}`);
  if (existsSync(file)) names.push(file);
  const files: AuditFile[] = [];
  for (const n of names) files.push(readAuditText(n, (await readFile(n, 'utf8')), keys));
  const joins = files.slice(1).map((f, i) => f.after.equals(files[i].last));
  return { files, joins };
}
