import { z } from 'zod';
import type { GeoEvent, Severity } from '../../shared/types.js';
import { cleanText, isLat, isLon, safeLink } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { nullIsland, plausibleTime } from '../validate.js';

// Severe and extreme warnings from the US National Weather Service. Only
// real, current, area-drawn warnings get through: tests, exercises,
// cancellations and anything already expired are dropped.
const FEED = 'https://api.weather.gov/alerts/active?status=actual&severity=Extreme,Severe';

const Props = z.object({
  id: z.string(),
  event: z.string(),
  severity: z.string(),
  certainty: z.string().optional(),
  headline: z.string().nullable().optional(),
  areaDesc: z.string().optional(),
  sent: z.string(),
  onset: z.string().nullable().optional(),
  expires: z.string().nullable().optional(),
  ends: z.string().nullable().optional(),
  status: z.string(),
  messageType: z.string(),
});

const Feature = z.object({
  properties: Props,
  geometry: z
    .object({ type: z.literal('Polygon'), coordinates: z.array(z.array(z.array(z.number()))) })
    .nullable(),
});

const Feed = z.object({ features: z.array(z.unknown()).max(5_000) });

function sentenceCase(s: string): string {
  return s.charAt(0) + s.slice(1).toLowerCase();
}

export function parseWeather(raw: unknown, now = Date.now()): Loaded<GeoEvent> {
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
    const { properties: p, geometry: g } = parsed.data;
    // Zone-based warnings have no drawn area; we do not guess one.
    if (!g) continue;
    if (p.status !== 'Actual' || !['Alert', 'Update'].includes(p.messageType)) continue;
    const ends = Date.parse(p.ends ?? p.expires ?? '');
    if (Number.isFinite(ends) && ends < now) continue;

    const ring = g.coordinates[0]
      ?.filter((c): c is [number, number] => isLon(c[0]) && isLat(c[1]))
      .slice(0, 400) as [number, number][] | undefined;
    if (!ring || ring.length < 4) {
      rejected += 1;
      continue;
    }
    const lon = ring.reduce((s, c) => s + c[0], 0) / ring.length;
    const lat = ring.reduce((s, c) => s + c[1], 0) / ring.length;
    const time = Date.parse(p.onset ?? p.sent);
    const id = p.id.split(':').pop()?.replace(/[^A-Za-z0-9.]/g, '').slice(-48);
    if (!id || nullIsland(lat, lon) || !plausibleTime(Date.parse(p.sent), now, 30 * 24 * 3600_000)) {
      rejected += 1;
      continue;
    }
    const severity: Severity = p.severity === 'Extreme' ? 3 : 2;
    out.push({
      id: `nws:${id}`,
      layer: 'weather',
      kind: 'weather',
      title: cleanText(p.event, 80) ?? 'Weather warning',
      place: cleanText(p.areaDesc, 140),
      detail: cleanText(p.headline, 200),
      lat,
      lon,
      time: Number.isFinite(time) ? time : Date.parse(p.sent),
      expires: Number.isFinite(ends) ? ends : undefined,
      severity,
      link: safeLink(p.id),
      source: 'nws',
      verification: 'official',
      verificationNote: `Issued by the US National Weather Service${p.certainty ? `, certainty ${sentenceCase(p.certainty)}` : ''}`,
      area: ring,
    });
  }
  return { items: out.sort((a, b) => b.severity - a.severity || b.time - a.time), rejected };
}

export const weatherWarnings: SourceDef<GeoEvent> = {
  id: 'nws',
  name: 'Severe weather warnings',
  publisher: 'US National Weather Service',
  every: 5 * 60_000,
  staleAfter: 30 * 60_000,
  load: async () =>
    parseWeather(
      await fetchJson(FEED, { maxBytes: 12 * 1024 * 1024, timeoutMs: 20_000, accept: ['application/geo+json', 'application/json'] }),
    ),
};
