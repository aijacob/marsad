import { emb, similarity, type Embedding } from './embed';

// What you have taught Marsad. The detector itself is a fixed model that
// knows 80 everyday things. On top of it, Marsad keeps your examples and
// compares every new sighting with them (nearest neighbours on image
// embeddings), so it learns your own names for things ("my van", "parcel",
// "gate open") from a handful of pictures, and learns from its mistakes when
// you correct it. Nothing is uploaded: the examples live encrypted in this
// browser.
//
// One firm rule: Marsad can tell that a person is there, but it will not
// learn to recognise who. Examples cannot be taken from people.

export interface Example {
  id: string;
  /** a custom name, or "not:<category>" to teach the detector it was wrong */
  label: string;
  /** a positive example, or a picture of something that is not this label */
  kind: 'pos' | 'neg';
  /** an object in the picture, or the whole view of one camera */
  scope: 'object' | 'view';
  /** for object examples: the category the detector saw it as */
  base?: string;
  /** for view examples: the camera */
  cam?: string;
  emb: string;
  thumb?: string;
  at: number;
}

export interface Knowledge {
  examples: Example[];
}

export const EMPTY_KNOWLEDGE: Knowledge = { examples: [] };
const MAX_EXAMPLES = 800;
const MAX_PER_LABEL = 80;

/** How alike two pictures must be before a learned name is used. */
export const OBJECT_MATCH = 0.7;
export const VIEW_MATCH = 0.75;
/** How alike a detection must be to a "that was wrong" example to be dropped. */
export const NOT_MATCH = 0.82;

export function isKnowledge(v: unknown): v is Knowledge {
  if (!v || typeof v !== 'object' || !Array.isArray((v as Knowledge).examples)) return false;
  const list = (v as Knowledge).examples;
  return (
    list.length <= MAX_EXAMPLES &&
    list.every(
      (e) =>
        e &&
        typeof e.id === 'string' &&
        typeof e.label === 'string' &&
        e.label.length > 0 &&
        e.label.length <= 60 &&
        (e.kind === 'pos' || e.kind === 'neg') &&
        (e.scope === 'object' || e.scope === 'view') &&
        typeof e.emb === 'string' &&
        e.emb.length <= 4_000 &&
        (e.thumb === undefined || (typeof e.thumb === 'string' && e.thumb.length <= 40_000 && e.thumb.startsWith('data:image/jpeg;base64,'))) &&
        typeof e.at === 'number',
    )
  );
}

/** Tidy a name someone typed. Returns null for names that cannot be used. */
export function cleanLabel(raw: string): string | null {
  const s = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!s || s.toLowerCase().startsWith('not:')) return null;
  return s;
}

export function learn(k: Knowledge, ex: Example): Knowledge {
  if (ex.scope === 'object' && ex.base === 'person') return k; // never learn who someone is
  let list = [...k.examples, ex];
  const same = list.filter((e) => e.label === ex.label);
  if (same.length > MAX_PER_LABEL) {
    const drop = new Set(same.slice(0, same.length - MAX_PER_LABEL).map((e) => e.id));
    list = list.filter((e) => !drop.has(e.id));
  }
  if (list.length > MAX_EXAMPLES) list = list.slice(list.length - MAX_EXAMPLES);
  return { examples: list };
}

export function forgetLabel(k: Knowledge, label: string): Knowledge {
  return { examples: k.examples.filter((e) => e.label !== label && e.label !== `not:${label}`) };
}

export function forgetExample(k: Knowledge, id: string): Knowledge {
  return { examples: k.examples.filter((e) => e.id !== id) };
}

/** Every custom name taught so far, with how many pictures back it up. */
export function taughtLabels(k: Knowledge): { label: string; scope: 'object' | 'view'; pos: number; neg: number }[] {
  const by = new Map<string, { label: string; scope: 'object' | 'view'; pos: number; neg: number }>();
  for (const e of k.examples) {
    if (e.label.startsWith('not:')) continue;
    const row = by.get(e.label) ?? { label: e.label, scope: e.scope, pos: 0, neg: 0 };
    if (e.kind === 'pos') row.pos += 1;
    else row.neg += 1;
    by.set(e.label, row);
  }
  return [...by.values()].sort((a, b) => b.pos - a.pos || a.label.localeCompare(b.label));
}

function best(list: Example[], e: Embedding): number {
  let top = -1;
  for (const x of list) top = Math.max(top, similarity(emb(x.emb), e));
  return top;
}

/** Was the detector told that something like this is not a <base>? */
export function corrected(k: Knowledge, e: Embedding, base: string): boolean {
  if (!e.length) return false;
  const nots = k.examples.filter((x) => x.label === `not:${base}`);
  return nots.length > 0 && best(nots, e) >= NOT_MATCH;
}

/**
 * The custom names an object earns. A name is given when the object is close
 * enough to that name's examples, and closer to them than to any picture
 * someone marked as not being it.
 */
export function namesForObject(k: Knowledge, e: Embedding, base: string): string[] {
  if (!e.length || base === 'person') return [];
  const byLabel = new Map<string, { pos: Example[]; neg: Example[] }>();
  for (const x of k.examples) {
    if (x.scope !== 'object' || x.label.startsWith('not:')) continue;
    const g = byLabel.get(x.label) ?? { pos: [], neg: [] };
    (x.kind === 'pos' ? g.pos : g.neg).push(x);
    byLabel.set(x.label, g);
  }
  const out: { label: string; score: number }[] = [];
  for (const [label, g] of byLabel) {
    if (!g.pos.length) continue;
    const p = best(g.pos, e);
    const n = g.neg.length ? best(g.neg, e) : -1;
    if (p >= OBJECT_MATCH && p > n + 0.02) out.push({ label, score: p });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 2).map((x) => x.label);
}

/**
 * Names for the whole view of one camera, like "gate open". Every picture
 * from one camera looks much alike, so a name is only given when the view is
 * clearly closer to that name's examples than to everything else taught for
 * this camera, including pictures marked as not being it.
 */
export function namesForView(k: Knowledge, e: Embedding, cam: string): string[] {
  if (!e.length) return [];
  const mine = k.examples.filter((x) => x.scope === 'view' && x.cam === cam);
  const labels = [...new Set(mine.filter((x) => x.kind === 'pos').map((x) => x.label))];
  const out: string[] = [];
  for (const label of labels) {
    const p = best(mine.filter((x) => x.label === label && x.kind === 'pos'), e);
    const rivals = mine.filter((x) => (x.label === label ? x.kind === 'neg' : x.kind === 'pos'));
    if (!rivals.length) continue; // needs at least one picture of something else to compare with
    const r = best(rivals, e);
    if (p >= VIEW_MATCH && p > r + 0.01) out.push(label);
  }
  return out;
}
