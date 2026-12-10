import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
  timingSafeEqual,
  hkdfSync,
} from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { openBuffer, sealBuffer, serverKeys, type ServerKeys } from './seal.js';
import path from 'node:path';
import type { GeoEvent } from '../shared/types.js';

// Web Push, written against the standards instead of pulled in as a
// dependency: RFC 8291 for the payload encryption, RFC 8292 for the server's
// VAPID signature. Every alert is end-to-end encrypted to the browser that
// subscribed, so the push service in the middle (Google, Mozilla, Apple,
// Microsoft) only ever sees ciphertext.
//
// What this server keeps about a subscriber: the push address their browser
// gave it, the two public keys needed to encrypt to it, and which alerts they
// chose. No areas, no location, no account. The file is encrypted at rest.

// --- base64url -----------------------------------------------------------------

export function b64u(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

export function unb64u(s: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url');
  return Buffer.from(s, 'base64url');
}

// --- VAPID (RFC 8292) ----------------------------------------------------------

export interface Vapid {
  publicKey: string;
  privateKey: string;
  contact: string;
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

/** Check a configured key pair really belongs together before using it. */
export function checkVapid(v: Vapid): void {
  const pub = unb64u(v.publicKey);
  const priv = unb64u(v.privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) throw new Error('VAPID keys have the wrong length');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(priv);
  if (!timingSafeEqual(ecdh.getPublicKey(), pub)) throw new Error('VAPID public key does not match the private key');
}

export function vapidAuthorization(endpoint: string, v: Vapid, now = Date.now()): string {
  const pub = unb64u(v.publicKey);
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: v.privateKey,
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    },
  });
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(now / 1000) + 12 * 3600,
        sub: v.contact,
      }),
    ),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${v.publicKey}`;
}

// --- payload encryption (RFC 8291, aes128gcm from RFC 8188) ------------------

const RECORD_SIZE = 4096;

function hmac(key: Uint8Array, ...parts: Uint8Array[]): Buffer {
  const h = createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return h.digest();
}

function deriveKeys(ecdhSecret: Buffer, auth: Buffer, uaPublic: Buffer, asPublic: Buffer, salt: Buffer) {
  const prkKey = hmac(auth, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, keyInfo, Buffer.from([1]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])).subarray(0, 12);
  return { cek, nonce };
}

export function encryptPayload(
  plaintext: Uint8Array,
  p256dh: string,
  auth: string,
  // fixed values only for tests against known vectors
  fixed?: { asPrivate: Buffer; salt: Buffer },
): Buffer {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad p256dh');
  if (authSecret.length !== 16) throw new Error('bad auth');
  if (plaintext.length > RECORD_SIZE - 17 - 86) throw new Error('payload too large');

  const as = createECDH('prime256v1');
  if (fixed) as.setPrivateKey(fixed.asPrivate);
  else as.generateKeys();
  const asPublic = as.getPublicKey();
  const secret = as.computeSecret(uaPublic);
  const salt = fixed?.salt ?? randomBytes(16);
  const { cek, nonce } = deriveKeys(secret, authSecret, uaPublic, asPublic, salt);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** The receiving side, used by the tests to prove the encryption round-trips. */
export function decryptPayload(message: Buffer, uaPrivate: Buffer, auth: string): Buffer {
  const salt = message.subarray(0, 16);
  const idlen = message.readUInt8(20);
  const asPublic = message.subarray(21, 21 + idlen);
  const body = message.subarray(21 + idlen);
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(uaPrivate);
  const secret = ua.computeSecret(asPublic);
  const { cek, nonce } = deriveKeys(secret, unb64u(auth), ua.getPublicKey(), asPublic, salt);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(body.subarray(body.length - 16));
  const out = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
  if (out[out.length - 1] !== 2) throw new Error('bad padding delimiter');
  return out.subarray(0, out.length - 1);
}

// --- subscriptions ----------------------------------------------------------------

export type PushLevel = 'severe' | 'tsunami';

export interface Subscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  level: PushLevel;
  created: number;
}

/**
 * Push services this server will deliver to. A subscription naming any other
 * host is refused, so nobody can use the subscribe endpoint to make this
 * server send requests into a private network.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com'];

export function allowedEndpoint(raw: string): URL | null {
  if (raw.length > 1024) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash) return null;
  const h = u.hostname.toLowerCase();
  if (PUSH_HOSTS.includes(h) || PUSH_HOST_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length)) return u;
  return null;
}

/** A p256dh key must be a real point on P-256, not just 65 bytes. */
export function validClientKey(p256dh: string): boolean {
  try {
    const k = unb64u(p256dh);
    if (k.length !== 65 || k[0] !== 4) return false;
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(k);
    return true;
  } catch {
    return false;
  }
}

export function validAuth(auth: string): boolean {
  try {
    return unb64u(auth).length === 16;
  } catch {
    return false;
  }
}

export function subscriptionId(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('base64url').slice(0, 32);
}

const LEGACY_MAGIC = Buffer.from('MSPUSH1');
const FILE_MAGIC = Buffer.from('MSPUSH2');

/**
 * Subscriptions, kept in memory and in one file under three layers:
 * AES-256-GCM, then ChaCha20-Poly1305, then an HMAC-SHA-512 seal (see
 * seal.ts). The keys come from the VAPID private key and, when set,
 * MARSAD_SECRET too, so a copied file is useless without both.
 */
export class PushStore {
  private subs = new Map<string, Subscription>();
  private writing: Promise<void> = Promise.resolve();
  private keys: ServerKeys;
  private legacyKey: Buffer;
  /** true when the file was in the old single-layer format and has been rewritten */
  migrated = false;

  constructor(
    private file: string | null,
    secret: string,
    readonly max: number,
    extra?: Buffer | null,
  ) {
    this.keys = serverKeys('push store', unb64u(secret), extra);
    this.legacyKey = Buffer.from(hkdfSync('sha256', unb64u(secret), Buffer.from('marsad push store'), Buffer.from('aes-256-gcm'), 32));
  }

  async load(): Promise<void> {
    if (!this.file) return;
    let raw: Buffer;
    try {
      raw = await readFile(this.file);
    } catch {
      return;
    }
    let json: string;
    if (raw.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) {
      json = openBuffer(this.keys, FILE_MAGIC, raw.subarray(FILE_MAGIC.length)).toString();
    } else if (raw.subarray(0, LEGACY_MAGIC.length).equals(LEGACY_MAGIC)) {
      // The earlier single-layer file: read it once, then rewrite it.
      const iv = raw.subarray(LEGACY_MAGIC.length, LEGACY_MAGIC.length + 12);
      const d = createDecipheriv('aes-256-gcm', this.legacyKey, iv);
      d.setAAD(LEGACY_MAGIC);
      d.setAuthTag(raw.subarray(raw.length - 16));
      json = Buffer.concat([d.update(raw.subarray(LEGACY_MAGIC.length + 12, raw.length - 16)), d.final()]).toString();
      this.migrated = true;
    } else {
      throw new Error('push store file is not ours');
    }
    const list = JSON.parse(json) as Subscription[];
    for (const s of list.slice(0, this.max)) {
      if (allowedEndpoint(s.endpoint) && validAuth(s.auth) && validClientKey(s.p256dh)) this.subs.set(s.id, s);
    }
    this.legacyKey.fill(0);
    if (this.migrated) await this.save();
  }

  private save(): Promise<void> {
    if (!this.file) return Promise.resolve();
    const file = this.file;
    const snapshot = JSON.stringify([...this.subs.values()]);
    this.writing = this.writing.then(async () => {
      const body = Buffer.concat([FILE_MAGIC, sealBuffer(this.keys, FILE_MAGIC, Buffer.from(snapshot))]);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, body, { mode: 0o600 });
      await rename(tmp, file);
    }).catch((err: unknown) => {
      console.error('push: could not save subscriptions:', (err as Error).message);
    });
    return this.writing;
  }

  get size(): number {
    return this.subs.size;
  }

  all(): Subscription[] {
    return [...this.subs.values()];
  }

  get(id: string): Subscription | undefined {
    return this.subs.get(id);
  }

  /** Returns false when the store is full. */
  async upsert(s: Omit<Subscription, 'id' | 'created'>): Promise<boolean> {
    const id = subscriptionId(s.endpoint);
    const prev = this.subs.get(id);
    if (!prev && this.subs.size >= this.max) return false;
    this.subs.set(id, { ...s, id, created: prev?.created ?? Date.now() });
    await this.save();
    return true;
  }

  /** Remove only when the caller proves they hold the subscription's secret. */
  async remove(endpoint: string, auth: string): Promise<boolean> {
    const id = subscriptionId(endpoint);
    const s = this.subs.get(id);
    if (!s || !sameSecret(s.auth, auth)) return false;
    this.subs.delete(id);
    await this.save();
    return true;
  }

  async drop(id: string): Promise<void> {
    if (this.subs.delete(id)) await this.save();
  }
}

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// --- delivery -----------------------------------------------------------------------

export interface Alert {
  id: string;
  title: string;
  body: string;
  lat: number;
  lon: number;
  severity: number;
  tsunami: boolean;
}

export type Deliver = (s: Subscription, alert: Alert) => Promise<'ok' | 'gone' | 'failed'>;

export function makeDeliver(v: Vapid, fetchImpl: typeof fetch = fetch): Deliver {
  return async (s, alert) => {
    const url = allowedEndpoint(s.endpoint);
    if (!url) return 'gone';
    const body = encryptPayload(Buffer.from(JSON.stringify(alert)), s.p256dh, s.auth);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          authorization: vapidAuthorization(url.toString(), v),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(alert.tsunami ? 6 * 3600 : 24 * 3600),
          urgency: alert.tsunami || alert.severity >= 3 ? 'high' : 'normal',
          topic: subscriptionId(alert.id).slice(0, 32),
        },
        body,
      });
      await res.body?.cancel().catch(() => {});
      if (res.status === 404 || res.status === 410) return 'gone';
      return res.ok ? 'ok' : 'failed';
    } catch {
      return 'failed';
    }
  };
}

const CONFIRMED = new Set(['reviewed', 'official', 'corroborated', 'curated']);

/** Which events are worth waking someone up for. */
export function worthPushing(e: GeoEvent, now = Date.now()): PushLevel | null {
  if (!CONFIRMED.has(e.verification)) return null;
  if (e.expires && e.expires < now) return null;
  if (now - e.time > 6 * 3600_000) return null;
  if (e.layer === 'tsunami') return e.severity >= 2 ? 'tsunami' : null;
  // US weather warnings reach phones through the official alert system.
  if (e.layer === 'weather') return null;
  return e.severity >= 3 ? 'severe' : null;
}

export function alertFor(e: GeoEvent): Alert {
  const where = e.place ? `${e.place}. ` : '';
  const note = e.detail ? `${e.detail} ` : '';
  return {
    id: e.id,
    title: e.title,
    body: `${where}${note}${e.verificationNote}.`.slice(0, 300),
    lat: e.lat,
    lon: e.lon,
    severity: e.severity,
    tsunami: e.layer === 'tsunami',
  };
}

/**
 * Watches the hazard lists and sends each qualifying event once. The first
 * pass after start only records what is already there, so a restart never
 * replays old news to everyone.
 */
export class PushAlerts {
  private sent = new Map<string, number>();
  private primed = false;
  private busy = false;
  /** Told after each alert goes out, with counts only. */
  onSent: ((title: string, ok: number, gone: number, failed: number) => void) | null = null;

  constructor(
    private subs: PushStore,
    private deliver: Deliver,
    private events: () => GeoEvent[],
    /** events that happened before this are never sent, even if a feed arrives late */
    private since = Date.now(),
  ) {}

  async tick(now = Date.now()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      const fresh: { e: GeoEvent; level: PushLevel }[] = [];
      for (const e of this.events()) {
        const level = worthPushing(e, now);
        if (!level || this.sent.has(e.id)) continue;
        this.sent.set(e.id, now);
        if (this.primed && e.time >= this.since) fresh.push({ e, level });
      }
      this.primed = true;
      for (const [id, t] of this.sent) if (now - t > 7 * 24 * 3600_000) this.sent.delete(id);
      if (fresh.length === 0) return 0;

      let delivered = 0;
      // A tsunami subscriber gets tsunami bulletins only; "severe" gets both.
      for (const { e, level } of fresh.slice(0, 10)) {
        const alert = alertFor(e);
        const targets = this.subs.all().filter((s) => s.level === 'severe' || level === 'tsunami');
        let ok = 0;
        let gone = 0;
        for (let i = 0; i < targets.length; i += 8) {
          const batch = targets.slice(i, i + 8);
          const results = await Promise.all(batch.map((s) => this.deliver(s, alert)));
          for (let j = 0; j < batch.length; j++) {
            if (results[j] === 'gone') {
              gone += 1;
              await this.subs.drop(batch[j].id);
            }
            if (results[j] === 'ok') ok += 1;
          }
        }
        delivered += ok;
        this.onSent?.(alert.title, ok, gone, targets.length - ok - gone);
      }
      return delivered;
    } finally {
      this.busy = false;
    }
  }
}
