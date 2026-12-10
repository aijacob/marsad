// The weather satellites behind the "Live satellite" layer. Five of them in
// geostationary orbit see almost the whole planet between them, each from a
// fixed spot over the equator. Marsad stitches them together, giving each the
// band of longitude it sees most directly, and leaves out pictures that would
// only show darkness.

export type GeoSatId = 'goes-west' | 'goes-east' | 'meteosat' | 'meteosat-io' | 'himawari';

export interface GeoSatDef {
  id: GeoSatId;
  name: string;
  operator: string;
  /** longitude of the spot over the equator it hovers above */
  over: number;
  network: 'gibs' | 'eumetsat';
  layer: string;
  /** GIBS tile matrix set */
  tms?: string;
  /** colour day and night (city lights after dark), or daylight only */
  kind: 'day-night' | 'daylight';
  /** black-and-white rather than colour */
  mono?: boolean;
}

export const GEO_SATS: GeoSatDef[] = [
  { id: 'goes-west', name: 'GOES-West', operator: 'NOAA', over: -137.2, network: 'gibs', layer: 'GOES-West_ABI_GeoColor', tms: 'GoogleMapsCompatible_Level7', kind: 'day-night' },
  { id: 'goes-east', name: 'GOES-East', operator: 'NOAA', over: -75.2, network: 'gibs', layer: 'GOES-East_ABI_GeoColor', tms: 'GoogleMapsCompatible_Level7', kind: 'day-night' },
  { id: 'meteosat', name: 'Meteosat', operator: 'EUMETSAT', over: 0, network: 'eumetsat', layer: 'mtg_fd:rgb_geocolour', kind: 'day-night' },
  { id: 'meteosat-io', name: 'Meteosat Indian Ocean', operator: 'EUMETSAT', over: 45.5, network: 'eumetsat', layer: 'msg_iodc:rgb_naturalenhncd', kind: 'daylight' },
  { id: 'himawari', name: 'Himawari', operator: 'JMA', over: 140.7, network: 'gibs', layer: 'Himawari_AHI_Band3_Red_Visible_1km', tms: 'GoogleMapsCompatible_Level7', kind: 'daylight', mono: true },
];

export interface GeoImage {
  id: GeoSatId;
  /** when the satellite took the picture, ms */
  time: number;
  /** band of longitude this picture covers in the mosaic */
  west: number;
  east: number;
}

/** Local solar hour (0 to 24) at a longitude at a moment. */
export function solarHour(time: number, lon: number): number {
  const h = (time / 3600_000 + lon / 15) % 24;
  return h < 0 ? h + 24 : h;
}

/** True when the sun is well up at the satellite's own spot. */
export function daylightAt(time: number, lon: number): boolean {
  const h = solarHour(time, lon);
  return h >= 7 && h < 17;
}

/**
 * Decide which picture covers which band of longitude. Satellites that only
 * see in daylight are used while it is day beneath them; otherwise the
 * neighbouring day-and-night satellite takes over as far as it sees well, and
 * the rest is left to the base map rather than filled with darkness.
 */
export function planMosaic(times: Partial<Record<GeoSatId, number>>): GeoImage[] {
  const out: GeoImage[] = [];
  const add = (id: GeoSatId, west: number, east: number) => {
    const time = times[id];
    if (time !== undefined && east > west) out.push({ id, time, west, east });
  };
  add('goes-west', -180, -106);
  add('goes-east', -106, -37.5);
  const io = times['meteosat-io'];
  const ioUp = io !== undefined && daylightAt(io, 45.5);
  const him = times.himawari;
  const himUp = him !== undefined && daylightAt(him, 140.7);
  if (ioUp) {
    add('meteosat', -37.5, 20);
    add('meteosat-io', 20, himUp ? 100 : 110);
  } else {
    add('meteosat', -37.5, himUp ? 75 : 80);
  }
  if (himUp) add('himawari', ioUp ? 100 : 75, 180);
  return out;
}

/** 2026-12-10T04:30:00.000Z becomes 20261210T0430Z, which is safe in a URL path. */
export function compactTime(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 13) + 'Z';
}

/** The reverse, checked strictly. */
export function parseCompactTime(v: string): number | undefined {
  const m = /^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})Z$/.exec(v);
  if (!m) return undefined;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A band as it appears in a tile address: "-37.5_20". */
export function bandKey(west: number, east: number): string {
  return `${west}_${east}`;
}

export function parseBand(v: string): [number, number] | undefined {
  const m = /^(-?[0-9]{1,3}(?:\.[0-9])?)_(-?[0-9]{1,3}(?:\.[0-9])?)$/.exec(v);
  if (!m) return undefined;
  const w = Number(m[1]);
  const e = Number(m[2]);
  return w >= -180 && e <= 180 && e > w ? [w, e] : undefined;
}
