import { createHash } from 'node:crypto';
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
// minutes, and an expired picture is renewed by webcam id. As with every
// other camera, the browser asks this server for a picture by id, and the
// server only fetches addresses Windy gave it, on Windy's own image hosts.
//
// Keys. The operator's key (WINDY_WEBCAMS_KEY) serves every visitor. A
// visitor can instead bring their own key, sent with their own requests in
// a header: it is used only for those requests, never written down, never
// logged, and gets its own cache and hourly budget, so what one person's key
// found is never served to anyone else and nobody spends anyone else's quota.

const API = 'https://api.windy.com/webcams/api/v3/webcams';
const CELL = 3; // degrees
const CELL_TTL = 8 * 60_000;
const IMAGE_TTL = 9 * 60_000; // Windy's free tokens last ten minutes
const MAX_CELLS = 9;
const MAX_CACHED_CELLS = 400;
const HOURLY_BUDGET = 600; // requests to Windy per hour, at most

export const WINDY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_USER_KEYS = 200;
const USER_IDLE = 3600_000;

interface Ctx {
  key: string;
  cells: Map<string, { at: number; ids: string[] }>;
  pending: Map<string, Promise<string[]>>;
  spent: number[];
  usedAt: number;
}
const newCtx = (key: string): Ctx => ({ key, cells: new Map(), pending: new Map(), spent: [], usedAt: Date.now() });

let operator: Ctx | undefined;
const visitors = new Map<string, Ctx>();

/** Set the operator's Windy Webcams API key (validated in config). */
export function setWindyKey(k: string | undefined): void {
  operator = k ? newCtx(k) : undefined;
}
/** Whether the server itself has a key, so webcams work for everyone. */
export const windyEnabled = () => Boolean(operator);

/** The context for a visitor's own key: found by a hash, so the key itself is not a map key. */
function visitorCtx(key: string, now = Date.now()): Ctx {
  const id = createHash('sha256').update(key).digest('hex');
  for (const [k, c] of visitors) if (now - c.usedAt > USER_IDLE) visitors.delete(k);
  let ctx = visitors.get(id);
  if (!ctx) {
    if (visitors.size >= MAX_USER_KEYS) {
      const oldest = [...visitors.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
      if (oldest) visitors.delete(oldest[0]);
    }
    ctx = newCtx(key);
    visitors.set(id, ctx);
  }
  ctx.usedAt = now;
  return ctx;
}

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

/**
 * A picture address on Windy's image hosts, in the shape Windy uses, with
 * nothing added. Windy now serves pictures from imgproxy.windy.com
 * (/_/<size>/plain/<current|daylight>/<id>/original.jpg?v=<n>); the older
 * images-webcams.windy.com shape, with its expiring token, is still accepted.
 * When the webcam id is known, the address must be for that webcam.
 */
export function validWindyImage(v: string, id?: number): string | undefined {
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return undefined;
  }
  const bare = `${url.origin}${url.pathname}`;
  const proxied = checkUrl(bare, 'imgproxy.windy.com', /^\/_\/(icon|thumbnail|preview)\/plain\/(current|daylight)\/[0-9]{6,12}\/original\.jpg$/);
  if (proxied) {
    if (url.search && !/^\?v=[0-9]{1,6}$/.test(url.search)) return undefined;
    if (id !== undefined && !url.pathname.includes(`/${id}/`)) return undefined;
    return `${proxied}${url.search}`;
  }
  if (url.search && !/^\?[A-Za-z0-9=&._~%-]{1,1000}$/.test(url.search)) return undefined;
  const ok = checkUrl(bare, 'images-webcams.windy.com', /^\/[0-9]{1,4}\/[0-9]{6,12}\/(current|daylight)\/(icon|thumbnail|preview|full)\/[0-9]{6,12}\.jpg$/);
  if (ok && id !== undefined && !url.pathname.endsWith(`/${id}.jpg`)) return undefined;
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
function pickImage(current: Record<string, string> | undefined, id: number): string | undefined {
  for (const size of ['preview', 'thumbnail', 'icon']) {
    const u = current?.[size];
    if (u) {
      const ok = validWindyImage(u, id);
      if (ok) return ok;
    }
  }
  return undefined;
}

export interface WindyRecord extends CameraRecord {
  imageUrl: string;
  expiresAt: number;
}
/** A record and the key context that found it, for renewing its picture. */
interface Held {
  rec: WindyRecord;
  ctx: Ctx;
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
    const imageUrl = pickImage(c.images?.current, c.webcamId);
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

function spend(ctx: Ctx, now = Date.now()): void {
  ctx.spent = ctx.spent.filter((t) => now - t < 3600_000);
  if (ctx.spent.length >= HOURLY_BUDGET) throw new UpstreamError('webcam request budget used up for this hour', 'blocked');
  ctx.spent.push(now);
}

async function ask(ctx: Ctx, url: string): Promise<unknown> {
  spend(ctx);
  return fetchJson(url, { maxBytes: 512 * 1024, timeoutMs: 15_000, headers: { 'x-windy-api-key': ctx.key } });
}

// Webcam records are kept by id so their pictures can be served by id. The
// pictures are public; which webcams a key found (its cells) stay with that key.
const records = new Map<string, Held>();

export function windyRecord(id: string): WindyRecord | undefined {
  return records.get(id)?.rec;
}

/** A fresh picture address for a webcam whose last one has expired. */
export async function renewWindyImage(id: string): Promise<string | undefined> {
  const held = records.get(id);
  if (!held) return undefined;
  const { rec, ctx } = held;
  // imgproxy addresses do not expire; only the older token addresses need renewing.
  if (Date.now() < rec.expiresAt || rec.imageUrl.startsWith('https://imgproxy.windy.com/')) return rec.imageUrl;
  const n = id.slice(3);
  if (!/^[0-9]{6,12}$/.test(n)) return undefined;
  const raw = (await ask(ctx, `${API}/${n}?include=images,location,urls&lang=en`)) as unknown;
  const { items } = parseWindy({ webcams: [raw] });
  const fresh = items.find((x) => x.id === id);
  if (!fresh) return undefined;
  records.set(id, { rec: fresh, ctx });
  return fresh.imageUrl;
}

function cellKey(lat: number, lon: number): string {
  return `${Math.floor(lat / CELL) * CELL},${Math.floor(lon / CELL) * CELL}`;
}

async function loadCell(ctx: Ctx, k: string): Promise<string[]> {
  const { cells, pending } = ctx;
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
    const { items } = parseWindy(await ask(ctx, url));
    for (const r of items) records.set(r.id, { rec: r, ctx });
    const ids = items.map((r) => r.id);
    cells.set(k, { at: Date.now(), ids });
    if (cells.size > MAX_CACHED_CELLS) {
      const oldest = [...cells.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
      for (const [old] of oldest) cells.delete(old);
    }
    if (records.size > 40_000) {
      const keep = new Set([operator, ...visitors.values()].flatMap((c) => (c ? [...c.cells.values()].flatMap((x) => x.ids) : [])));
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

/**
 * Webcams in a box, with the visitor's own key when they send one, otherwise
 * the operator's. Throws when there is neither.
 */
export async function webcamsInBox(west: number, south: number, east: number, north: number, visitorKey?: string): Promise<{ items: Camera[]; partial: boolean }> {
  const ctx = visitorKey && WINDY_KEY.test(visitorKey) ? visitorCtx(visitorKey) : operator;
  if (!ctx) throw new UpstreamError('no Windy key', 'blocked');
  const all = windyCells(west, south, east, north);
  const wanted = all.slice(0, MAX_CELLS);
  const results = await Promise.allSettled(wanted.map((k) => loadCell(ctx, k)));
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length === wanted.length && wanted.length > 0) throw (failed[0] as PromiseRejectedResult).reason;
  const out = new Map<string, Camera>();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const id of r.value) {
      const rec = records.get(id)?.rec;
      if (rec && rec.lat >= south && rec.lat <= north && rec.lon >= west && rec.lon <= east) out.set(id, toCamera(rec));
    }
  }
  return { items: [...out.values()], partial: failed.length > 0 || all.length > wanted.length };
}

/** Test hook. */
export function _resetWindy(): void {
  records.clear();
  visitors.clear();
  if (operator) operator = newCtx(operator.key);
}
