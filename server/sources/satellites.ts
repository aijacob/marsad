import { z } from 'zod';
import type { Satellite, SatelliteGroup } from '../../shared/types.js';
import { cleanText } from '../sanitize.js';
import { fetchJson, fetchText, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';

// Orbital elements (two-line element sets) for crewed stations, science
// and weather satellites, the GPS constellation, a sample of Starlink, and
// the satellites of the Middle East.
// The browser propagates them with SGP4 itself, so positions move every
// second and orbits can be drawn without asking the server again.
//
// Every element set is checked before it is used: line format, both
// checksums, matching catalogue numbers, and an epoch no older than the
// group allows. Old elements put a satellite hundreds of kilometres from
// where it really is, and a confident wrong dot is worse than no dot.

const API = 'https://tle.ivanstanojevic.me/api/tle';

const NAMED: { id: number; name: string; group: SatelliteGroup; operator?: string }[] = [
  { id: 25544, name: 'International Space Station', group: 'stations' },
  { id: 48274, name: 'Tiangong', group: 'stations' },
  { id: 20580, name: 'Hubble Space Telescope', group: 'science' },
  { id: 49260, name: 'Landsat 9', group: 'science' },
  { id: 39084, name: 'Landsat 8', group: 'science' },
  { id: 25994, name: 'Terra', group: 'science' },
  { id: 27424, name: 'Aqua', group: 'science' },
  { id: 42063, name: 'Sentinel-2B', group: 'science' },
  { id: 40697, name: 'Sentinel-2A', group: 'science' },
  { id: 43013, name: 'NOAA-20', group: 'weather' },
  { id: 37849, name: 'Suomi NPP', group: 'weather' },
  { id: 54234, name: 'NOAA-21', group: 'weather' },
  { id: 51850, name: 'GOES-18', group: 'weather' },
  { id: 41866, name: 'GOES-16', group: 'weather' },
  { id: 40267, name: 'Himawari-8', group: 'weather' },
  // Satellites of the Middle East: Earth observation, communications and broadcasting.
  // Civil and commercial only.
  { id: 43676, name: 'KhalifaSat', group: 'mideast', operator: 'Mohammed Bin Rashid Space Centre, UAE' },
  { id: 62626, name: 'MBZ-SAT', group: 'mideast', operator: 'Mohammed Bin Rashid Space Centre, UAE' },
  { id: 39419, name: 'DubaiSat-2', group: 'mideast', operator: 'Mohammed Bin Rashid Space Centre, UAE' },
  { id: 35682, name: 'DubaiSat-1', group: 'mideast', operator: 'Mohammed Bin Rashid Space Centre, UAE' },
  { id: 37393, name: 'Al Yah 1', group: 'mideast', operator: 'Yahsat, UAE' },
  { id: 38245, name: 'Al Yah 2', group: 'mideast', operator: 'Yahsat, UAE' },
  { id: 43174, name: 'Al Yah 3', group: 'mideast', operator: 'Yahsat, UAE' },
  { id: 27825, name: 'Thuraya-2', group: 'mideast', operator: 'Thuraya (Space42), UAE' },
  { id: 32404, name: 'Thuraya-3', group: 'mideast', operator: 'Thuraya (Space42), UAE' },
  { id: 62483, name: 'Thuraya-4', group: 'mideast', operator: 'Thuraya (Space42), UAE' },
  { id: 29526, name: 'Badr-4', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 36592, name: 'Badr-5', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 36745, name: 'Arabsat-5A', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 37810, name: 'Arabsat-5C', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 41029, name: 'Badr-7 (Arabsat-6B)', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 44186, name: 'Arabsat-6A', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 56757, name: 'Badr-8 (Arabsat-7B)', group: 'mideast', operator: 'Arabsat, Riyadh' },
  { id: 43831, name: 'SaudiSat 5A', group: 'mideast', operator: 'KACST, Saudi Arabia' },
  { id: 43833, name: 'SaudiSat 5B', group: 'mideast', operator: 'KACST, Saudi Arabia' },
  { id: 39233, name: "Es'hail 1", group: 'mideast', operator: "Es'hailSat, Qatar" },
  { id: 43700, name: "Es'hail 2", group: 'mideast', operator: "Es'hailSat, Qatar" },
  { id: 33056, name: 'Türksat 3A', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 39522, name: 'Türksat 4A', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 40984, name: 'Türksat 4B', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 47306, name: 'Türksat 5A', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 50212, name: 'Türksat 5B', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 60233, name: 'Türksat 6A', group: 'mideast', operator: 'Türksat, Türkiye' },
  { id: 56178, name: 'İMECE', group: 'mideast', operator: 'TÜBİTAK Space, Türkiye' },
  { id: 37791, name: 'RASAT', group: 'mideast', operator: 'TÜBİTAK Space, Türkiye' },
  { id: 36830, name: 'Nilesat 201', group: 'mideast', operator: 'Nilesat, Egypt' },
  { id: 52817, name: 'Nilesat 301', group: 'mideast', operator: 'Nilesat, Egypt' },
  { id: 44047, name: 'EgyptSat-A', group: 'mideast', operator: 'Egyptian Space Agency' },
  { id: 32794, name: 'AMOS-3', group: 'mideast', operator: 'Spacecom, Israel' },
  { id: 44479, name: 'AMOS-17', group: 'mideast', operator: 'Spacecom, Israel' },
];

const SEARCHES: { term: string; group: SatelliteGroup; max: number }[] = [
  { term: 'NAVSTAR', group: 'navigation', max: 40 },
  { term: 'STARLINK', group: 'starlink', max: 100 },
  { term: 'GALILEO', group: 'navigation', max: 30 },
  { term: 'NOAA', group: 'weather', max: 10 },
];

/** Maximum age of elements before we refuse to draw the satellite. */
const MAX_AGE: Record<SatelliteGroup, number> = {
  stations: 7 * 86_400_000,
  science: 14 * 86_400_000,
  weather: 21 * 86_400_000,
  navigation: 21 * 86_400_000,
  starlink: 7 * 86_400_000,
  // geostationary and older Earth observers are tracked less often
  mideast: 21 * 86_400_000,
};

const Tle = z.object({ satelliteId: z.number(), name: z.string().optional(), line1: z.string(), line2: z.string() });
const Page = z.object({ member: z.array(z.unknown()).max(200) });

/** TLE checksum: digits summed, minus signs count as one, modulo ten. */
export function tleChecksumOk(line: string): boolean {
  if (line.length !== 69 || !/^[0-9]$/.test(line[68])) return false;
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= '0' && ch <= '9') sum += Number(ch);
    else if (ch === '-') sum += 1;
  }
  return sum % 10 === Number(line[68]);
}

/** Epoch from line 1, columns 19 to 32: two digit year and fractional day. */
export function tleEpoch(line1: string): number {
  const yy = Number(line1.slice(18, 20));
  const day = Number(line1.slice(20, 32));
  if (!Number.isFinite(yy) || !Number.isFinite(day) || day < 1 || day >= 367) return NaN;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return Date.UTC(year, 0, 1) + (day - 1) * 86_400_000;
}

export function validTle(id: number, line1: string, line2: string): boolean {
  if (!/^1 [0-9]{5}[A-Z ] [0-9A-Z -]{8} [0-9 .]{14} [-+ .0-9]{10} [-+ .0-9]{8} [-+ .0-9]{8} [0-9 ] [0-9 ]{5}$/.test(line1)) return false;
  if (!/^2 [0-9]{5} [0-9 .]{8} [0-9 .]{8} [0-9]{7} [0-9 .]{8} [0-9 .]{8} [0-9 .]{17}$/.test(line2)) return false;
  if (!tleChecksumOk(line1) || !tleChecksumOk(line2)) return false;
  // Mean motion must describe a real orbit around Earth (revs per day).
  const meanMotion = Number(line2.slice(52, 63));
  if (!(meanMotion > 0.9 && meanMotion < 17.5)) return false;
  return Number(line1.slice(2, 7)) === id && Number(line2.slice(2, 7)) === id;
}

function accept(
  raw: unknown,
  group: SatelliteGroup,
  name: string | undefined,
  now: number,
): Satellite | 'reject' | null {
  const p = Tle.safeParse(raw);
  if (!p.success) return 'reject';
  const line1 = p.data.line1.trimEnd();
  const line2 = p.data.line2.trimEnd();
  if (!validTle(p.data.satelliteId, line1, line2)) return 'reject';
  const epoch = tleEpoch(line1);
  if (!Number.isFinite(epoch) || epoch > now + 86_400_000) return 'reject';
  if (now - epoch > MAX_AGE[group]) return null; // stale, not invalid
  return {
    id: String(p.data.satelliteId),
    name: cleanText(name ?? p.data.name, 60) ?? String(p.data.satelliteId),
    group,
    line1,
    line2,
    epoch,
  };
}

/** CelesTrak's plain TLE format: an optional name line, then lines 1 and 2. */
export function parseTleText(text: string, id: number): { satelliteId: number; line1: string; line2: string } | null {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(0, 3);
  const line1 = lines.find((l) => l.startsWith('1 '));
  const line2 = lines.find((l) => l.startsWith('2 '));
  if (!line1 || !line2) return null;
  return { satelliteId: id, line1, line2 };
}

async function fromCelesTrak(id: number): Promise<unknown> {
  const text = await fetchText(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${id}&FORMAT=TLE`, {
    maxBytes: 4 * 1024,
    timeoutMs: 10_000,
    accept: ['text/plain'],
  });
  return parseTleText(text, id);
}

export async function loadSatellites(now = Date.now()): Promise<Loaded<Satellite>> {
  const out = new Map<string, Satellite>();
  let rejected = 0;
  let failures = 0;
  let lastError: unknown;

  // One request at a time: this is a volunteer-run service.
  for (const t of NAMED) {
    let raw: unknown = null;
    try {
      raw = await fetchJson(`${API}/${t.id}`, { maxBytes: 16 * 1024, timeoutMs: 10_000, accept: ['application/json', 'application/ld+json'] });
    } catch (err) {
      lastError = err;
    }
    let r = raw ? accept(raw, t.group, t.name, now) : null;
    // Primary failed, gave bad elements or stale ones: ask CelesTrak once.
    if (!r || r === 'reject') {
      if (r === 'reject') rejected += 1;
      try {
        const alt = await fromCelesTrak(t.id);
        r = alt ? accept(alt, t.group, t.name, now) : null;
        if (r === 'reject') rejected += 1;
      } catch (err) {
        failures += 1;
        lastError = err;
      }
    }
    if (r && r !== 'reject') out.set(r.id, t.operator ? { ...r, operator: t.operator } : r);
  }
  for (const s of SEARCHES) {
    try {
      const page = Page.safeParse(
        await fetchJson(`${API}/?search=${encodeURIComponent(s.term)}&page-size=100`, {
          maxBytes: 256 * 1024,
          timeoutMs: 15_000,
          accept: ['application/json', 'application/ld+json'],
        }),
      );
      if (!page.success) {
        rejected += 1;
        continue;
      }
      let kept = 0;
      for (const m of page.data.member) {
        if (kept >= s.max) break;
        const r = accept(m, s.group, undefined, now);
        if (r === 'reject') rejected += 1;
        else if (r && !out.has(r.id)) {
          out.set(r.id, r);
          kept += 1;
        }
      }
    } catch (err) {
      failures += 1;
      lastError = err;
    }
  }
  if (!out.size) {
    throw lastError instanceof UpstreamError ? lastError : new UpstreamError('no valid orbital elements', 'parse');
  }
  void failures;
  return { items: [...out.values()], rejected };
}

export const satellites: SourceDef<Satellite> = {
  id: 'sats',
  name: 'Satellites',
  publisher: 'TLE API (tle.ivanstanojevic.me), CelesTrak as fallback',
  every: 6 * 60 * 60_000,
  staleAfter: 24 * 60 * 60_000,
  load: () => loadSatellites(),
};
