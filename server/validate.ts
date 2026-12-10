import type { GeoEvent } from '../shared/types.js';

// Checks every report has to pass before anyone sees it. A report that
// fails is dropped and counted, never patched up and shown.

const FUTURE_SLACK = 15 * 60_000;

export function plausibleTime(t: number, now = Date.now(), maxAgeMs = 90 * 24 * 3600_000): boolean {
  return Number.isFinite(t) && t <= now + FUTURE_SLACK && t >= now - maxAgeMs;
}

/** 0,0 is where broken geocoders put things. Nothing real is reported there. */
export function nullIsland(lat: number, lon: number): boolean {
  return Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(lat2 - lat1);
  const dLon = r(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function dedupe<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}

/**
 * Cross-check reports between independent publishers. A GDACS earthquake
 * alert that matches a USGS solution (within 150 km, an hour and half a
 * magnitude) is corroborated, and so is the USGS event. Storms named by both
 * GDACS and NASA EONET are corroborated the same way.
 */
export function corroborate(quakes: GeoEvent[], alerts: GeoEvent[], events: GeoEvent[], tsunamis: GeoEvent[] = []) {
  const q = quakes.map((e) => ({ ...e }));
  const a = alerts.map((e) => ({ ...e }));
  const ev = events.map((e) => ({ ...e }));
  const ts = tsunamis.map((e) => ({ ...e }));

  // A tsunami bulletin names the earthquake behind it. When that matches a
  // USGS solution, both sides are independently confirmed.
  for (const t of ts) {
    const match = q.find(
      (x) =>
        Math.abs(x.time - t.time) < 3 * 3600_000 &&
        x.time <= t.time + 15 * 60_000 &&
        haversineKm(x.lat, x.lon, t.lat, t.lon) < 300 &&
        (t.magnitude === undefined || x.magnitude === undefined || Math.abs(x.magnitude - t.magnitude) <= 0.6),
    );
    if (match) {
      t.verification = 'corroborated';
      t.verificationNote = `${t.verificationNote}, matching a USGS earthquake solution`;
      if (match.verification === 'preliminary') {
        match.verification = 'corroborated';
        match.verificationNote = 'Automatic USGS solution, matched by a NOAA tsunami bulletin';
      }
    }
  }

  for (const alert of a) {
    if (alert.kind === 'earthquake') {
      const m = alert.title.match(/^M([0-9.]+)/);
      const mag = m ? Number(m[1]) : undefined;
      const match = q.find(
        (x) =>
          Math.abs(x.time - alert.time) < 3600_000 &&
          haversineKm(x.lat, x.lon, alert.lat, alert.lon) < 150 &&
          (mag === undefined || x.magnitude === undefined || Math.abs(x.magnitude - mag) <= 0.5),
      );
      if (match) {
        alert.verification = 'corroborated';
        alert.verificationNote = 'GDACS alert matches an independent USGS solution';
        if (match.verification === 'preliminary') {
          match.verification = 'corroborated';
          match.verificationNote = 'Automatic USGS solution, matched by a GDACS alert';
        }
      }
    }
    if (alert.kind === 'cyclone') {
      const name = alert.title.split(' ').pop()?.toLowerCase();
      const match = name && ev.find((x) => x.kind === 'storm' && x.title.toLowerCase().includes(name));
      if (match) {
        alert.verification = 'corroborated';
        alert.verificationNote = 'Also tracked by NASA EONET';
        match.verification = 'corroborated';
        match.verificationNote = 'Also rated by GDACS';
      }
    }
  }
  return { quakes: q, alerts: a, events: ev, tsunamis: ts };
}
