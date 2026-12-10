import { z } from 'zod';
import type { Camera } from '../../shared/types.js';
import { cleanText } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import { checkUrl, located, type CameraRecord } from './camera-kit.js';

// Webcams from Windy.com, through the Windy Webcams API (free key from
// api.windy.com/keys, set WINDY_WEBCAMS_KEY). This is how Marsad shows
// cameras in places whose governments publish none: the Gulf, the Levant,
// Türkiye, Egypt and most of the world. Each webcam's owner chose to share
// it on Windy, and Windy's terms allow showing them with its credit, each
// picture linking back to the webcam's page.
//
// Free keys get image addresses that stop working after ten minutes, so
// webcams are asked for by map area when someone zooms in, kept for eight
// minutes, and an expired picture is renewed by webcam id. The key stays on
// this server. As with every other camera, the browser asks this server for
// a picture by id, and the server only fetches addresses Windy gave it, on
// Windy's own image host.

const API = 'https://api.windy.com/webcams/api/v3/webcams';
const CELL = 3; // degrees
const CELL_TTL = 8 * 60_000;
const IMAGE_TTL = 9 * 60_000; // Windy's free tokens last ten minutes
const MAX_CELLS = 9;
const MAX_CACHED_CELLS = 400;
const HOURLY_BUDGET = 600; // requests to Windy per hour, at most

let key: string | undefined;
/** Set the operator's Windy Webcams API key (validated in config). */
export function setWindyKey(k: string | undefined): void {
  key = k;
}
export const windyEnabled = () => Boolean(key);

const Webcam = z.object({
  webcamId: z.number().int().positive().max(99_999_999_999),
  status: z.string(),
  title: z.string(),
  lastUpdatedOn: z.string().nullable().optional(),
  images: z
    .object({
      current: z.record(z.string(), z.string()).optional(),
    })
    .nullable()
    .optional(),
  location: z
    .object({
      latitude: z.number(),
      longitude: z.number(),
      city: z.string().nullable().optional(),
      country: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  urls: z.object({ detail: z.string().optional() }).nullable().optional(),
});
const Page = z.object({ webcams: z.array(z.unknown()).max(100) });

/** A picture address on Windy's image host, in the shape Windy uses, with nothing added. */
export function validWindyImage(v: string): string | undefined {
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return undefined;
  }
  if (url.search && !/^\?[A-Za-z0-9=&._~%-]{1,1000}$/.test(url.search)) return undefined;
  const bare = `${url.origin}${url.pathname}`;
  const ok = checkUrl(bare, 'images-webcams.windy.com', /^\/[0-9]{1,4}\/[0-9]{6,12}\/(current|daylight)\/(icon|thumbnail|preview|full)\/[0-9]{6,12}\.jpg$/);
  return ok ? `${ok}${url.search}` : undefined;
}

/** The webcam's own page on windy.com: pictures must link back to it. */
export function validWindyPage(v: string, id: number): string | undefined {
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:' || url.hostname !== 'www.windy.com' || url.search || url.username || url.port) return undefined;
    return url.pathname === `/webcams/${id}` ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Largest picture the free key allows, but never more than "preview". */
function pickImage(current: Record<string, string> | undefined): string | undefined {
  for (const size of ['preview', 'thumbnail', 'icon']) {
    const u = current?.[size];
    if (u) {
      const ok = validWindyImage(u);
      if (ok) return ok;
    }
  }
  return undefined;
}

export interface WindyRecord extends CameraRecord {
  imageUrl: string;
  expiresAt: number;
}

export function parseWindy(raw: unknown, now = Date.now()): { items: WindyRecord[]; rejected: number } {
  const p = Page.safeParse(raw);
  if (!p.success) throw new UpstreamError('unexpected webcam list', 'parse');
  const items: WindyRecord[] = [];
  let rejected = 0;
  for (const r of p.data.webcams) {
    const w = Webcam.safeParse(r);
    if (!w.success) {
      rejected += 1;
      continue;
    }
    const c = w.data;
    if (c.status !== 'active') continue;
    const updated = Date.parse(c.lastUpdatedOn ?? '');
    // A webcam that has not sent a picture for a day is not showing what is there now.
    if (Number.isFinite(updated) && now - updated > 24 * 3600_000) continue;
    const imageUrl = pickImage(c.images?.current);
    const lat = c.location?.latitude;
    const lon = c.location?.longitude;
    const name = cleanText(c.title, 100);
    const link = c.urls?.detail ? validWindyPage(c.urls.detail, c.webcamId) : undefined;
    if (!imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    const place = [cleanText(c.location?.city ?? '', 40), cleanText(c.location?.country ?? '', 40)].filter(Boolean).join(', ');
    items.push({
      id: `wy-${c.webcamId}`,
      name,
      lat: lat as number,
      lon: lon as number,
      region: place || 'Webcam',
      publisher: 'Windy.com webcams',
      every: 600,
      link: link ?? `https://www.windy.com/webcams/${c.webcamId}`,
      imageUrl,
      expiresAt: now + IMAGE_TTL,
    });
  }
  return { items, rejected };
}

// --- budget, cells and records ---------------------------------------------------

let spent: number[] = [];
function spend(now = Date.now()): void {
  spent = spent.filter((t) => now - t < 3600_000);
  if (spent.length >= HOURLY_BUDGET) throw new UpstreamError('webcam request budget used up for this hour', 'blocked');
  spent.push(now);
}

async function ask(url: string): Promise<unknown> {
  if (!key) throw new UpstreamError('no Windy key configured', 'blocked');
  spend();
  return fetchJson(url, { maxBytes: 512 * 1024, timeoutMs: 15_000, headers: { 'x-windy-api-key': key } });
}

const cells = new Map<string, { at: number; ids: string[] }>();
const records = new Map<string, WindyRecord>();
const pending = new Map<string, Promise<string[]>>();

export function windyRecord(id: string): WindyRecord | undefined {
  return records.get(id);
}

/** A fresh picture address for a webcam whose last one has expired. */
export async function renewWindyImage(id: string): Promise<string | undefined> {
  const rec = records.get(id);
  if (!rec) return undefined;
  if (Date.now() < rec.expiresAt) return rec.imageUrl;
  const n = id.slice(3);
  if (!/^[0-9]{6,12}$/.test(n)) return undefined;
  const raw = (await ask(`${API}/${n}?include=images,location,urls&lang=en`)) as unknown;
  const { items } = parseWindy({ webcams: [raw] });
  const fresh = items.find((x) => x.id === id);
  if (!fresh) return undefined;
  records.set(id, fresh);
  return fresh.imageUrl;
}

function cellKey(lat: number, lon: number): string {
  return `${Math.floor(lat / CELL) * CELL},${Math.floor(lon / CELL) * CELL}`;
}

async function loadCell(k: string): Promise<string[]> {
  const have = cells.get(k);
  if (have && Date.now() - have.at < CELL_TTL) return have.ids;
  const running = pending.get(k);
  if (running) return running;
  const [s, w] = k.split(',').map(Number);
  const n = Math.min(90, s + CELL);
  const e = Math.min(180, w + CELL);
  const job = (async () => {
    // Windy's box order: north, east, south, west.
    const url = `${API}?bbox=${n},${e},${s},${w}&limit=50&sortKey=popularity&sortDirection=desc&include=images,location,urls&lang=en`;
    const { items } = parseWindy(await ask(url));
    for (const r of items) records.set(r.id, r);
    const ids = items.map((r) => r.id);
    cells.set(k, { at: Date.now(), ids });
    if (cells.size > MAX_CACHED_CELLS) {
      const oldest = [...cells.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
      for (const [old] of oldest) cells.delete(old);
      const keep = new Set([...cells.values()].flatMap((c) => c.ids));
      for (const id of records.keys()) if (!keep.has(id)) records.delete(id);
    }
    return ids;
  })();
  pending.set(k, job);
  try {
    return await job;
  } finally {
    pending.delete(k);
  }
}

/** The cells covering a box, nearest the middle first. */
export function windyCells(west: number, south: number, east: number, north: number): string[] {
  const out: { k: string; d: number }[] = [];
  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  for (let lat = Math.floor(south / CELL) * CELL; lat < north; lat += CELL) {
    for (let lon = Math.floor(west / CELL) * CELL; lon < east; lon += CELL) {
      out.push({ k: cellKey(lat, lon), d: Math.hypot(lat + CELL / 2 - cy, lon + CELL / 2 - cx) });
    }
  }
  return out.sort((a, b) => a.d - b.d).map((x) => x.k);
}

const toCamera = ({ imageUrl: _i, expiresAt: _e, streamUrl: _s, maxAge: _m, ...c }: WindyRecord): Camera => c;

export async function webcamsInBox(west: number, south: number, east: number, north: number): Promise<{ items: Camera[]; partial: boolean }> {
  const all = windyCells(west, south, east, north);
  const wanted = all.slice(0, MAX_CELLS);
  const results = await Promise.allSettled(wanted.map(loadCell));
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length === wanted.length && wanted.length > 0) throw (failed[0] as PromiseRejectedResult).reason;
  const out = new Map<string, Camera>();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const id of r.value) {
      const rec = records.get(id);
      if (rec && rec.lat >= south && rec.lat <= north && rec.lon >= west && rec.lon <= east) out.set(id, toCamera(rec));
    }
  }
  return { items: [...out.values()], partial: failed.length > 0 || all.length > wanted.length };
}

/** Test hook. */
export function _resetWindy(): void {
  cells.clear();
  records.clear();
  pending.clear();
  spent = [];
}
