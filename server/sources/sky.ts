import { z } from 'zod';
import type { AuroraForecast, RadarFrame } from '../../shared/types.js';
import { finite } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { SourceDef } from '../store.js';
import { plausibleTime } from '../validate.js';

// NOAA's OVATION aurora model: chance of seeing aurora overhead on a one
// degree grid, for the next half hour or so. We keep cells at 5% and above,
// on a two degree grid, which is what a globe can usefully draw.
const AURORA = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';

const AuroraShape = z.object({
  'Observation Time': z.string(),
  'Forecast Time': z.string(),
  coordinates: z.array(z.array(z.number()).length(3)).max(80_000),
});

export function parseAurora(raw: unknown, now = Date.now()): AuroraForecast[] {
  const a = AuroraShape.safeParse(raw);
  if (!a.success) throw new UpstreamError('unexpected aurora shape', 'parse');
  const observed = Date.parse(a.data['Observation Time']);
  const forecastFor = Date.parse(a.data['Forecast Time']);
  if (!plausibleTime(observed, now, 6 * 3600_000)) throw new UpstreamError('aurora forecast is out of date', 'parse');
  const cells = [];
  for (const [lonRaw, lat, p] of a.data.coordinates) {
    if (p < 5 || lat % 2 !== 0 || lonRaw % 2 !== 0) continue;
    const lon = lonRaw > 180 ? lonRaw - 360 : lonRaw;
    const pv = finite(p, 0, 100);
    if (pv === undefined || Math.abs(lat) > 90) continue;
    cells.push({ lon, lat, p: pv });
  }
  return [{ observed, forecastFor, cells }];
}

export const aurora: SourceDef<AuroraForecast> = {
  id: 'aurora',
  name: 'Aurora forecast',
  publisher: 'NOAA Space Weather Prediction Center',
  every: 10 * 60_000,
  staleAfter: 60 * 60_000,
  load: async () => parseAurora(await fetchJson(AURORA, { maxBytes: 4 * 1024 * 1024 })),
};

// RainViewer publishes a global precipitation radar mosaic every ten
// minutes. We pass on the newest frames as tile templates on their own host,
// after checking the path is exactly the shape RainViewer uses.
const RADAR = 'https://api.rainviewer.com/public/weather-maps.json';
const TILE_HOST = 'https://tilecache.rainviewer.com';

const RadarShape = z.object({
  host: z.string(),
  radar: z.object({ past: z.array(z.object({ time: z.number(), path: z.string() })).max(50) }),
});

export function parseRadar(raw: unknown, now = Date.now()): RadarFrame[] {
  const r = RadarShape.safeParse(raw);
  if (!r.success || r.data.host !== TILE_HOST) throw new UpstreamError('unexpected radar index', 'parse');
  const frames = r.data.radar.past
    .filter((f) => /^\/v2\/radar\/[0-9a-f]{6,40}$/.test(f.path) && plausibleTime(f.time * 1000, now, 6 * 3600_000))
    .slice(-6)
    .map((f) => ({ time: f.time * 1000, tiles: `${TILE_HOST}${f.path}/256/{z}/{x}/{y}/2/1_1.png` }));
  if (!frames.length) throw new UpstreamError('no recent radar frames', 'parse');
  return frames;
}

export const radar: SourceDef<RadarFrame> = {
  id: 'radar',
  name: 'Rain radar',
  publisher: 'RainViewer',
  every: 5 * 60_000,
  staleAfter: 30 * 60_000,
  load: async () => parseRadar(await fetchJson(RADAR, { maxBytes: 256 * 1024 })),
};
