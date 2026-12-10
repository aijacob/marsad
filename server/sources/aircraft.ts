import { z } from 'zod';
import type { Aircraft } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon, safeId } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';

// Aircraft positions come from adsb.lol, a community ADS-B network that
// publishes under the Open Database License. It is queried by point and
// radius, so requests are snapped to a coarse grid and cached per cell.
// A thousand visitors looking at Dubai cost adsb.lol one request every
// fifteen seconds, not a thousand.

// A 4 degree cell is at most about 315 km from centre to corner, inside the
// 250 nautical mile (463 km) query radius, so every cell is fully covered.
export const CELL_DEG = 4;
const RADIUS_NM = 250;
export const MAX_CELLS_PER_REQUEST = 4;
const TTL = 15_000;
const MAX_CELLS = 400;

const Plane = z.object({
  hex: z.string(),
  flight: z.string().optional(),
  lat: z.number().optional(),
  lon: z.number().optional(),
  alt_baro: z.union([z.number(), z.string()]).optional(),
  gs: z.number().optional(),
  track: z.number().optional(),
  t: z.string().optional(),
  seen_pos: z.number().optional(),
});

const Response = z.object({ ac: z.array(z.unknown()).max(10_000).optional() });

export function parseAircraft(raw: unknown): Aircraft[] {
  const r = Response.safeParse(raw);
  if (!r.success) throw new UpstreamError('unexpected aircraft shape', 'parse');
  const out: Aircraft[] = [];
  for (const a of r.data.ac ?? []) {
    const p = Plane.safeParse(a);
    if (!p.success) continue;
    const { hex, flight, lat, lon, alt_baro, gs, track, t, seen_pos } = p.data;
    const id = safeId(hex.replace(/^~/, ''), 12);
    if (!id || !isLat(lat) || !isLon(lon)) continue;
    // Positions older than a minute are not "live" in any useful sense.
    if (seen_pos !== undefined && seen_pos > 60) continue;
    const onGround = alt_baro === 'ground';
    out.push({
      id,
      callsign: cleanText(flight, 10),
      lat,
      lon,
      altFt: onGround ? 0 : finite(alt_baro, -2000, 80_000),
      speedKt: finite(gs, 0, 2_000),
      track: finite(track, 0, 360),
      type: cleanText(t, 8),
      onGround,
    });
  }
  return out;
}

export function cellFor(lat: number, lon: number): { key: string; lat: number; lon: number } {
  const cy = Math.floor((lat + 90) / CELL_DEG);
  const cx = Math.floor((lon + 180) / CELL_DEG);
  return {
    key: `${cy}:${cx}`,
    lat: Math.min(89, -90 + (cy + 0.5) * CELL_DEG),
    lon: -180 + (cx + 0.5) * CELL_DEG,
  };
}

const cache = new Map<string, { at: number; items: Aircraft[] }>();
const pending = new Map<string, Promise<Aircraft[]>>();

export async function aircraftNear(lat: number, lon: number): Promise<Aircraft[]> {
  const cell = cellFor(lat, lon);
  const hit = cache.get(cell.key);
  if (hit && Date.now() - hit.at < TTL) return hit.items;
  const existing = pending.get(cell.key);
  if (existing) return existing;

  const url = `https://api.adsb.lol/v2/lat/${cell.lat.toFixed(2)}/lon/${cell.lon.toFixed(2)}/dist/${RADIUS_NM}`;
  const job = (async () => {
    const items = parseAircraft(await fetchJson(url, { maxBytes: 6 * 1024 * 1024, timeoutMs: 10_000 }));
    cache.set(cell.key, { at: Date.now(), items });
    if (cache.size > MAX_CELLS) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
      for (const [k] of oldest) cache.delete(k);
    }
    return items;
  })();
  pending.set(cell.key, job);
  try {
    return await job;
  } finally {
    pending.delete(cell.key);
  }
}

/** Cells that cover a bounding box, nearest to its centre first, capped. */
export function cellsForBox(west: number, south: number, east: number, north: number) {
  const cx = (west + east) / 2;
  const cy = (south + north) / 2;
  const seen = new Map<string, ReturnType<typeof cellFor>>();
  const step = CELL_DEG / 2;
  for (let lat = south; lat <= north + step; lat += step) {
    for (let lon = west; lon <= east + step; lon += step) {
      const c = cellFor(Math.min(lat, 89.9), Math.min(lon, 179.9));
      if (!seen.has(c.key)) seen.set(c.key, c);
      if (seen.size > 64) break;
    }
  }
  return [...seen.values()]
    .sort((a, b) => Math.hypot(a.lat - cy, a.lon - cx) - Math.hypot(b.lat - cy, b.lon - cx))
    .slice(0, MAX_CELLS_PER_REQUEST);
}

export async function aircraftInBox(west: number, south: number, east: number, north: number) {
  const cells = cellsForBox(west, south, east, north);
  const results = await Promise.allSettled(cells.map((c) => aircraftNear(c.lat, c.lon)));
  const byId = new Map<string, Aircraft>();
  let failures = 0;
  for (const r of results) {
    if (r.status === 'rejected') {
      failures += 1;
      continue;
    }
    for (const a of r.value) {
      if (a.lat >= south && a.lat <= north && a.lon >= west && a.lon <= east) byId.set(a.id, a);
    }
  }
  if (failures === cells.length && cells.length > 0) {
    const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    throw first.reason;
  }
  return { items: [...byId.values()], partial: failures > 0 };
}
