import { z } from 'zod';
import type { GeoEvent, Severity } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon, safeId, safeLink } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { dedupe, nullIsland, plausibleTime } from '../validate.js';

// NASA's Earth Observatory Natural Event Tracker: open wildfires, storms,
// volcanoes, floods and the like, curated from agencies around the world.
const FEED = 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30&limit=500';

const KIND: Record<string, string> = {
  wildfires: 'wildfire',
  severeStorms: 'storm',
  volcanoes: 'volcano',
  floods: 'flood',
  drought: 'drought',
  dustHaze: 'dust',
  landslides: 'landslide',
  seaLakeIce: 'ice',
  snow: 'snow',
  tempExtremes: 'heat',
  earthquakes: 'earthquake',
  manmade: 'other',
  waterColor: 'other',
};

const Geometry = z.object({
  date: z.string(),
  type: z.string(),
  coordinates: z.unknown(),
  magnitudeValue: z.number().nullable().optional(),
  magnitudeUnit: z.string().nullable().optional(),
});

const Event = z.object({
  id: z.string(),
  title: z.string(),
  categories: z.array(z.object({ id: z.string() })).min(1),
  sources: z.array(z.object({ url: z.string().optional() })).optional(),
  geometry: z.array(Geometry).min(1).max(5_000),
});

const Feed = z.object({ events: z.array(z.unknown()).max(5_000) });

function pointOf(g: z.infer<typeof Geometry>): [number, number] | undefined {
  const c = g.coordinates;
  if (g.type === 'Point' && Array.isArray(c) && isLon(c[0]) && isLat(c[1])) {
    return [c[0], c[1]];
  }
  // Polygons: use the first ring's centroid, good enough to place a marker.
  if (g.type === 'Polygon' && Array.isArray(c) && Array.isArray(c[0])) {
    const ring = (c[0] as unknown[]).filter(
      (p): p is [number, number] => Array.isArray(p) && isLon(p[0]) && isLat(p[1]),
    );
    if (!ring.length) return undefined;
    const lon = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const lat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    return [lon, lat];
  }
  return undefined;
}

function stormSeverity(kts: number | undefined): Severity {
  if (kts === undefined) return 1;
  if (kts >= 96) return 3; // major hurricane / typhoon
  if (kts >= 64) return 2;
  if (kts >= 34) return 1;
  return 0;
}

export function parseEvents(raw: unknown, now = Date.now()): Loaded<GeoEvent> {
  const feed = Feed.safeParse(raw);
  if (!feed.success) throw new UpstreamError('unexpected feed shape', 'parse');
  const out: GeoEvent[] = [];
  let rejected = 0;
  for (const e of feed.data.events) {
    const parsed = Event.safeParse(e);
    if (!parsed.success) {
      rejected += 1;
      continue;
    }
    const ev = parsed.data;
    const id = safeId(ev.id);
    const title = cleanText(ev.title, 140);
    if (!id || !title) {
      rejected += 1;
      continue;
    }

    const points = ev.geometry
      .map((g) => ({ g, p: pointOf(g), t: Date.parse(g.date) }))
      .filter((x): x is { g: typeof x.g; p: [number, number]; t: number } =>
        Boolean(x.p) && Number.isFinite(x.t),
      )
      .sort((a, b) => a.t - b.t);
    const last = points.at(-1);
    if (!last || nullIsland(last.p[1], last.p[0]) || !plausibleTime(last.t, now, 365 * 24 * 3600_000)) {
      rejected += 1;
      continue;
    }

    const kind = KIND[ev.categories[0].id] ?? 'other';
    const magnitude = finite(last.g.magnitudeValue, 0, 1e7);
    const unit = cleanText(last.g.magnitudeUnit, 12);
    const severity: Severity =
      kind === 'storm'
        ? stormSeverity(unit === 'kts' ? magnitude : undefined)
        : kind === 'volcano'
          ? 2
          : kind === 'ice'
            ? 0
            : 1;

    const link =
      ev.sources?.map((s) => safeLink(s.url)).find(Boolean) ??
      safeLink(`https://eonet.gsfc.nasa.gov/api/v3/events/${id}`);

    out.push({
      id: `eonet:${id}`,
      layer: 'events',
      kind,
      title,
      lat: last.p[1],
      lon: last.p[0],
      time: last.t,
      severity,
      magnitude,
      unit,
      link,
      source: 'eonet',
      verification: 'curated',
      verificationNote: 'Compiled by NASA from the agency named as its source',
      track: points.length > 1 ? points.slice(-200).map((x) => x.p) : undefined,
    });
  }
  return { items: dedupe(out).sort((a, b) => b.time - a.time), rejected };
}

export const naturalEvents: SourceDef<GeoEvent> = {
  id: 'eonet',
  name: 'Fires, storms and volcanoes',
  publisher: 'NASA EONET',
  every: 10 * 60_000,
  staleAfter: 45 * 60_000,
  load: async () =>
    parseEvents(
      await fetchJson(FEED, {
        maxBytes: 8 * 1024 * 1024,
        timeoutMs: 20_000,
        // EONET serves its JSON with an RSS content type. JSON.parse and the
        // schema below are the real check.
        accept: ['application/json', 'application/rss+xml'],
      }),
    ),
};
