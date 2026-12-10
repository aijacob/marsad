import { z } from 'zod';
import type { SpaceWeather } from '../../shared/types.js';
import { finite } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { SourceDef } from '../store.js';

const KP = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';

// NOAA has published this file both as an array of arrays (header row first)
// and as an array of objects. Accept either.
export function parseKp(raw: unknown): SpaceWeather[] {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected Kp shape', 'parse');
  const readings: { time: number; kp: number }[] = [];
  for (const row of raw.slice(-200)) {
    let t: unknown;
    let k: unknown;
    if (Array.isArray(row)) [t, k] = row;
    else if (row && typeof row === 'object') {
      t = (row as Record<string, unknown>).time_tag;
      k = (row as Record<string, unknown>).Kp ?? (row as Record<string, unknown>).kp;
    }
    const time = typeof t === 'string' ? Date.parse(t.endsWith('Z') ? t : `${t}Z`) : NaN;
    const kp = finite(k, 0, 9);
    if (Number.isFinite(time) && kp !== undefined) readings.push({ time, kp });
  }
  if (!readings.length) throw new UpstreamError('no Kp readings', 'parse');
  const history = readings.slice(-24);
  const latest = history[history.length - 1];
  return [{ kp: latest.kp, time: latest.time, history }];
}

export const spaceWeather: SourceDef<SpaceWeather> = {
  id: 'swpc',
  name: 'Geomagnetic activity',
  publisher: 'NOAA Space Weather Prediction Center',
  every: 15 * 60_000,
  staleAfter: 4 * 60 * 60_000,
  load: async () => parseKp(await fetchJson(KP, { maxBytes: 512 * 1024 })),
};
