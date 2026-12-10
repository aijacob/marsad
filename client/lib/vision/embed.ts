// Image embeddings: a list of numbers that describes what a picture looks
// like, so that two pictures of the same kind of thing land close together.
// They come out of the model normalised to length 1, and are kept as one
// signed byte per number (about 1 KB each), which loses almost nothing for
// comparing pictures.

export type Embedding = Int8Array;

export function quantize(v: ArrayLike<number>): Embedding {
  let norm = 0;
  for (let i = 0; i < v.length; i += 1) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i += 1) out[i] = Math.max(-127, Math.min(127, Math.round((v[i] / norm) * 127)));
  return out;
}

/** Cosine similarity, from -1 (opposite) through 0 (unrelated) to 1 (the same). */
export function similarity(a: Embedding, b: Embedding): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function toB64(e: Embedding): string {
  let s = '';
  const u = new Uint8Array(e.buffer, e.byteOffset, e.byteLength);
  for (let i = 0; i < u.length; i += 1) s += String.fromCharCode(u[i]);
  return btoa(s);
}

export function fromB64(s: string): Embedding {
  try {
    const bin = atob(s);
    const out = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = (bin.charCodeAt(i) << 24) >> 24;
    return out;
  } catch {
    return new Int8Array(0);
  }
}

/** Embeddings are cached after decoding; sightings and examples keep the text form. */
const decoded = new Map<string, Embedding>();
export function emb(s: string): Embedding {
  let e = decoded.get(s);
  if (!e) {
    e = fromB64(s);
    if (decoded.size > 8_000) decoded.clear();
    decoded.set(s, e);
  }
  return e;
}
