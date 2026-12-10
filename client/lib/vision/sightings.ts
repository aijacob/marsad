import { emb, similarity, type Embedding } from './embed';
import { cocoFor, isCoco, normalise } from './labels';
import { corrected, namesForObject, namesForView, type Knowledge } from './knowledge';
import { looksLikePlate, plateKey } from './plates';

// What your cameras saw: one record per moment something was in view, with a
// small picture, what was found where, and the embeddings that let Marsad
// search by example and apply what you teach it to the past as well.
// Everything stays encrypted in this browser.

export interface SeenObject {
  /** what the detector saw (one of its 80 categories) */
  label: string;
  score: number;
  /** box as fractions of the picture: x, y, width, height */
  box: [number, number, number, number];
  /** embedding of the object's crop; empty for people, who are never compared */
  emb: string;
  /** names you taught that this object matched */
  names?: string[];
  /** a sharp close-up from the full picture, and the part of the picture it shows */
  crop?: string;
  cropBox?: [number, number, number, number];
  /** a number plate read on this vehicle (own cameras with plate reading on) */
  plate?: SeenPlate;
}

export interface SeenPlate {
  text: string;
  confidence: number;
  region?: string;
  box: [number, number, number, number];
  crop: string;
  cropBox?: [number, number, number, number];
}

export interface Sighting {
  id: string;
  cam: string;
  camName: string;
  /** first and last time this scene was seen */
  time: number;
  last: number;
  thumb: string;
  objects: SeenObject[];
  view: string;
  viewNames?: string[];
}

export const MAX_SIGHTINGS = 400;

export function isSightingList(v: unknown): v is Sighting[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_SIGHTINGS &&
    v.every(
      (s) =>
        s &&
        typeof s.id === 'string' &&
        typeof s.cam === 'string' &&
        typeof s.camName === 'string' &&
        typeof s.time === 'number' &&
        typeof s.last === 'number' &&
        typeof s.thumb === 'string' &&
        s.thumb.startsWith('data:image/jpeg;base64,') &&
        s.thumb.length <= 160_000 &&
        typeof s.view === 'string' &&
        Array.isArray(s.objects) &&
        s.objects.length <= 30 &&
        s.objects.every(
          (o: SeenObject) =>
            o &&
            typeof o.label === 'string' &&
            typeof o.score === 'number' &&
            Array.isArray(o.box) &&
            o.box.length === 4 &&
            o.box.every((n) => typeof n === 'number' && n >= -0.01 && n <= 1.01) &&
            typeof o.emb === 'string' &&
            (o.crop === undefined || (typeof o.crop === 'string' && o.crop.startsWith('data:image/jpeg;base64,') && o.crop.length <= 60_000)) &&
            (o.plate === undefined ||
              (!!o.plate &&
                typeof o.plate.text === 'string' &&
                /^[A-Z0-9]{1,12}$/.test(o.plate.text) &&
                typeof o.plate.confidence === 'number' &&
                typeof o.plate.crop === 'string' &&
                o.plate.crop.startsWith('data:image/jpeg;base64,') &&
                o.plate.crop.length <= 60_000)),
        ),
    )
  );
}

/** Apply what has been taught: learned names, and corrections to the detector. */
export function applyKnowledge(s: Sighting, k: Knowledge): Sighting {
  const objects = s.objects
    .filter((o) => !(o.emb && corrected(k, emb(o.emb), o.label)))
    .map((o) => {
      const names = o.label === 'person' ? [] : namesForObject(k, emb(o.emb), o.label);
      return names.length ? { ...o, names } : { ...o, names: undefined };
    });
  const viewNames = namesForView(k, emb(s.view), s.cam);
  return { ...s, objects, viewNames: viewNames.length ? viewNames : undefined };
}

function sameScene(a: Sighting, b: Sighting): boolean {
  const la = a.objects.map((o) => o.label).sort().join('|');
  const lb = b.objects.map((o) => o.label).sort().join('|');
  if (la !== lb) return false;
  const pa = a.objects.map((o) => o.plate?.text ?? '').filter(Boolean).sort().join('|');
  const pb = b.objects.map((o) => o.plate?.text ?? '').filter(Boolean).sort().join('|');
  if (pa && pb && pa !== pb) return false;
  if ((a.viewNames ?? []).join('|') !== (b.viewNames ?? []).join('|')) return false;
  // Every object must still be there, looking much the same, in much the same place.
  return a.objects.every((o) =>
    b.objects.some((p) => {
      if (p.label !== o.label) return false;
      const dx = Math.abs(p.box[0] + p.box[2] / 2 - (o.box[0] + o.box[2] / 2));
      const dy = Math.abs(p.box[1] + p.box[3] / 2 - (o.box[1] + o.box[3] / 2));
      if (dx > 0.08 || dy > 0.08) return false;
      return !o.emb || !p.emb || similarity(emb(o.emb), emb(p.emb)) >= 0.85;
    }),
  );
}

/**
 * Add a new sighting. A car parked for an hour is one sighting whose last
 * time moves on, not 240 copies of the same picture. Returns the new list and
 * whether this was something new.
 */
export function addSighting(list: Sighting[], s: Sighting, keepDays: number, now = Date.now()): { list: Sighting[]; fresh: boolean } {
  const cutoff = now - keepDays * 86_400_000;
  const prev = list.find((x) => x.cam === s.cam);
  if (prev && s.time - prev.last < 10 * 60_000 && sameScene(prev, s)) {
    const updated = { ...prev, last: s.time };
    return { list: list.map((x) => (x === prev ? updated : x)), fresh: false };
  }
  const next = [s, ...list.filter((x) => x.last >= cutoff)].slice(0, MAX_SIGHTINGS);
  return { list: next, fresh: true };
}

export interface SightingQuery {
  text: string;
  cam?: string;
  since?: number;
}

/** What a search matches inside one sighting, or null when it does not match. */
export function matchSighting(s: Sighting, q: SightingQuery): string[] | null {
  if (q.cam && s.cam !== q.cam) return null;
  if (q.since && s.last < q.since) return null;
  const text = normalise(q.text);
  if (!text) return [];
  const hits = new Set<string>();
  // "plates": every number plate read.
  if (/^((number|licen[cs]e) )?plates?$|^(لوحه|لوحات|اللوحات|لوحات الارقام|لوحه الارقام)$/.test(text)) {
    for (const o of s.objects) if (o.plate) hits.add(o.plate.text);
    return hits.size ? [...hits] : null;
  }
  // A plate, or part of one: compared on letters and digits, look-alikes folded.
  if (looksLikePlate(q.text)) {
    const key = plateKey(q.text);
    for (const o of s.objects) if (o.plate && plateKey(o.plate.text).includes(key)) hits.add(o.plate.text);
    if (hits.size) return [...hits];
  }
  // Try the whole phrase first ("my van", "gate open"), then each word.
  const words = [text, ...text.split(' ').filter((w) => w.length > 1 && !STOP.has(w))];
  for (const w of words) {
    const coco = new Set(cocoFor(w));
    for (const o of s.objects) {
      if (coco.has(o.label as never)) hits.add(o.label);
      for (const n of o.names ?? []) if (fuzzy(normalise(n), w)) hits.add(n);
    }
    for (const n of s.viewNames ?? []) if (fuzzy(normalise(n), w)) hits.add(n);
    if (w === text && fuzzy(normalise(s.camName), w)) hits.add(s.camName);
    if (hits.size && w === text) break;
  }
  return hits.size ? [...hits] : null;
}

const STOP = new Set(['a', 'an', 'the', 'my', 'our', 'of', 'on', 'in', 'at', 'with', 'and', 'any', 'some', 'show', 'find', 'me', 'في', 'من', 'على', 'عن']);

function fuzzy(name: string, w: string): boolean {
  if (!name || !w) return false;
  if (name === w || name.includes(w) || (w.length >= 4 && w.includes(name))) return true;
  return name.split(' ').some((part) => part.length >= 3 && (part === w || part === w.replace(/s$/, '')));
}

export function searchSightings(list: Sighting[], q: SightingQuery): { s: Sighting; hits: string[] }[] {
  const out: { s: Sighting; hits: string[] }[] = [];
  for (const s of list) {
    const hits = matchSighting(s, q);
    if (hits) out.push({ s, hits });
  }
  // A search for something you taught ("black car") means that, not every car.
  const phrase = normalise(q.text);
  const taught = (h: string) => !isCoco(h) && normalise(h) === phrase;
  const exact = phrase.includes(' ') ? out.filter((r) => r.hits.some(taught)) : [];
  return (exact.length ? exact.map((r) => ({ ...r, hits: r.hits.filter(taught) })) : out).sort((a, b) => b.s.last - a.s.last);
}

/** Sightings with something that looks like this object (search by example). */
export function similarSightings(list: Sighting[], e: Embedding, min = 0.72): { s: Sighting; score: number; index: number }[] {
  const out: { s: Sighting; score: number; index: number }[] = [];
  for (const s of list) {
    let top = -1;
    let index = -1;
    s.objects.forEach((o, i) => {
      if (!o.emb) return;
      const v = similarity(emb(o.emb), e);
      if (v > top) {
        top = v;
        index = i;
      }
    });
    if (top >= min) out.push({ s, score: top, index });
  }
  return out.sort((a, b) => b.score - a.score || b.s.last - a.s.last);
}

/** The most common things in a list of sightings, for quick filter chips. */
export function topLabels(list: Sighting[], n = 8): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const s of list) {
    const seen = new Set<string>();
    for (const o of s.objects) {
      seen.add(o.label);
      for (const nm of o.names ?? []) seen.add(nm);
    }
    for (const v of s.viewNames ?? []) seen.add(v);
    for (const l of seen) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || (isCoco(a.label) ? 1 : -1))
    .slice(0, n);
}
