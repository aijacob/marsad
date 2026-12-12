// Pinned cameras, camera search, and what is around a camera.
//
// Pins are copies of the public camera records (no pictures), kept in the
// encrypted store like everything else you set up, so the wall opens the
// same way next time even before the camera list has loaded.

import type { Camera, GeoEvent, NewsItem } from '../../shared/types';
import { normArabic } from './assistant/intents';

/**
 * Most cameras on the wall at once. Each still refreshes every 30 seconds
 * or more, so a full wall stays well inside the server's default of 90
 * pictures a minute per visitor.
 */
export const MAX_PINS = 16;
/** Live video tiles on the wall at once; the rest show stills. */
export const MAX_LIVE_TILES = 2;
/** Stills on the wall are never fetched more often than this. */
export const WALL_REFRESH_S = 30;

export interface PinnedCamera extends Camera {
  pinnedAt: number;
}

const ID = /^[a-z]{2,3}-[A-Za-z0-9._:-]{1,100}$/;
const WINDY_PAGE = /^https:\/\/www\.windy\.com\/webcams\/[0-9]{6,12}$/;

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v: unknown, max: number) => v === undefined || str(v, max);

function isPin(v: unknown): v is PinnedCamera {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    str(p.id, 110) &&
    ID.test(p.id) &&
    str(p.name, 200) &&
    str(p.region, 200) &&
    str(p.publisher, 120) &&
    optStr(p.view, 120) &&
    typeof p.lat === 'number' &&
    typeof p.lon === 'number' &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lon) <= 180 &&
    (p.live === undefined || typeof p.live === 'boolean') &&
    (p.videoOnly === undefined || typeof p.videoOnly === 'boolean') &&
    (p.every === undefined || (typeof p.every === 'number' && p.every > 0 && p.every < 86_400)) &&
    (p.link === undefined || (typeof p.link === 'string' && WINDY_PAGE.test(p.link))) &&
    typeof p.pinnedAt === 'number' &&
    Number.isFinite(p.pinnedAt)
  );
}

/** A saved pin list, checked item by item: anything malformed is refused whole. */
export function isPinList(v: unknown): v is PinnedCamera[] {
  if (!Array.isArray(v) || v.length > MAX_PINS) return false;
  const ids = new Set<string>();
  for (const p of v) {
    if (!isPin(p) || ids.has(p.id)) return false;
    ids.add(p.id);
  }
  return true;
}

/** Only the fields a camera record has, so nothing extra is ever saved. */
export function toPin(c: Camera, at = Date.now()): PinnedCamera {
  const pin: PinnedCamera = { id: c.id, name: c.name, lat: c.lat, lon: c.lon, region: c.region, publisher: c.publisher, pinnedAt: at };
  if (c.view) pin.view = c.view;
  if (c.live) pin.live = true;
  if (c.videoOnly) pin.videoOnly = true;
  if (c.every) pin.every = c.every;
  if (c.link) pin.link = c.link;
  return pin;
}

/** Pin or unpin. Returns the list unchanged when it is full. */
export function togglePin(pins: PinnedCamera[], c: Camera, at = Date.now()): PinnedCamera[] {
  if (pins.some((p) => p.id === c.id)) return pins.filter((p) => p.id !== c.id);
  if (pins.length >= MAX_PINS) return pins;
  return [...pins, toPin(c, at)];
}

/** Pin several, skipping ones already pinned, up to the limit. */
export function pinMany(pins: PinnedCamera[], cams: Camera[], at = Date.now()): PinnedCamera[] {
  const have = new Set(pins.map((p) => p.id));
  const out = [...pins];
  for (const c of cams) {
    if (out.length >= MAX_PINS) break;
    if (have.has(c.id)) continue;
    have.add(c.id);
    out.push(toPin(c, at));
  }
  return out;
}

/** Move one pin to another pin's place (drag and drop on the wall). */
export function movePin(pins: PinnedCamera[], id: string, toId: string): PinnedCamera[] {
  const from = pins.findIndex((p) => p.id === id);
  const to = pins.findIndex((p) => p.id === toId);
  if (from < 0 || to < 0 || from === to) return pins;
  const out = [...pins];
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  return out;
}

// --- search ------------------------------------------------------------------

/** Lower case, no accents, Arabic letter forms folded: "Dirección" finds "direccion". */
export function fold(s: string): string {
  return normArabic(s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')).replace(/ß/g, 'ss').replace(/[ðđ]/g, 'd').replace(/þ/g, 'th').replace(/[æ]/g, 'ae').replace(/[ø]/g, 'o');
}

// Words that say what is wanted rather than where: "cameras in London".
const STOP = new Set(['camera', 'cameras', 'cam', 'cams', 'webcam', 'webcams', 'traffic', 'in', 'near', 'at', 'on', 'the', 'show', 'find', 'كاميرا', 'كاميرات', 'في', 'قرب', 'عند']);

interface Hay {
  name: string;
  region: string;
  view: string;
  publisher: string;
}
const hays = new WeakMap<Camera, Hay>();
function hay(c: Camera): Hay {
  let h = hays.get(c);
  if (!h) {
    h = { name: fold(c.name), region: fold(c.region), view: fold(c.view ?? ''), publisher: fold(c.publisher) };
    hays.set(c, h);
  }
  return h;
}

function wordStart(text: string, w: string): boolean {
  let i = text.indexOf(w);
  while (i >= 0) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true;
    i = text.indexOf(w, i + 1);
  }
  return false;
}

/** The words of a camera search, folded, without filler words. */
export function searchWords(query: string): string[] {
  const words = fold(query)
    .split(/[\s,/·]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  const kept = words.filter((w) => !STOP.has(w));
  return kept.length ? kept : words.filter((w) => w.length > 1 && !['in', 'at', 'on', 'the'].includes(w));
}

/**
 * Cameras matching every word of the query in their name, road, view,
 * place or publisher, best first: a name that starts with the query, then
 * whole words in the name, then the place.
 */
export function searchCameras(cams: readonly Camera[], query: string, limit = 20): Camera[] {
  const words = searchWords(query);
  if (!words.length || words.join('').length < 2) return [];
  const whole = words.join(' ');
  const scored: { c: Camera; s: number }[] = [];
  for (const c of cams) {
    const h = hay(c);
    let s = 0;
    let ok = true;
    for (const w of words) {
      let best = 0;
      if (h.name.startsWith(w)) best = 6;
      else if (wordStart(h.name, w)) best = 4;
      // Inside a word ("oxford" in "Roxford") counts least, and not for short words.
      else if (w.length >= 3 && h.name.includes(w)) best = 1;
      if (wordStart(h.region, w)) best = Math.max(best, 3);
      else if (h.region.includes(w)) best = Math.max(best, 1.5);
      if (wordStart(h.view, w)) best = Math.max(best, 1.2);
      if (wordStart(h.publisher, w)) best = Math.max(best, 0.6);
      if (!best) {
        ok = false;
        break;
      }
      s += best;
    }
    if (!ok) continue;
    if (h.name === whole) s += 10;
    else if (h.name.startsWith(whole)) s += 3;
    // A city's own cameras before a street named after it ("Toronto" vs "Toronto Street").
    if (h.region === whole || h.region.startsWith(`${whole},`)) s += 5;
    scored.push({ c, s });
  }
  scored.sort((a, b) => b.s - a.s || a.c.name.length - b.c.name.length || a.c.name.localeCompare(b.c.name));
  return scored.slice(0, limit).map((x) => x.c);
}

// --- around a camera ---------------------------------------------------------

export function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface Near<T> {
  item: T;
  km: number;
}

/** Other cameras within `radiusKm`, nearest first. */
export function nearbyCameras(cams: readonly Camera[], from: Camera, radiusKm = 15, limit = 6): Near<Camera>[] {
  const dLat = radiusKm / 111;
  const out: Near<Camera>[] = [];
  for (const c of cams) {
    if (c.id === from.id || Math.abs(c.lat - from.lat) > dLat) continue;
    const km = kmBetween(from.lat, from.lon, c.lat, c.lon);
    if (km <= radiusKm) out.push({ item: c, km });
  }
  return out.sort((a, b) => a.km - b.km).slice(0, limit);
}

/** Events within `radiusKm`, most recent first. */
export function nearbyEvents(events: readonly GeoEvent[], lat: number, lon: number, radiusKm = 250, limit = 4): Near<GeoEvent>[] {
  const out: Near<GeoEvent>[] = [];
  for (const e of events) {
    const km = kmBetween(lat, lon, e.lat, e.lon);
    if (km <= radiusKm) out.push({ item: e, km });
  }
  return out.sort((a, b) => b.item.time - a.item.time).slice(0, limit);
}

/**
 * News placed near a point. Stories placed only by country are left out:
 * the country's middle says nothing about what is near this camera.
 */
export function nearbyNews(items: readonly NewsItem[], lat: number, lon: number, radiusKm = 40, limit = 4): Near<NewsItem>[] {
  const out: Near<NewsItem>[] = [];
  for (const n of items) {
    if (n.lat === undefined || n.lon === undefined || n.precision === 'country') continue;
    const km = kmBetween(lat, lon, n.lat, n.lon);
    if (km <= (n.precision === 'region' ? radiusKm * 2 : radiusKm)) out.push({ item: n, km });
  }
  return out.sort((a, b) => b.item.time - a.item.time).slice(0, limit);
}

/** The most useful place to search for more cameras like this one: its city. */
export function regionQuery(c: Camera): string {
  return c.region.split(',')[0].trim();
}
