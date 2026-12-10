import { z } from 'zod';
import type { GeoEvent, Severity } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon, safeId, safeLink } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { dedupe, nullIsland, plausibleTime } from '../validate.js';

const FEED = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson';

const Feature = z.object({
  id: z.string(),
  properties: z.object({
    mag: z.number().nullable(),
    place: z.string().nullable().optional(),
    time: z.number(),
    url: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    tsunami: z.number().nullable().optional(),
    alert: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
  }),
  geometry: z.object({
    type: z.literal('Point'),
    coordinates: z.array(z.number()).min(2).max(3),
  }),
});

const Feed = z.object({ features: z.array(z.unknown()).max(20_000) });

export function quakeSeverity(mag: number): Severity {
  if (mag >= 6) return 3;
  if (mag >= 5) return 2;
  if (mag >= 4) return 1;
  return 0;
}

export function parseQuakes(raw: unknown, now = Date.now()): Loaded<GeoEvent> {
  const feed = Feed.safeParse(raw);
  if (!feed.success) throw new UpstreamError('unexpected feed shape', 'parse');
  const out: GeoEvent[] = [];
  let rejected = 0;
  for (const f of feed.data.features) {
    const parsed = Feature.safeParse(f);
    if (!parsed.success) {
      rejected += 1;
      continue;
    }
    const { id, properties: p, geometry: g } = parsed.data;
    const [lon, lat, depth] = g.coordinates;
    const safe = safeId(id);
    const mag = finite(p.mag, -2, 10);
    if (p.type && p.type !== 'earthquake') continue; // quarry blasts and the like are not errors
    if (
      !safe ||
      mag === undefined ||
      !isLat(lat) ||
      !isLon(lon) ||
      nullIsland(lat, lon) ||
      !plausibleTime(p.time, now, 10 * 24 * 3600_000) ||
      p.status === 'deleted'
    ) {
      rejected += 1;
      continue;
    }
    const reviewed = p.status === 'reviewed';
    let severity = quakeSeverity(mag);
    // USGS PAGER alerts outrank magnitude when they exist.
    if (p.alert === 'red') severity = 3;
    else if (p.alert === 'orange' && severity < 3) severity = 3;
    else if (p.alert === 'yellow' && severity < 2) severity = 2;
    const place = cleanText(p.place, 140);
    out.push({
      id: `usgs:${safe}`,
      layer: 'earthquakes',
      kind: 'earthquake',
      title: `M${mag.toFixed(1)} earthquake`,
      place,
      lat,
      lon,
      time: p.time,
      severity,
      magnitude: Math.round(mag * 10) / 10,
      unit: 'M',
      depthKm: finite(depth, -10, 800),
      link: safeLink(p.url),
      source: 'usgs',
      verification: reviewed ? 'reviewed' : 'preliminary',
      verificationNote: reviewed
        ? 'Reviewed by a USGS seismologist'
        : 'Automatic USGS solution, not yet reviewed. Location and magnitude may change',
    });
  }
  return { items: dedupe(out).sort((a, b) => b.time - a.time), rejected };
}

export const earthquakes: SourceDef<GeoEvent> = {
  id: 'usgs',
  name: 'Earthquakes',
  publisher: 'US Geological Survey',
  every: 60_000,
  staleAfter: 5 * 60_000,
  load: async () => parseQuakes(await fetchJson(FEED, { maxBytes: 8 * 1024 * 1024 })),
};
