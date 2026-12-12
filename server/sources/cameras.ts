import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';
import type { Camera } from '../../shared/types.js';
import { cleanText, finite, safeId } from '../sanitize.js';
import { checkUrl, located, type CameraRecord, type Provider } from './camera-kit.js';
import { MORE_PROVIDERS, MORE_ID, VISITOR_KEY_SOURCES, CAMERA_KEY } from './cameras-more.js';
import { createHash } from 'node:crypto';
import { renewWindyImage, windyRecord } from './windy.js';

export type { CameraRecord } from './camera-kit.js';
import { fetchBytes, fetchJson, fetchText, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';

// Public road cameras published as open data by transport agencies:
// London (TfL), Singapore (LTA via data.gov.sg), Hong Kong (Transport
// Department), California (Caltrans, stills and live video), Finland
// (Fintraffic road weather cameras) and British Columbia (DriveBC), plus the
// networks in cameras-more.ts (Spain, New York City, Washington, Iowa,
// Iceland, Toronto, New Zealand, Delaware, Lithuania).
//
// The browser never talks to any of them. It asks this server for a camera
// by id, and the server looks the image address up in its own catalogue.
// Each provider's image addresses are checked against an exact host and
// path pattern when the catalogue is loaded, so a visitor cannot make this
// server fetch an arbitrary URL. That is the hole that usually turns a
// camera proxy into an open proxy.

// --- London --------------------------------------------------------------

const TflPlace = z.object({
  id: z.string(),
  commonName: z.string(),
  lat: z.number(),
  lon: z.number(),
  additionalProperties: z.array(z.object({ key: z.string(), value: z.string() })).max(50),
});

export function validTflImage(v: string) {
  return checkUrl(v, 's3-eu-west-1.amazonaws.com', /^\/jamcams\.tfl\.gov\.uk\/[0-9]{5}\.[0-9]{5}\.jpg$/);
}

export function parseTfl(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const p of raw.slice(0, 5_000)) {
    const parsed = TflPlace.safeParse(p);
    if (!parsed.success) {
      rejected += 1;
      continue;
    }
    const c = parsed.data;
    const props = Object.fromEntries(c.additionalProperties.map((a) => [a.key, a.value]));
    if (props.available === 'false') continue;
    const imageUrl = validTflImage(props.imageUrl ?? '');
    const id = safeId(c.id.replace(/^JamCams_/, ''));
    const name = cleanText(c.commonName, 100);
    if (!imageUrl || !id || !/^[0-9]{5}\.[0-9]{5}$/.test(id) || !name || !located(c.lat, c.lon)) {
      rejected += 1;
      continue;
    }
    items.push({ id: `tfl-${id}`, name, lat: c.lat, lon: c.lon, view: cleanText(props.view, 30), region: 'London', publisher: 'Transport for London', imageUrl });
  }
  return { items, rejected };
}

let tflKey: string | undefined;
/** Set the operator's TfL app key (validated in config). */
export function setTflKey(key: string | undefined): void {
  tflKey = key;
}

const tfl: Provider = {
  key: 'tfl',
  publisher: 'Transport for London',
  ttl: 6 * 3600_000,
  load: async () => {
    const url = new URL('https://api.tfl.gov.uk/Place/Type/JamCam');
    if (tflKey) url.searchParams.set('app_key', tflKey);
    return parseTfl(await fetchJson(url.toString(), { maxBytes: 8 * 1024 * 1024, timeoutMs: 25_000 }));
  },
};

// --- Singapore -----------------------------------------------------------
// Image addresses rotate every minute, so this catalogue is short-lived.

const SgShape = z.object({
  items: z
    .array(
      z.object({
        cameras: z
          .array(
            z.object({
              timestamp: z.string(),
              image: z.string(),
              camera_id: z.string(),
              location: z.object({ latitude: z.number(), longitude: z.number() }),
            }),
          )
          .max(500),
      }),
    )
    .min(1),
});

export function validSgImage(v: string) {
  return checkUrl(v, 'images.data.gov.sg', /^\/api\/traffic-images\/[0-9]{4}\/[0-9]{2}\/[0-9a-f-]{36}\.jpg$/);
}

export function parseSingapore(raw: unknown, now = Date.now()) {
  const p = SgShape.safeParse(raw);
  if (!p.success) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const c of p.data.items[0].cameras) {
    const imageUrl = validSgImage(c.image);
    const id = safeId(c.camera_id, 8);
    const taken = Date.parse(c.timestamp);
    // A still more than twenty minutes old is not a live camera.
    if (!imageUrl || !id || !/^[0-9]{3,5}$/.test(id) || !located(c.location.latitude, c.location.longitude) || !(now - taken < 20 * 60_000)) {
      rejected += 1;
      continue;
    }
    items.push({ id: `sg-${id}`, name: `Expressway camera ${id}`, lat: c.location.latitude, lon: c.location.longitude, region: 'Singapore', publisher: 'Land Transport Authority, Singapore', imageUrl });
  }
  return { items, rejected };
}

const singapore: Provider = {
  key: 'sg',
  publisher: 'Land Transport Authority, Singapore',
  ttl: 90_000,
  load: async () => parseSingapore(await fetchJson('https://api.data.gov.sg/v1/transport/traffic-images', { maxBytes: 1024 * 1024 })),
};

// --- Hong Kong -----------------------------------------------------------

const xml = new XMLParser({
  ignoreAttributes: true,
  processEntities: true,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (n) => n === 'image',
});

export function validHkImage(v: string) {
  return checkUrl(v, 'tdcctv.data.one.gov.hk', /^\/[A-Z0-9]{4,8}\.JPG$/);
}

export function parseHongKong(text: string) {
  if (text.length > 4 * 1024 * 1024 || /<!ENTITY/i.test(text)) throw new UpstreamError('refused suspicious catalogue', 'parse');
  let doc: unknown;
  try {
    doc = xml.parse(text);
  } catch {
    throw new UpstreamError('invalid XML', 'parse');
  }
  const list = (doc as { 'image-list'?: { image?: unknown[] } })['image-list']?.image;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const raw of list.slice(0, 3_000)) {
    const r = raw as Record<string, unknown>;
    const key = typeof r.key === 'string' ? r.key : '';
    const lat = finite(r.latitude);
    const lon = finite(r.longitude);
    const imageUrl = validHkImage(String(r.url ?? ''));
    const name = cleanText(String(r.description ?? '').replace(/\s*\[[A-Z0-9]+\]$/, ''), 100);
    if (!/^[A-Z0-9]{4,8}$/.test(key) || !imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    items.push({ id: `hk-${key}`, name, lat: lat as number, lon: lon as number, region: cleanText(String(r.region ?? ''), 40) ?? 'Hong Kong', publisher: 'Transport Department, Hong Kong', imageUrl });
  }
  return { items, rejected };
}

const hongKong: Provider = {
  key: 'hk',
  publisher: 'Transport Department, Hong Kong',
  ttl: 12 * 3600_000,
  load: async () =>
    parseHongKong(
      await fetchText('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', {
        maxBytes: 4 * 1024 * 1024,
        accept: ['text/xml', 'application/xml'],
      }),
    ),
};

// --- California ----------------------------------------------------------

const CaShape = z.object({
  data: z
    .array(
      z.object({
        cctv: z.object({
          index: z.string(),
          inService: z.string(),
          location: z.object({
            district: z.string(),
            locationName: z.string(),
            latitude: z.string(),
            longitude: z.string(),
            direction: z.string().optional(),
            nearbyPlace: z.string().optional(),
          }),
          imageData: z.object({ streamingVideoURL: z.string().optional(), static: z.object({ currentImageURL: z.string() }) }),
        }),
      }),
    )
    .max(3_000),
});

export function validCaImage(v: string) {
  return checkUrl(v, 'cwwp2.dot.ca.gov', /^\/data\/d([1-9]|1[0-2])\/cctv\/image\/[a-z0-9-]{1,80}\/[a-z0-9-]{1,80}\.jpg$/);
}

/** Caltrans live video: a Wowza HLS playlist on one host, in a fixed shape. */
export function validCaStream(v: string) {
  return checkUrl(v, 'wzmedia.dot.ca.gov', /^\/D([1-9]|1[0-2])\/[A-Za-z0-9_-]{1,60}\.stream\/playlist\.m3u8$/);
}

export function parseCaltrans(raw: unknown) {
  const p = CaShape.safeParse(raw);
  if (!p.success) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const { cctv } of p.data.data) {
    if (cctv.inService !== 'true') continue;
    const lat = finite(cctv.location.latitude);
    const lon = finite(cctv.location.longitude);
    const imageUrl = validCaImage(cctv.imageData.static.currentImageURL);
    const d = safeId(cctv.location.district, 2);
    const idx = safeId(cctv.index, 6);
    const name = cleanText(cctv.location.locationName, 100);
    // A stream address that fails the check just means stills only.
    const stream = cctv.imageData.streamingVideoURL ? validCaStream(cctv.imageData.streamingVideoURL) : undefined;
    if (!imageUrl || !d || !idx || !/^[0-9]+$/.test(d + idx) || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    items.push({
      id: `ca-${d}-${idx}`,
      name,
      lat: lat as number,
      lon: lon as number,
      view: cleanText(cctv.location.direction, 20),
      region: cleanText(cctv.location.nearbyPlace, 40) ? `${cleanText(cctv.location.nearbyPlace, 40)}, California` : 'California',
      publisher: 'Caltrans',
      imageUrl,
      ...(stream ? { streamUrl: stream, live: true } : {}),
    });
  }
  return { items, rejected };
}

const CA_DISTRICTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const caltrans: Provider = {
  key: 'ca',
  publisher: 'Caltrans',
  ttl: 12 * 3600_000,
  load: async () => {
    const items: CameraRecord[] = [];
    let rejected = 0;
    let ok = 0;
    for (const d of CA_DISTRICTS) {
      const pad = String(d).padStart(2, '0');
      try {
        const r = parseCaltrans(
          await fetchJson(`https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${pad}.json`, { maxBytes: 8 * 1024 * 1024, timeoutMs: 25_000 }),
        );
        items.push(...r.items);
        rejected += r.rejected;
        ok += 1;
      } catch {
        /* one district down should not take the rest with it */
      }
    }
    if (!ok) throw new UpstreamError('no Caltrans district answered', 'network');
    return { items, rejected };
  },
};


// --- Finland -------------------------------------------------------------
// Fintraffic's road weather cameras, CC BY 4.0. Each station has a few
// fixed views; Marsad shows the first one that looks along the road.

const FiStation = z.object({
  id: z.string(),
  geometry: z.object({ coordinates: z.array(z.number()).min(2).max(3) }),
  properties: z.object({
    name: z.string(),
    collectionStatus: z.string(),
    state: z.string().nullable().optional(),
    presets: z.array(z.object({ id: z.string(), inCollection: z.boolean() })).max(12),
  }),
});
const FiShape = z.object({ features: z.array(z.unknown()).max(3_000) });

export function validFiImage(v: string) {
  return checkUrl(v, 'weathercam.digitraffic.fi', /^\/C[0-9]{7}\.jpg$/);
}

const ROAD_CLASS: Record<string, string> = { vt: 'Highway', kt: 'Road', st: 'Road', yt: 'Road', mt: 'Road' };

/** "vt4_Helsinki_Tattarisuo" becomes "Highway 4, Helsinki Tattarisuo". */
export function finnishCameraName(raw: string): string | undefined {
  const text = raw.trim();
  if (/^test/i.test(text)) return undefined;
  const m = /^(vt|kt|st|yt|mt)[ _]?([0-9]{1,5})[ _]+(.+)$/i.exec(text);
  const name = m ? `${ROAD_CLASS[m[1].toLowerCase()]} ${m[2]}, ${m[3].replace(/_/g, ' ')}` : text.replace(/_/g, ' ');
  return cleanText(name, 100);
}

export function parseFinland(raw: unknown) {
  const shape = FiShape.safeParse(raw);
  if (!shape.success) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const f of shape.data.features) {
    const p = FiStation.safeParse(f);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const st = p.data;
    if (st.properties.collectionStatus !== 'GATHERING') continue;
    if (st.properties.state && /FAULT|REPAIR_REQUEST/.test(st.properties.state) && !/CANCELLED/.test(st.properties.state)) continue;
    const presets = st.properties.presets.filter((x) => x.inCollection && /^C[0-9]{7}$/.test(x.id));
    // Views ending in 9 look down at the road surface; prefer one along the road.
    const preset = presets.find((x) => !x.id.endsWith('9')) ?? presets[0];
    const [lon, lat] = st.geometry.coordinates;
    const name = finnishCameraName(st.properties.name);
    const imageUrl = preset ? validFiImage(`https://weathercam.digitraffic.fi/${preset.id}.jpg`) : undefined;
    if (!preset || !imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    items.push({
      id: `fi-${preset.id}`,
      name,
      lat,
      lon,
      region: 'Finland',
      publisher: 'Fintraffic',
      imageUrl,
      every: 600,
      maxAge: 2 * 3600_000,
    });
  }
  return { items, rejected };
}

const finland: Provider = {
  key: 'fi',
  publisher: 'Fintraffic',
  ttl: 6 * 3600_000,
  load: async () =>
    parseFinland(
      await fetchJson('https://tie.digitraffic.fi/api/weathercam/v1/stations', {
        maxBytes: 4 * 1024 * 1024,
        timeoutMs: 25_000,
        headers: { 'Digitraffic-User': 'marsad/1.0' },
      }),
    ),
};


// --- British Columbia ------------------------------------------------------
// DriveBC highway cameras, Open Government Licence - British Columbia.

const BcCam = z.object({
  id: z.number().int().positive().max(999_999),
  name: z.string(),
  caption: z.string().optional(),
  orientation: z.string().nullable().optional(),
  region_name: z.string().nullable().optional(),
  location: z.object({ coordinates: z.array(z.number()).min(2).max(3) }),
  is_on: z.boolean(),
  should_appear: z.boolean().optional(),
  marked_stale: z.boolean().optional(),
  marked_delayed: z.boolean().optional(),
  update_period_mean: z.number().nullable().optional(),
  last_update_modified: z.string().nullable().optional(),
});

export function validBcImage(v: string) {
  return checkUrl(v, 'www.drivebc.ca', /^\/images\/[0-9]{1,6}\.jpg$/);
}

export function parseBc(raw: unknown, now = Date.now()) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of raw.slice(0, 3_000)) {
    const p = BcCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    if (!c.is_on || c.should_appear === false || c.marked_stale || c.marked_delayed) continue;
    const updated = Date.parse(c.last_update_modified ?? '');
    // A camera that has not sent a picture for six hours is not showing what is there now.
    if (Number.isFinite(updated) && now - updated > 6 * 3600_000) continue;
    const [lon, lat] = c.location.coordinates;
    const name = cleanText(c.name, 100);
    const imageUrl = validBcImage(`https://www.drivebc.ca/images/${c.id}.jpg`);
    if (!name || !imageUrl || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    const every = Math.round(Math.min(3600, Math.max(60, c.update_period_mean ?? 600)));
    items.push({
      id: `bc-${c.id}`,
      name,
      lat,
      lon,
      view: cleanText(c.orientation ?? undefined, 4),
      region: c.region_name ? `${cleanText(c.region_name, 40)}, British Columbia` : 'British Columbia',
      publisher: 'DriveBC',
      imageUrl,
      every,
      maxAge: Math.max(3 * 3600_000, every * 4000),
    });
  }
  return { items, rejected };
}

const britishColumbia: Provider = {
  key: 'bc',
  publisher: 'DriveBC',
  ttl: 3 * 3600_000,
  load: async () => parseBc(await fetchJson('https://www.drivebc.ca/api/webcams/', { maxBytes: 6 * 1024 * 1024, timeoutMs: 30_000 })),
};

// --- the combined source ---------------------------------------------------

const PROVIDERS: Provider[] = [tfl, singapore, hongKong, caltrans, finland, britishColumbia, ...MORE_PROVIDERS];
const catalogues = new Map<string, { at: number; items: CameraRecord[]; rejected: number }>();
const records = new Map<string, CameraRecord>();

export const cameras: SourceDef<Camera> = {
  id: 'cams',
  name: 'Road cameras',
  publisher: 'TfL, LTA Singapore, HK Transport Department, Caltrans, Fintraffic, DriveBC, DGT, NYC DOT, WSDOT, Iowa DOT, Vegagerðin, City of Toronto, NZTA, DelDOT, Via Lietuva, City of Austin, City of Calgary, Seattle DOT, ODOT TripCheck, MDOT SHA CHART, Ontario 511, 511 Alberta, Alaska 511, Idaho 511, QLDTraffic (TMR)',
  every: 90_000,
  staleAfter: 30 * 60_000,
  load: async (): Promise<Loaded<Camera>> => {
    const now = Date.now();
    let anyOk = false;
    for (const p of PROVIDERS) {
      if (p.enabled && !p.enabled()) {
        catalogues.delete(p.key);
        continue;
      }
      const have = catalogues.get(p.key);
      if (have && now - have.at < p.ttl) {
        anyOk = true;
        continue;
      }
      try {
        const r = await p.load();
        catalogues.set(p.key, { at: now, ...r });
        anyOk = true;
      } catch {
        // Keep the last good catalogue for this provider, unless it has
        // expired badly: then drop it rather than show dead cameras.
        if (have && now - have.at > p.ttl * 4) catalogues.delete(p.key);
        else if (have) anyOk = true;
      }
    }
    if (!anyOk) throw new UpstreamError('no camera catalogue available', 'network');
    records.clear();
    let rejected = 0;
    for (const c of catalogues.values()) {
      rejected += c.rejected;
      for (const r of c.items) records.set(r.id, r);
    }
    return {
      items: [...records.values()].map(({ imageUrl: _i, streamUrl: _s, maxAge: _m, reencode: _r, ...camera }) => camera),
      rejected,
    };
  },
};

// --- cameras a visitor unlocks with their own keys ---------------------------------
// The visitor's key goes with their request, is used once for that publisher
// and never stored or logged. Catalogues are cached per key (by its hash) for
// six hours, so a key's cameras are only ever returned to whoever holds it.
// Records are remembered by id so pictures, which are public, can be served.

const VISITOR_TTL = 6 * 3600_000;
const visitorCatalogues = new Map<string, { at: number; items: CameraRecord[] }>();
const visitorPending = new Map<string, Promise<CameraRecord[]>>();
const visitorRecords = new Map<string, { rec: CameraRecord; at: number }>();

export const visitorSourceIds = Object.keys(VISITOR_KEY_SOURCES);

export async function camerasWithKeys(keys: Record<string, string>): Promise<{ items: Camera[]; errors: Record<string, string> }> {
  const now = Date.now();
  for (const [k, v] of visitorCatalogues) if (now - v.at > VISITOR_TTL) visitorCatalogues.delete(k);
  for (const [k, v] of visitorRecords) if (now - v.at > 2 * VISITOR_TTL) visitorRecords.delete(k);
  const items: Camera[] = [];
  const errors: Record<string, string> = {};
  await Promise.all(
    Object.entries(keys).map(async ([source, key]) => {
      const src = VISITOR_KEY_SOURCES[source];
      if (!src || !CAMERA_KEY.test(key)) {
        errors[source] = 'That key does not look right';
        return;
      }
      const cacheKey = `${source}:${createHash('sha256').update(key).digest('hex')}`;
      try {
        let list = visitorCatalogues.get(cacheKey)?.items;
        if (!list) {
          let job = visitorPending.get(cacheKey);
          if (!job) {
            job = src.load(key).then((r) => r.items);
            visitorPending.set(cacheKey, job);
          }
          try {
            list = await job;
          } finally {
            visitorPending.delete(cacheKey);
          }
          if (visitorCatalogues.size > 500) visitorCatalogues.delete(visitorCatalogues.keys().next().value as string);
          visitorCatalogues.set(cacheKey, { at: Date.now(), items: list });
        }
        for (const rec of list) {
          visitorRecords.set(rec.id, { rec, at: Date.now() });
          const { imageUrl: _i, streamUrl: _s, maxAge: _m, reencode: _r, ...camera } = rec;
          items.push(camera);
        }
      } catch (err) {
        errors[source] = err instanceof UpstreamError && err.kind === 'http' ? `${src.publisher} refused the key or is not answering` : `${src.publisher} is not answering right now`;
      }
    }),
  );
  return { items, errors };
}

// --- image proxy -----------------------------------------------------------

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const starts = (b: Uint8Array, sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);

/** What a camera still is, from its first bytes. Only JPEG and PNG are passed on. */
export function stillType(b: Uint8Array): 'image/jpeg' | 'image/png' | undefined {
  return starts(b, JPEG) ? 'image/jpeg' : starts(b, PNG) ? 'image/png' : undefined;
}
const MAX_IMAGE = 2 * 1024 * 1024;
const TTL = 20_000;
const cache = new Map<string, { bytes: Uint8Array; at: number }>();
const pending = new Map<string, Promise<Uint8Array>>();

export function isCameraId(id: string): boolean {
  return /^(tfl-[0-9]{5}\.[0-9]{5}|sg-[0-9]{3,5}|hk-[A-Z0-9]{4,8}|ca-[0-9]{1,2}-[0-9]{1,6}|fi-C[0-9]{7}|bc-[0-9]{1,6})$/.test(id) || MORE_ID.test(id) || /^wy-[0-9]{6,12}$/.test(id);
}

export function hasCamera(id: string): boolean {
  return records.has(id) || visitorRecords.has(id) || Boolean(windyRecord(id));
}

export function cameraRecord(id: string): CameraRecord | undefined {
  const v = visitorRecords.get(id);
  if (v && !records.has(id)) return v.rec;
  return records.get(id) ?? windyRecord(id);
}

/** Test hook: lets tests seed the catalogue without network access. */
export function _seedCameras(list: CameraRecord[]): void {
  records.clear();
  for (const r of list) records.set(r.id, r);
}

export async function cameraImage(id: string): Promise<Uint8Array> {
  const record = cameraRecord(id);
  if (!record) throw new UpstreamError('unknown camera', 'blocked');
  if (!record.imageUrl) throw new UpstreamError('this camera sends live video only', 'blocked');

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL) return hit.bytes;
  const existing = pending.get(id);
  if (existing) return existing;

  const job = (async () => {
    // Windy picture addresses expire after ten minutes: get a fresh one first.
    const imageUrl = id.startsWith('wy-') ? await renewWindyImage(id) : record.imageUrl;
    if (!imageUrl) throw new UpstreamError('camera has no picture right now', 'http');
    const { bytes, lastModified } = await fetchBytes(imageUrl, {
      maxBytes: MAX_IMAGE,
      timeoutMs: 8_000,
      accept: ['image/jpeg', 'image/jpg', 'image/png', 'binary/octet-stream', 'application/octet-stream'],
      headers: record.id.startsWith('fi-') ? { 'Digitraffic-User': 'marsad/1.0' } : undefined,
    });
    // Trust the bytes, not the headers. (Toronto sends PNG under a .jpg name.)
    if (!stillType(bytes)) throw new UpstreamError('not a JPEG or PNG', 'type');
    // A camera that stopped hours ago is not showing what is there now.
    if (record.maxAge && lastModified && Date.now() - lastModified > record.maxAge) throw new UpstreamError('camera has not updated', 'http');
    cache.set(id, { bytes, at: Date.now() });
    if (cache.size > 400) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 150);
      for (const [k] of oldest) cache.delete(k);
    }
    return bytes;
  })();
  pending.set(id, job);
  try {
    return await job;
  } finally {
    pending.delete(id);
  }
}
