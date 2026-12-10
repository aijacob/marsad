import { compactTime, GEO_SATS, type GeoImage } from '../shared/geo.js';
import { fetchBytes, UpstreamError } from './upstream.js';

// Meteosat pictures for the "Live satellite" layer, relayed and cached.
//
// EUMETSAT draws each map tile on request, which takes seconds, and the
// pictures change once an hour. So this server asks for each tile once per
// picture, keeps it, and hands the same bytes to every visitor. When a new
// picture is published it fetches the tiles for the whole-globe zoom levels
// straight away, so the first visitor does not wait either. Only the newest
// picture of each satellite can be asked for, only inside its band, and only
// down to a sensible zoom.

const EARTH = 20037508.342789244;
const SIZE = 256;
export const MAX_GEO_ZOOM = 6;
const PREWARM_ZOOM = 3;
const MAX_TILES = 320;
const MAX_IN_FLIGHT = 4;
const MAX_WAITING = 150;
const PNG = [0x89, 0x50, 0x4e, 0x47];

const cache = new Map<string, Uint8Array>();
const pending = new Map<string, Promise<Uint8Array>>();
let current: GeoImage[] = [];
let active = 0;
const queue: { key: string; go: () => void }[] = [];

export class GeoBusy extends Error {}

/** A visitor's tile goes to the front of the queue; warming up goes to the back. */
function slot(key: string, urgent: boolean): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const go = () => {
      active += 1;
      resolve(() => {
        active -= 1;
        queue.shift()?.go();
      });
    };
    if (active < MAX_IN_FLIGHT) go();
    else if (queue.length >= MAX_WAITING) reject(new GeoBusy('busy'));
    else if (urgent) queue.unshift({ key, go });
    else queue.push({ key, go });
  });
}

function relayed(img: GeoImage): boolean {
  return GEO_SATS.find((s) => s.id === img.id)?.network === 'eumetsat';
}

export function tileInBand(img: GeoImage, z: number, x: number, y: number): boolean {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (z < 0 || z > MAX_GEO_ZOOM) return false;
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return false;
  const w = (x / n) * 360 - 180;
  const e = ((x + 1) / n) * 360 - 180;
  return e > img.west && w < img.east;
}

function wmsUrl(layer: string, time: number, z: number, x: number, y: number): string {
  const span = (2 * EARTH) / 2 ** z;
  const minx = -EARTH + x * span;
  const maxy = EARTH - y * span;
  const bbox = [minx, maxy - span, minx + span, maxy].map((v) => v.toFixed(2)).join(',');
  const q = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetMap',
    layers: layer,
    styles: '',
    format: 'image/png',
    transparent: 'true',
    crs: 'EPSG:3857',
    width: String(SIZE),
    height: String(SIZE),
    bbox,
    time: new Date(time).toISOString().slice(0, 19) + 'Z',
  });
  return `https://view.eumetsat.int/geoserver/wms?${q.toString()}`;
}

/** The picture a visitor may ask for: the current one for that satellite, nothing else. */
export function currentImage(sat: string, time: string): GeoImage | undefined {
  return current.find((i) => i.id === sat && compactTime(i.time) === time && relayed(i));
}

export async function geoTile(img: GeoImage, z: number, x: number, y: number, urgent = true): Promise<Uint8Array> {
  if (!tileInBand(img, z, x, y)) throw new UpstreamError('outside the picture', 'blocked');
  const key = `${img.id}/${img.time}/${z}/${x}/${y}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit;
  }
  const running = pending.get(key);
  if (running) {
    // Someone is waiting for a tile that was only being warmed up: move it to the front.
    const i = urgent ? queue.findIndex((q) => q.key === key) : -1;
    if (i > 0) queue.unshift(...queue.splice(i, 1));
    return running;
  }
  const sat = GEO_SATS.find((s) => s.id === img.id)!;
  const job = (async () => {
    const release = await slot(key, urgent);
    try {
      const { bytes } = await fetchBytes(wmsUrl(sat.layer, img.time, z, x, y), { maxBytes: 2 * 1024 * 1024, timeoutMs: 30_000, accept: ['image/png'] });
      if (bytes.length < 8 || PNG.some((b, i) => bytes[i] !== b)) throw new UpstreamError('not a PNG', 'type');
      cache.set(key, bytes);
      while (cache.size > MAX_TILES) cache.delete(cache.keys().next().value!);
      return bytes;
    } finally {
      release();
    }
  })();
  pending.set(key, job);
  try {
    return await job;
  } finally {
    pending.delete(key);
  }
}

/** Called with each new mosaic plan: forget old pictures, fetch the new ones' globe tiles. */
export function setGeoImages(images: GeoImage[]): void {
  const before = new Set(current.filter(relayed).map((i) => `${i.id}/${i.time}`));
  current = images;
  const keep = new Set(images.filter(relayed).map((i) => `${i.id}/${i.time}`));
  for (const k of [...cache.keys()]) if (!keep.has(k.split('/').slice(0, 2).join('/'))) cache.delete(k);
  for (const img of images.filter(relayed)) {
    if (before.has(`${img.id}/${img.time}`)) continue;
    for (let z = 0; z <= PREWARM_ZOOM; z += 1) {
      const n = 2 ** z;
      for (let x = 0; x < n; x += 1) {
        for (let y = 0; y < n; y += 1) {
          // Skip the polar rows at higher zooms: the satellites barely see them.
          if (z >= 3 && (y === 0 || y === n - 1)) continue;
          if (tileInBand(img, z, x, y)) geoTile(img, z, x, y, false).catch(() => {});
        }
      }
    }
  }
}

/** Test hook. */
export function _resetGeoTiles(): void {
  cache.clear();
  pending.clear();
  current = [];
}
