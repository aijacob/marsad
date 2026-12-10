// Format 2, kept only to read and move data saved by earlier versions of
// Marsad. New data is written in format 3 (see crypto.ts).
//
// Encryption for everything Marsad saves in your browser: settings, layers,
// watch areas, your own cameras and what you have already been alerted
// about. Pure WebCrypto, no libraries.
//
// Every record is encrypted twice, with independent keys and two different
// constructions, so a flaw in either one alone does not expose the data:
//
//   inner  AES-256-GCM, random 96-bit IV, record name bound as associated data
//   outer  AES-256-CTR, random 128-bit counter block, then
//          HMAC-SHA-512 over version, record name, counter block and
//          ciphertext (encrypt-then-MAC). The MAC is checked first, in
//          constant time, before anything is decrypted.
//
// Keys are non-extractable CryptoKeys: page scripts can use them but can
// never read the key bytes. With a passphrase, one 512-bit secret is
// stretched with PBKDF2-SHA-512 (600,000 iterations, random 128-bit salt)
// and split into the three keys with HKDF-SHA-512, each with its own label.

export const PBKDF2_ITERATIONS = 600_000;
export const FORMAT = 2;

export interface KeySet {
  gcm: CryptoKey;
  ctr: CryptoKey;
  mac: CryptoKey;
}

export interface Sealed {
  v: number;
  ctr: Uint8Array;
  tag: ArrayBuffer;
  ct: ArrayBuffer;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

const buf = (b: Uint8Array) => b as BufferSource;

export async function newDeviceKeys(): Promise<KeySet> {
  const [gcm, ctr, mac] = await Promise.all([
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-512', length: 512 }, false, ['sign', 'verify']),
  ]);
  return { gcm, ctr, mac };
}

export async function keysFromPassphrase(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<KeySet> {
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const master = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: buf(salt), iterations }, material, 512);
  const hkdf = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  const derive = (info: string, alg: AesKeyGenParams | HmacImportParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-512', salt: buf(salt), info: enc.encode(info) }, hkdf, alg, false, usages);
  const [gcm, ctr, mac] = await Promise.all([
    derive('marsad v2 inner aes-256-gcm', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    derive('marsad v2 outer aes-256-ctr', { name: 'AES-CTR', length: 256 }, ['encrypt', 'decrypt']),
    derive('marsad v2 outer hmac-sha-512', { name: 'HMAC', hash: 'SHA-512', length: 512 }, ['sign', 'verify']),
  ]);
  return { gcm, ctr, mac };
}

function macInput(name: string, ctr: Uint8Array, ct: ArrayBuffer): Uint8Array {
  const head = enc.encode(`marsad:v${FORMAT}:${name}:`);
  const out = new Uint8Array(head.length + ctr.length + ct.byteLength);
  out.set(head, 0);
  out.set(ctr, head.length);
  out.set(new Uint8Array(ct), head.length + ctr.length);
  return out;
}

export async function seal(keys: KeySet, name: string, value: unknown): Promise<Sealed> {
  // inner layer
  const iv = randomBytes(12);
  const inner = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: buf(iv), additionalData: enc.encode(`marsad:v${FORMAT}:${name}`) },
    keys.gcm,
    enc.encode(JSON.stringify(value)),
  );
  const packed = new Uint8Array(12 + inner.byteLength);
  packed.set(iv, 0);
  packed.set(new Uint8Array(inner), 12);
  // outer layer
  const ctr = randomBytes(16);
  const ct = await crypto.subtle.encrypt({ name: 'AES-CTR', counter: buf(ctr), length: 64 }, keys.ctr, buf(packed));
  const tag = await crypto.subtle.sign('HMAC', keys.mac, buf(macInput(name, ctr, ct)));
  return { v: FORMAT, ctr, tag, ct };
}

/** Throws if a key is wrong or the record was altered in any way. */
export async function open(keys: KeySet, name: string, sealed: Sealed): Promise<unknown> {
  if (sealed.v !== FORMAT) throw new Error('unknown record format');
  const ok = await crypto.subtle.verify('HMAC', keys.mac, sealed.tag, buf(macInput(name, sealed.ctr, sealed.ct)));
  if (!ok) throw new Error('record failed its integrity check');
  const packed = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-CTR', counter: buf(sealed.ctr), length: 64 }, keys.ctr, sealed.ct),
  );
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: buf(packed.slice(0, 12)), additionalData: enc.encode(`marsad:v${FORMAT}:${name}`) },
    keys.gcm,
    buf(packed.slice(12)),
  );
  return JSON.parse(dec.decode(pt));
}

export function isSealed(v: unknown): v is Sealed {
  return (
    !!v &&
    typeof v === 'object' &&
    (v as Sealed).v === FORMAT &&
    (v as Sealed).ctr instanceof Uint8Array &&
    (v as Sealed).ctr.byteLength === 16 &&
    (v as Sealed).tag instanceof ArrayBuffer &&
    (v as Sealed).tag.byteLength === 64 &&
    (v as Sealed).ct instanceof ArrayBuffer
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
  v: number;
  kdf: { name: 'PBKDF2-SHA-512'; iterations: number; salt: string };
  data: { ctr: string; tag: string; ct: string };
}

export async function makeBackup(passphrase: string, payload: unknown): Promise<Backup> {
  const salt = randomBytes(16);
  const keys = await keysFromPassphrase(passphrase, salt);
  const s = await seal(keys, 'backup', payload);
  return {
    app: 'marsad',
    kind: 'encrypted-backup',
    v: FORMAT,
    kdf: { name: 'PBKDF2-SHA-512', iterations: PBKDF2_ITERATIONS, salt: b64(salt) },
    data: { ctr: b64(s.ctr), tag: b64(s.tag), ct: b64(s.ct) },
  };
}

export async function readBackup(passphrase: string, file: unknown): Promise<unknown> {
  const b = file as Backup;
  if (b?.app !== 'marsad' || b.kind !== 'encrypted-backup' || b.v !== FORMAT) throw new Error('This is not a Marsad backup file');
  const iterations = b.kdf?.iterations;
  if (b.kdf?.name !== 'PBKDF2-SHA-512' || !Number.isInteger(iterations) || iterations < 100_000 || iterations > 5_000_000) {
    throw new Error('This backup uses settings Marsad does not accept');
  }
  const keys = await keysFromPassphrase(passphrase, unb64(b.kdf.salt), iterations);
  const sealed: Sealed = {
    v: FORMAT,
    ctr: unb64(b.data.ctr),
    tag: unb64(b.data.tag).buffer as ArrayBuffer,
    ct: unb64(b.data.ct).buffer as ArrayBuffer,
  };
  try {
    return await open(keys, 'backup', sealed);
  } catch {
    throw new Error('Wrong passphrase, or the file has been changed');
  }
}

/** Rough strength check for a passphrase, in plain words. */
export function passphraseProblem(p: string): string | null {
  if (p.length < 12) return 'Use at least 12 characters. Four unrelated words works well.';
  if (/^(.)\1+$/.test(p)) return 'That is one character repeated.';
  if (/^(password|passphrase|marsad|123456|qwerty|letmein)/i.test(p)) return 'That is too easy to guess.';
  if (new Set(p).size < 6) return 'Mix in more different characters.';
  return null;
}
