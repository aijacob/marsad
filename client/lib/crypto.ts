import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { argon2id } from './kdf';

// Encryption for everything Marsad saves in your browser.
//
// Format 3. Every record passes through two ciphers from different families,
// with independent keys, and is then sealed with a separate MAC, so a break
// in any one of them alone exposes nothing:
//
//   inner  AES-256-GCM (WebCrypto), random 96-bit IV, record name bound as
//          associated data
//   outer  XChaCha20-Poly1305 (@noble/ciphers, audited), random 192-bit
//          nonce, record name and format bound as associated data
//   seal   HMAC-SHA-512 over format, record name, nonce and ciphertext,
//          checked first, in constant time, before anything is decrypted
//
// The AES and HMAC keys are non-extractable CryptoKeys: page scripts can use
// them but can never read their bytes. The XChaCha key has to exist as bytes
// for a cipher written in JavaScript, so on this device it is kept wrapped
// (AES-256-GCM, by a non-extractable key) and only unwrapped into memory.
//
// With a passphrase, the key material comes from two different password
// hashes run one after the other and combined, so both would have to be
// beaten: Argon2id (64 MiB of memory, 3 passes, which makes guessing on
// graphics cards and custom chips expensive) and PBKDF2-SHA-512 (600,000
// iterations). HKDF-SHA-512 then splits the result into the three keys.

export const FORMAT = 3;
export const PBKDF2_ITERATIONS = 600_000;
export const ARGON2 = { memoryKiB: 65_536, passes: 3, lanes: 1 } as const;

export interface KeySet {
  gcm: CryptoKey;
  mac: CryptoKey;
  /** XChaCha20 key, in memory only */
  xc: Uint8Array;
}

/** What is stored on this device in device mode: the XChaCha key only ever wrapped. */
export interface StoredDeviceKeys {
  v: 3;
  gcm: CryptoKey;
  mac: CryptoKey;
  wrap: CryptoKey;
  xcWrapped: { iv: Uint8Array; ct: ArrayBuffer };
}

export interface Sealed {
  v: 3;
  n: Uint8Array;
  tag: ArrayBuffer;
  ct: ArrayBuffer;
}

export interface KdfParams {
  salt: Uint8Array;
  memoryKiB: number;
  passes: number;
  iterations: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const buf = (b: Uint8Array) => b as BufferSource;

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

// --- keys ----------------------------------------------------------------------

export async function newDeviceKeys(): Promise<{ keys: KeySet; stored: StoredDeviceKeys }> {
  const [gcm, mac, wrap] = await Promise.all([
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-512', length: 512 }, false, ['sign', 'verify']),
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  ]);
  const xc = randomBytes(32);
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: enc.encode('marsad:v3:xchacha-key') }, wrap, buf(xc));
  return { keys: { gcm, mac, xc }, stored: { v: 3, gcm, mac, wrap, xcWrapped: { iv, ct } } };
}

export function isStoredDeviceKeys(v: unknown): v is StoredDeviceKeys {
  const k = v as StoredDeviceKeys;
  return (
    !!k &&
    k.v === 3 &&
    k.gcm instanceof CryptoKey &&
    k.mac instanceof CryptoKey &&
    k.wrap instanceof CryptoKey &&
    k.xcWrapped?.iv instanceof Uint8Array &&
    k.xcWrapped.ct instanceof ArrayBuffer
  );
}

export async function unwrapDeviceKeys(s: StoredDeviceKeys): Promise<KeySet> {
  const xc = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(s.xcWrapped.iv), additionalData: enc.encode('marsad:v3:xchacha-key') }, s.wrap, s.xcWrapped.ct),
  );
  if (xc.length !== 32) throw new Error('bad key');
  return { gcm: s.gcm, mac: s.mac, xc };
}

export function newKdfParams(): KdfParams {
  return { salt: randomBytes(32), memoryKiB: ARGON2.memoryKiB, passes: ARGON2.passes, iterations: PBKDF2_ITERATIONS };
}

export function acceptableKdf(p: { memoryKiB: number; passes: number; iterations: number; salt: Uint8Array }): boolean {
  return (
    Number.isInteger(p.memoryKiB) &&
    p.memoryKiB >= 19_456 &&
    p.memoryKiB <= 1_048_576 &&
    Number.isInteger(p.passes) &&
    p.passes >= 2 &&
    p.passes <= 10 &&
    Number.isInteger(p.iterations) &&
    p.iterations >= 100_000 &&
    p.iterations <= 5_000_000 &&
    p.salt instanceof Uint8Array &&
    p.salt.length >= 16
  );
}

/** Both password hashes, combined; both have to be beaten to recover the keys. */
export async function keysFromPassphrase(passphrase: string, p: KdfParams): Promise<KeySet> {
  const secret = enc.encode(passphrase.normalize('NFKC'));
  const [a, b] = await Promise.all([
    argon2id(secret, p.salt, p.memoryKiB, p.passes),
    (async () => {
      const material = await crypto.subtle.importKey('raw', buf(secret), 'PBKDF2', false, ['deriveBits']);
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: buf(p.salt), iterations: p.iterations }, material, 512));
    })(),
  ]);
  const ikm = new Uint8Array(a.length + b.length);
  ikm.set(a, 0);
  ikm.set(b, a.length);
  const hkdf = await crypto.subtle.importKey('raw', buf(ikm), 'HKDF', false, ['deriveKey', 'deriveBits']);
  ikm.fill(0);
  a.fill(0);
  b.fill(0);
  const params = (info: string) => ({ name: 'HKDF', hash: 'SHA-512', salt: buf(p.salt), info: enc.encode(info) });
  const [gcm, mac, xc] = await Promise.all([
    crypto.subtle.deriveKey(params('marsad v3 inner aes-256-gcm'), hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.deriveKey(params('marsad v3 seal hmac-sha-512'), hkdf, { name: 'HMAC', hash: 'SHA-512', length: 512 }, false, ['sign', 'verify']),
    crypto.subtle.deriveBits(params('marsad v3 outer xchacha20-poly1305'), hkdf, 256),
  ]);
  return { gcm, mac, xc: new Uint8Array(xc) };
}

// --- sealing ---------------------------------------------------------------------

function head(name: string): Uint8Array {
  return enc.encode(`marsad:v${FORMAT}:${name}`);
}

function macInput(name: string, n: Uint8Array, ct: Uint8Array): Uint8Array {
  const h = head(name);
  const out = new Uint8Array(h.length + 1 + n.length + ct.length);
  out.set(h, 0);
  out[h.length] = 0x00; // separator: names cannot contain a NUL
  out.set(n, h.length + 1);
  out.set(ct, h.length + 1 + n.length);
  return out;
}

export async function sealBytes(keys: KeySet, name: string, plain: Uint8Array): Promise<Sealed> {
  // inner: AES-256-GCM
  const iv = randomBytes(12);
  const inner = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: buf(head(name)) }, keys.gcm, buf(plain)));
  const packed = new Uint8Array(12 + inner.length);
  packed.set(iv, 0);
  packed.set(inner, 12);
  // outer: XChaCha20-Poly1305
  const n = randomBytes(24);
  const ct = xchacha20poly1305(keys.xc, n, head(name)).encrypt(packed);
  // seal: HMAC-SHA-512
  const tag = await crypto.subtle.sign('HMAC', keys.mac, buf(macInput(name, n, ct)));
  return { v: 3, n, tag, ct: ct.buffer.slice(ct.byteOffset, ct.byteOffset + ct.byteLength) as ArrayBuffer };
}

export async function openBytes(keys: KeySet, name: string, s: Sealed): Promise<Uint8Array> {
  if (!isSealed(s)) throw new Error('unknown record format');
  const ct = new Uint8Array(s.ct);
  const ok = await crypto.subtle.verify('HMAC', keys.mac, s.tag, buf(macInput(name, s.n, ct)));
  if (!ok) throw new Error('record failed its integrity check');
  const packed = xchacha20poly1305(keys.xc, s.n, head(name)).decrypt(ct);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(packed.slice(0, 12)), additionalData: buf(head(name)) }, keys.gcm, buf(packed.slice(12))));
}

export async function seal(keys: KeySet, name: string, value: unknown): Promise<Sealed> {
  return sealBytes(keys, name, enc.encode(JSON.stringify(value)));
}

/** Throws if a key is wrong or the record was altered in any way. */
export async function open(keys: KeySet, name: string, sealed: Sealed): Promise<unknown> {
  return JSON.parse(dec.decode(await openBytes(keys, name, sealed)));
}

export function isSealed(v: unknown): v is Sealed {
  const s = v as Sealed;
  return (
    !!s &&
    typeof s === 'object' &&
    s.v === 3 &&
    s.n instanceof Uint8Array &&
    s.n.byteLength === 24 &&
    s.tag instanceof ArrayBuffer &&
    s.tag.byteLength === 64 &&
    s.ct instanceof ArrayBuffer &&
    s.ct.byteLength >= 12 + 16 + 16
  );
}

// --- portable form, for encrypted backup files ------------------------------

const b64 = (b: ArrayBuffer | Uint8Array) => {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface Backup {
  app: 'marsad';
  kind: 'encrypted-backup';
  v: 3;
  kdf: { name: 'Argon2id+PBKDF2-SHA-512'; memoryKiB: number; passes: number; iterations: number; salt: string };
  data: { n: string; tag: string; ct: string };
}

export async function makeBackup(passphrase: string, payload: unknown, kdf: KdfParams = newKdfParams()): Promise<Backup> {
  const keys = await keysFromPassphrase(passphrase, kdf);
  const s = await seal(keys, 'backup', payload);
  keys.xc.fill(0);
  return {
    app: 'marsad',
    kind: 'encrypted-backup',
    v: 3,
    kdf: { name: 'Argon2id+PBKDF2-SHA-512', memoryKiB: kdf.memoryKiB, passes: kdf.passes, iterations: kdf.iterations, salt: b64(kdf.salt) },
    data: { n: b64(s.n), tag: b64(s.tag), ct: b64(s.ct) },
  };
}

export async function readBackup(passphrase: string, file: unknown): Promise<unknown> {
  const b = file as Backup;
  if (b?.app !== 'marsad' || b.kind !== 'encrypted-backup') throw new Error('This is not a Marsad backup file');
  if ((b as { v: number }).v === 2) {
    // A backup from an earlier version.
    const { readBackup: readV2 } = await import('./crypto-v2');
    return readV2(passphrase, file);
  }
  if (b.v !== 3 || b.kdf?.name !== 'Argon2id+PBKDF2-SHA-512') throw new Error('This is not a Marsad backup file');
  let kdf: KdfParams;
  try {
    kdf = { salt: unb64(b.kdf.salt), memoryKiB: b.kdf.memoryKiB, passes: b.kdf.passes, iterations: b.kdf.iterations };
  } catch {
    throw new Error('This backup uses settings Marsad does not accept');
  }
  if (!acceptableKdf(kdf)) throw new Error('This backup uses settings Marsad does not accept');
  const keys = await keysFromPassphrase(passphrase, kdf);
  try {
    const sealed: Sealed = { v: 3, n: unb64(b.data.n), tag: unb64(b.data.tag).buffer as ArrayBuffer, ct: unb64(b.data.ct).buffer as ArrayBuffer };
    return await open(keys, 'backup', sealed);
  } catch {
    throw new Error('Wrong passphrase, or the file has been changed');
  } finally {
    keys.xc.fill(0);
  }
}

// --- passphrase strength ---------------------------------------------------------

const COMMON = /^(password|passphrase|passwort|marsad|admin|welcome|letmein|qwerty|azerty|iloveyou|dragon|monkey|football|baseball|sunshine|princess|123456|abc123)/i;

/** A conservative estimate of how many guesses a passphrase would take, in bits. */
export function passphraseBits(p: string): number {
  const s = p.normalize('NFKC');
  if (!s) return 0;
  let pool = 0;
  if (/[a-z]/.test(s)) pool += 26;
  if (/[A-Z]/.test(s)) pool += 26;
  if (/[0-9]/.test(s)) pool += 10;
  if (/[^A-Za-z0-9]/.test(s)) pool += 33;
  if (/[^\u0000-\u007f]/.test(s)) pool += 100; // Arabic and other scripts
  // Count only characters that add something: runs and repeats count once.
  let effective = 0;
  let prev = '';
  const seen = new Map<string, number>();
  for (const ch of s) {
    const repeats = seen.get(ch) ?? 0;
    const run = prev && Math.abs(ch.charCodeAt(0) - prev.charCodeAt(0)) <= 1;
    effective += run ? 0.25 : repeats > 2 ? 0.4 : 1;
    seen.set(ch, repeats + 1);
    prev = ch;
  }
  let bits = effective * Math.log2(Math.max(pool, 2));
  if (COMMON.test(s)) bits = Math.min(bits, 20);
  return Math.round(bits);
}

/** Plain words on what is wrong with a passphrase, or null when it is strong enough. */
export function passphraseProblem(p: string): string | null {
  if (p.length < 14) return 'Use at least 14 characters. Four or five unrelated words works well.';
  if (/^(.)\1+$/.test(p)) return 'That is one character repeated.';
  if (COMMON.test(p)) return 'That is too easy to guess.';
  if (new Set(p).size < 8) return 'Mix in more different characters.';
  if (passphraseBits(p) < 64) return 'That would not take long enough to guess. Add another word or two.';
  return null;
}
