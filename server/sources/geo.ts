import { GEO_SATS, planMosaic, type GeoImage, type GeoSatDef, type GeoSatId } from '../../shared/geo.js';
import { fetchText, UpstreamError } from '../upstream.js';
import { setGeoImages } from '../geotiles.js';
import type { Loaded, SourceDef } from '../store.js';

// Finds the newest picture each geostationary weather satellite has
// published, so the browser can ask for exactly that one. GOES and Himawari
// tiles come straight from NASA GIBS, which serves them quickly with open
// CORS. Meteosat tiles are drawn slowly by EUMETSAT on request, so this
// server relays and caches them (see geotiles.ts).
//
// EUMETSAT pictures are taken on the hour only: hourly Meteosat imagery is
// free and open for any use (CC BY 4.0) under EUMETSAT's data policy, while
// more frequent near-real-time data needs a licence. GOES pictures are US
// government work and Himawari pictures come through NASA GIBS; both update
// every ten minutes.

const MAX_AGE = 6 * 3600_000;

/** The end of the last time range in a GIBS DescribeDomains reply. */
export function latestGibsTime(xml: string, now = Date.now()): number | undefined {
  const domain = /<Domain>([^<]{1,20000})<\/Domain>/.exec(xml)?.[1];
  if (!domain) return undefined;
  const last = domain.split(',').at(-1)?.trim() ?? '';
  const parts = last.split('/');
  const end = Date.parse(parts.length >= 2 ? parts[1] : parts[0]);
  return plausible(end, now) ? end : undefined;
}

/** The default (newest) time in a WMS capabilities document, rounded down to the hour. */
export function latestHourlyWmsTime(xml: string, now = Date.now()): number | undefined {
  const value = /<Dimension[^>]*name="time"[^>]*default="([0-9TZ:.-]{10,30})"/.exec(xml)?.[1];
  if (!value) return undefined;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return undefined;
  const hour = Math.floor(t / 3600_000) * 3600_000;
  return plausible(hour, now) ? hour : undefined;
}

function plausible(t: number, now: number): boolean {
  return Number.isFinite(t) && t <= now + 5 * 60_000 && now - t <= MAX_AGE;
}

async function newest(sat: GeoSatDef, now: number): Promise<number | undefined> {
  if (sat.network === 'gibs') {
    const from = new Date(now - MAX_AGE).toISOString().slice(0, 19) + 'Z';
    const to = new Date(now + 3600_000).toISOString().slice(0, 19) + 'Z';
    const url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/${sat.layer}/default/${sat.tms}/all/${from}--${to}.xml`;
    return latestGibsTime(await fetchText(url, { maxBytes: 64 * 1024, timeoutMs: 15_000, accept: ['text/xml', 'application/xml'] }), now);
  }
  const [ns, name] = sat.layer.split(':');
  const url = `https://view.eumetsat.int/geoserver/${ns}/${name}/ows?service=WMS&version=1.3.0&request=GetCapabilities`;
  const xml = await fetchText(url, { maxBytes: 256 * 1024, timeoutMs: 15_000, accept: ['text/xml', 'application/xml', 'application/vnd.ogc.wms_xml'] });
  if (/<!ENTITY/i.test(xml)) throw new UpstreamError('refused suspicious capabilities', 'parse');
  return latestHourlyWmsTime(xml, now);
}

export const geoImagery: SourceDef<GeoImage> = {
  id: 'geo',
  name: 'Live satellite',
  publisher: 'NOAA GOES and JMA Himawari via NASA GIBS; EUMETSAT Meteosat',
  every: 5 * 60_000,
  staleAfter: 3 * 3600_000,
  load: async (): Promise<Loaded<GeoImage>> => {
    const now = Date.now();
    const times: Partial<Record<GeoSatId, number>> = {};
    let rejected = 0;
    const results = await Promise.allSettled(GEO_SATS.map((s) => newest(s, now)));
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value !== undefined) times[GEO_SATS[i].id] = r.value;
      else rejected += 1;
    });
    const items = planMosaic(times);
    if (!items.length) throw new UpstreamError('no satellite answered', 'network');
    setGeoImages(items);
    return { items, rejected };
  },
};
