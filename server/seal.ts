import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

// Layered encryption for the files this server keeps: the push subscriber
// list and the audit log. The same three layers the browser uses:
//
//   1. AES-256-GCM, with its own key and a random 96-bit nonce
//   2. ChaCha20-Poly1305 over that, with a second, unrelated key and nonce
//   3. an HMAC-SHA-512 seal over everything, with a third key
//
// AES and ChaCha20 are built on completely different mathematics, so a break
// in one still leaves the other standing, and the seal refuses any changed
// byte before either cipher runs. All three keys come from HKDF-SHA-512 with
// a different label for each layer and each purpose.

export interface ServerKeys {
  gcm: Buffer;
  cc: Buffer;
  mac: Buffer;
}

const SALT = Buffer.from('marsad v3 server');

/** Three independent keys for one purpose, from one or more secrets. */
export function serverKeys(purpose: string, ...secrets: (Buffer | null | undefined)[]): ServerKeys {
  const parts = secrets.filter((s): s is Buffer => !!s && s.length > 0);
  if (!parts.length) throw new Error('no secret to derive keys from');
  // Length-prefix each secret so two different pairs can never collide.
  const ikm = Buffer.concat(parts.flatMap((p) => [Buffer.from(Uint32Array.of(p.length).buffer), p]));
  const k = (layer: string, n: number) => Buffer.from(hkdfSync('sha512', ikm, SALT, Buffer.from(`marsad v3 ${purpose} ${layer}`), n));
  return { gcm: k('aes-256-gcm', 32), cc: k('chacha20-poly1305', 32), mac: k('hmac-sha-512', 64) };
}

export function wipeKeys(k: ServerKeys): void {
  k.gcm.fill(0);
  k.cc.fill(0);
  k.mac.fill(0);
}

const TAG = 16;
const MAC = 64;

function seal(k: ServerKeys, aad: Buffer, bind: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const a = createCipheriv('aes-256-gcm', k.gcm, iv);
  a.setAAD(aad);
  const inner = Buffer.concat([iv, a.update(plain), a.final(), a.getAuthTag()]);
  const n = randomBytes(12);
  const c = createCipheriv('chacha20-poly1305', k.cc, n, { authTagLength: TAG });
  c.setAAD(aad, { plaintextLength: inner.length });
  const outer = Buffer.concat([n, c.update(inner), c.final(), c.getAuthTag()]);
  const mac = createHmac('sha512', k.mac).update(aad).update(Buffer.from([0])).update(bind).update(outer).digest();
  return Buffer.concat([outer, mac]);
}

/**
 * Encrypt with all three layers. `bind` is covered by the seal but not
 * stored: the audit log passes the previous entry's seal, which chains them.
 */
export function sealBuffer(k: ServerKeys, aad: Buffer, plain: Buffer, bind: Buffer = Buffer.alloc(0)): Buffer {
  return seal(k, aad, bind, plain);
}

/** The seal at the end of a sealed buffer. */
export function sealOf(b: Buffer): Buffer {
  return b.subarray(b.length - MAC);
}

/** Throws unless every layer checks out. */
export function openBuffer(k: ServerKeys, aad: Buffer, b: Buffer, bind: Buffer = Buffer.alloc(0)): Buffer {
  if (b.length < 12 + 12 + TAG + TAG + MAC) throw new Error('sealed data is too short');
  const outer = b.subarray(0, b.length - MAC);
  const want = createHmac('sha512', k.mac).update(aad).update(Buffer.from([0])).update(bind).update(outer).digest();
  if (!timingSafeEqual(want, sealOf(b))) throw new Error('sealed data failed its integrity check');
  const n = outer.subarray(0, 12);
  const c = createDecipheriv('chacha20-poly1305', k.cc, n, { authTagLength: TAG });
  c.setAAD(aad, { plaintextLength: outer.length - 12 - TAG });
  c.setAuthTag(outer.subarray(outer.length - TAG));
  const inner = Buffer.concat([c.update(outer.subarray(12, outer.length - TAG)), c.final()]);
  const iv = inner.subarray(0, 12);
  const a = createDecipheriv('aes-256-gcm', k.gcm, iv);
  a.setAAD(aad);
  a.setAuthTag(inner.subarray(inner.length - TAG));
  return Buffer.concat([a.update(inner.subarray(12, inner.length - TAG)), a.final()]);
}
