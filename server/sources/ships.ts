import type { Ship, ShipKind } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon } from '../sanitize.js';
import { fetchJson, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { haversineKm, nullIsland } from '../validate.js';

// Ships at sea, from two open AIS networks run by coastal authorities:
//
// - Fintraffic Digitraffic (Finland and the Baltic). No key needed.
//   Licence CC BY 4.0.
// - BarentsWatch, for the Norwegian Coastal Administration (Norway, Svalbard,
//   Jan Mayen). Free account, client id and secret. Licence NLOD.
//
// There is no free, legal source of worldwide ship positions, so the map says
// exactly which waters are covered instead of pretending to be global.
//
// Private yachts and sailing boats are left out on purpose. Their positions
// say where a family is, not where trade is moving.

const DT_LOCATIONS = 'https://meri.digitraffic.fi/api/ais/v1/locations';
const DT_VESSELS = 'https://meri.digitraffic.fi/api/ais/v1/vessels';
const BW_TOKEN = 'https://id.barentswatch.no/connect/token';
const BW_LATEST = 'https://live.ais.barentswatch.no/v1/latest/combined?modelType=Simple&modelFormat=Json';
const DT_HEADERS = { 'Digitraffic-User': 'marsad/1.0' };

/** Reports older than this are not "live" for a ship. */
const MAX_AGE = 30 * 60_000;
/** Faster than any ship that is not a hydrofoil or hovercraft. */
const MAX_KNOTS = 60;
/** A jump between two reports that needs more than this speed is a bad fix. */
const MAX_JUMP_KNOTS = 80;
const MAX_SHIPS = 20_000;

// --- AIS rules ---------------------------------------------------------------

/**
 * A ship's MMSI starts with a maritime identification digit block between
 * 201 and 775. Coast stations, search-and-rescue aircraft, aids to navigation
 * and emergency beacons use other ranges and are not ships.
 */
export function shipMmsi(v: unknown): string | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n)) return undefined;
  if (n < 201_000_000 || n > 775_999_999) return undefined;
  return String(n);
}

export function shipKind(type: unknown): ShipKind | 'pleasure' {
  const t = typeof type === 'number' ? type : -1;
  if (t === 30) return 'fishing';
  if (t === 31 || t === 32 || t === 52) return 'tug';
  if (t === 35) return 'military';
  if (t === 36 || t === 37) return 'pleasure';
  if (t >= 40 && t <= 49) return 'highspeed';
  if (t === 33 || t === 34 || t === 50 || t === 51 || (t >= 53 && t <= 59)) return 'service';
  if (t >= 60 && t <= 69) return 'passenger';
  if (t >= 70 && t <= 79) return 'cargo';
  if (t >= 80 && t <= 89) return 'tanker';
  return 'other';
}

const STATUS: Record<number, string> = {
  0: 'Under way',
  1: 'At anchor',
  2: 'Not under command',
  3: 'Restricted in how it can move',
  4: 'Limited by its draught',
  5: 'Moored',
  6: 'Aground',
  7: 'Fishing',
  8: 'Under sail',
};

/** AIS sends 102.3 for "speed unknown", 360 for "course unknown", 511 for "heading unknown". */
function speed(v: unknown): number | undefined {
  return finite(v, 0, 102.2);
}
function course(v: unknown): number | undefined {
  const c = finite(v, 0, 359.99);
  return c;
}
function heading(v: unknown): number | undefined {
  const h = finite(v, 0, 359);
  return h === undefined ? undefined : Math.round(h);
}

/** AIS text is six-bit upper case padded with "@"; tidy it for people. */
export function aisText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/@+$/g, '').replace(/@/g, ' ');
  return cleanText(t, max);
}

// --- validation memory ---------------------------------------------------------

const last = new Map<string, { lat: number; lon: number; time: number }>();

/** True when a new fix is a physically possible move from the previous one. */
export function plausibleMove(id: string, lat: number, lon: number, time: number): boolean {
  const prev = last.get(id);
  if (!prev || time <= prev.time) return true;
  const hours = (time - prev.time) / 3600_000;
  // Very close reports carry too much timing noise to judge.
  if (hours < 10 / 3600) return true;
  const knots = haversineKm(prev.lat, prev.lon, lat, lon) / 1.852 / hours;
  return knots <= MAX_JUMP_KNOTS;
}

function remember(ships: Ship[]): void {
  for (const s of ships) last.set(s.id, { lat: s.lat, lon: s.lon, time: s.time });
  if (last.size > MAX_SHIPS * 2) {
    const cutoff = Date.now() - MAX_AGE;
    for (const [k, v] of last) if (v.time < cutoff) last.delete(k);
  }
}

/** For tests. */
export function _forgetShips(): void {
  last.clear();
}

interface Candidate {
  mmsi: unknown;
  name?: unknown;
  lat: unknown;
  lon: unknown;
  sog?: unknown;
  cog?: unknown;
  heading?: unknown;
  type?: unknown;
  nav?: unknown;
  destination?: unknown;
  time: number;
  network: Ship['network'];
}

/** Turn one report into a ship, or say why not. */
export function checkShip(c: Candidate, now = Date.now()): Ship | 'skip' | 'reject' {
  const id = shipMmsi(c.mmsi);
  const lat = finite(c.lat);
  const lon = finite(c.lon);
  if (!id) return 'reject';
  // 91 and 181 are AIS for "position not available".
  if (!isLat(lat) || !isLon(lon) || nullIsland(lat, lon)) return 'reject';
  if (!Number.isFinite(c.time) || c.time > now + 5 * 60_000) return 'reject';
  if (c.time < now - MAX_AGE) return 'skip';
  const kind = shipKind(c.type);
  if (kind === 'pleasure') return 'skip';
  const sog = speed(c.sog);
  if (sog !== undefined && sog > MAX_KNOTS && kind !== 'highspeed') return 'reject';
  if (!plausibleMove(id, lat, lon, c.time)) return 'reject';
  const nav = typeof c.nav === 'number' ? STATUS[c.nav] : undefined;
  return {
    id,
    name: aisText(c.name, 40),
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    speedKt: sog,
    course: course(c.cog),
    heading: heading(c.heading),
    kind,
    status: nav,
    destination: aisText(c.destination, 40),
    time: c.time,
    network: c.network,
  };
}

// --- Digitraffic ---------------------------------------------------------------

interface DtMeta {
  name?: string;
  type?: number;
  destination?: string;
}
let dtMeta: { at: number; byMmsi: Map<number, DtMeta> } | null = null;

export function parseDigitrafficVessels(raw: unknown): Map<number, DtMeta> {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected vessel list', 'parse');
  const out = new Map<number, DtMeta>();
  for (const v of raw.slice(0, 50_000)) {
    if (!v || typeof v !== 'object') continue;
    const r = v as Record<string, unknown>;
    if (typeof r.mmsi !== 'number') continue;
    out.set(r.mmsi, {
      name: typeof r.name === 'string' ? r.name : undefined,
      type: typeof r.shipType === 'number' ? r.shipType : undefined,
      destination: typeof r.destination === 'string' ? r.destination : undefined,
    });
  }
  return out;
}

export function digitrafficCandidates(raw: unknown, meta: Map<number, DtMeta>): Candidate[] {
  const features = (raw as { features?: unknown })?.features;
  if (!Array.isArray(features)) throw new UpstreamError('unexpected location list', 'parse');
  const out: Candidate[] = [];
  for (const f of features.slice(0, 50_000)) {
    const p = (f as { properties?: Record<string, unknown> })?.properties;
    const coords = (f as { geometry?: { coordinates?: unknown } })?.geometry?.coordinates;
    if (!p || !Array.isArray(coords)) continue;
    const m = typeof p.mmsi === 'number' ? meta.get(p.mmsi) : undefined;
    out.push({
      mmsi: p.mmsi,
      name: m?.name,
      lon: coords[0],
      lat: coords[1],
      sog: p.sog,
      cog: p.cog,
      heading: p.heading,
      nav: p.navStat,
      type: m?.type,
      destination: m?.destination,
      time: typeof p.timestampExternal === 'number' ? p.timestampExternal : Number.NaN,
      network: 'digitraffic',
    });
  }
  return out;
}

async function digitraffic(): Promise<Candidate[]> {
  if (!dtMeta || Date.now() - dtMeta.at > 30 * 60_000) {
    try {
      const raw = await fetchJson(DT_VESSELS, { headers: DT_HEADERS, maxBytes: 12 * 1024 * 1024, timeoutMs: 30_000 });
      dtMeta = { at: Date.now(), byMmsi: parseDigitrafficVessels(raw) };
    } catch (err) {
      // Positions without names are still worth showing; try names again later.
      if (!dtMeta) dtMeta = { at: Date.now() - 25 * 60_000, byMmsi: new Map() };
      if (!(err instanceof UpstreamError)) throw err;
    }
  }
  const raw = await fetchJson(DT_LOCATIONS, { headers: DT_HEADERS, maxBytes: 12 * 1024 * 1024, timeoutMs: 30_000 });
  return digitrafficCandidates(raw, dtMeta.byMmsi);
}

// --- BarentsWatch --------------------------------------------------------------

let bwCreds: { id: string; secret: string } | null = null;
let bwToken: { value: string; until: number } | null = null;

export function setBarentsWatch(id?: string, secret?: string): void {
  bwCreds = id && secret ? { id, secret } : null;
  bwToken = null;
}

export function barentsWatchEnabled(): boolean {
  return bwCreds !== null;
}

async function token(): Promise<string> {
  if (bwToken && bwToken.until > Date.now() + 60_000) return bwToken.value;
  if (!bwCreds) throw new UpstreamError('no BarentsWatch client', 'blocked');
  const body = new URLSearchParams({
    client_id: bwCreds.id,
    client_secret: bwCreds.secret,
    scope: 'ais',
    grant_type: 'client_credentials',
  }).toString();
  const raw = (await fetchJson(BW_TOKEN, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    maxBytes: 64 * 1024,
  })) as { access_token?: unknown; expires_in?: unknown };
  if (typeof raw?.access_token !== 'string' || raw.access_token.length > 8192) {
    throw new UpstreamError('BarentsWatch refused the client', 'http');
  }
  const life = finite(raw.expires_in, 60, 24 * 3600) ?? 3600;
  bwToken = { value: raw.access_token, until: Date.now() + life * 1000 };
  return bwToken.value;
}

export function barentsWatchCandidates(raw: unknown): Candidate[] {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected BarentsWatch list', 'parse');
  return raw.slice(0, 50_000).map((v) => {
    const r = (v ?? {}) as Record<string, unknown>;
    return {
      mmsi: r.mmsi,
      name: r.name,
      lat: r.latitude,
      lon: r.longitude,
      sog: r.speedOverGround,
      cog: r.courseOverGround,
      heading: r.trueHeading,
      nav: r.navigationalStatus,
      type: r.shipType,
      time: typeof r.msgtime === 'string' ? Date.parse(r.msgtime) : Number.NaN,
      network: 'barentswatch' as const,
    };
  });
}

async function barentsWatch(): Promise<Candidate[]> {
  const since = new Date(Date.now() - MAX_AGE).toISOString();
  const url = `${BW_LATEST}&since=${encodeURIComponent(since)}`;
  const raw = await fetchJson(url, {
    headers: { authorization: `Bearer ${await token()}` },
    maxBytes: 24 * 1024 * 1024,
    timeoutMs: 40_000,
  });
  return barentsWatchCandidates(raw);
}

// --- merge ---------------------------------------------------------------------

export function mergeShips(candidates: Candidate[], now = Date.now()): Loaded<Ship> {
  const byId = new Map<string, Ship>();
  let rejected = 0;
  // Oldest first, so the newest report for each ship wins.
  for (const c of [...candidates].sort((a, b) => a.time - b.time)) {
    const r = checkShip(c, now);
    if (r === 'reject') rejected += 1;
    if (typeof r !== 'object') continue;
    byId.set(r.id, r);
  }
  const items = [...byId.values()].slice(0, MAX_SHIPS);
  remember(items);
  return { items, rejected };
}

export const ships: SourceDef<Ship> = {
  id: 'ais',
  name: 'Ships',
  publisher: 'Fintraffic Digitraffic (CC BY 4.0), BarentsWatch / Kystverket (NLOD)',
  every: 60_000,
  staleAfter: 10 * 60_000,
  load: async () => {
    const jobs: Promise<Candidate[]>[] = [digitraffic()];
    if (bwCreds) jobs.push(barentsWatch());
    const results = await Promise.allSettled(jobs);
    const ok = results.filter((r): r is PromiseFulfilledResult<Candidate[]> => r.status === 'fulfilled');
    if (ok.length === 0) {
      const first = results[0];
      throw first.status === 'rejected' && first.reason instanceof UpstreamError
        ? first.reason
        : new UpstreamError('ship networks unavailable', 'network');
    }
    return mergeShips(ok.flatMap((r) => r.value));
  },
};
