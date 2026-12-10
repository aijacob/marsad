// Imported file by file: the package's main entry also pulls in a
// WebAssembly build with threads that we do not use and that will not
// bundle for the browser.
import { twoline2satrec } from '../../node_modules/satellite.js/dist/io.js';
import { propagate, gstime } from '../../node_modules/satellite.js/dist/propagation.js';
import { degreesLat, degreesLong, eciToGeodetic } from '../../node_modules/satellite.js/dist/transforms.js';
import type { SatRec } from '../../node_modules/satellite.js/dist/propagation/SatRec.js';
import type { Satellite } from '../../shared/types';

// SGP4 propagation in the browser. Positions are recomputed every second
// from the orbital elements; nothing is guessed or interpolated between
// server updates.

export interface SatState {
  sat: Satellite;
  lat: number;
  lon: number;
  altKm: number;
  speedKmh: number;
}

const recs = new Map<string, SatRec>();

function rec(s: Satellite): SatRec | null {
  const key = `${s.id}:${s.epoch}`;
  let r = recs.get(key);
  if (!r) {
    try {
      r = twoline2satrec(s.line1, s.line2);
    } catch {
      return null;
    }
    if (r.error) return null;
    recs.set(key, r);
  }
  return r;
}

export function positionAt(s: Satellite, when: Date): SatState | null {
  const r = rec(s);
  if (!r) return null;
  const pv = propagate(r, when);
  if (!pv || typeof pv.position !== 'object' || typeof pv.velocity !== 'object') return null;
  const geo = eciToGeodetic(pv.position, gstime(when));
  const lat = degreesLat(geo.latitude);
  const lon = degreesLong(geo.longitude);
  const v = pv.velocity;
  const speedKmh = Math.hypot(v.x, v.y, v.z) * 3600;
  // Reject anything physically implausible rather than draw it.
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || geo.height < 100 || geo.height > 60_000) return null;
  return { sat: s, lat, lon, altKm: geo.height, speedKmh };
}

/**
 * Ground track: where the satellite was and will be, one orbit either side
 * by default. Longitudes are unwrapped so the line crosses the date line
 * cleanly instead of jumping across the map.
 */
export function groundTrack(s: Satellite, now: Date, minutesEachSide?: number): [number, number][] {
  const r = rec(s);
  if (!r) return [];
  const period = (2 * Math.PI) / r.no; // minutes per revolution
  const span = minutesEachSide ?? Math.min(period, 720);
  const step = Math.max(0.5, span / 90);
  const pts: [number, number][] = [];
  let prevLon: number | null = null;
  let offset = 0;
  for (let m = -span; m <= span; m += step) {
    const p = positionAt(s, new Date(now.getTime() + m * 60_000));
    if (!p) continue;
    let lon = p.lon;
    if (prevLon !== null) {
      const d = lon + offset - prevLon;
      if (d > 180) offset -= 360;
      else if (d < -180) offset += 360;
    }
    lon += offset;
    prevLon = lon;
    pts.push([lon, p.lat]);
  }
  return pts;
}
