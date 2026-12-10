import * as maplibregl from 'maplibre-gl';
import { compactTime, GEO_SATS, parseBand, parseCompactTime, type GeoSatDef } from '../../shared/geo';

// Tiles for the "Live satellite" layer. Each geostationary satellite sees a
// round disc of the Earth, and the discs overlap, with the edges of each one
// badly stretched. So every tile is cut to the band of longitude its
// satellite sees best before it is drawn, and the four bands meet cleanly.
//
// Tile addresses look like marsadgeo://meteosat/20261210T0400Z/-37.5_20/3/4/2. The
// handler builds the real address only from the fixed table in shared/geo.ts
// and a strictly checked time, so nothing on the page can point it elsewhere.

const SIZE = 256;
const ADDRESS = /^marsadgeo:\/\/([a-z-]{3,12})\/([0-9]{8}T[0-9]{4}Z)\/([0-9._-]{3,14})\/([0-9]{1,2})\/([0-9]{1,7})\/([0-9]{1,7})$/;

function canvas(): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(SIZE, SIZE);
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  return c;
}

// An empty answer: MapLibre treats a tile with no bytes as blank.
const nothing = () => ({ data: new ArrayBuffer(0) });

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19) + 'Z';
}

export function tileAddress(sat: GeoSatDef, time: number, z: number, x: number, y: number): string {
  if (sat.network === 'gibs') {
    return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${sat.layer}/default/${iso(time)}/${sat.tms}/${z}/${y}/${x}.png`;
  }
  // Meteosat tiles come through this server, which keeps them (EUMETSAT draws them slowly).
  return `/api/geo/${sat.id}/${compactTime(time)}/${z}/${x}/${y}.png`;
}

/** Longitude span of a web-mercator tile. */
export function tileLongitudes(z: number, x: number): [number, number] {
  const n = 2 ** z;
  return [(x / n) * 360 - 180, ((x + 1) / n) * 360 - 180];
}

/** Which columns of the tile, in pixels, fall inside the satellite's band. */
export function keepColumns(z: number, x: number, west: number, east: number): [number, number] | null {
  const [w, e] = tileLongitudes(z, x);
  if (e <= west || w >= east) return null;
  const from = Math.max(0, Math.round(((west - w) / (e - w)) * SIZE));
  const to = Math.min(SIZE, Math.round(((east - w) / (e - w)) * SIZE));
  return to > from ? [from, to] : null;
}

let registered = false;

export function registerGeoProtocol(): void {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('marsadgeo', async (params, abort) => {
    const m = ADDRESS.exec(params.url);
    const sat = m ? GEO_SATS.find((s) => s.id === m[1]) : undefined;
    const time = m ? parseCompactTime(m[2]) : undefined;
    const band = m ? parseBand(m[3]) : undefined;
    if (!m || !sat || time === undefined || !band) return nothing();
    const z = Number(m[4]);
    const x = Number(m[5]);
    const y = Number(m[6]);
    const n = 2 ** z;
    if (z > 12 || x >= n || y >= n) return nothing();
    if (sat.network === 'eumetsat' && z > 6) return nothing();
    const keep = keepColumns(z, x, band[0], band[1]);
    if (!keep) return nothing();

    let res: Response;
    try {
      res = await fetch(tileAddress(sat, time, z, x, y), {
        signal: abort.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        mode: sat.network === 'gibs' ? 'cors' : 'same-origin',
      });
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      return nothing();
    }
    const type = res.headers.get('content-type') ?? '';
    // A picture missing for that time, or an error page: show nothing there.
    if (!res.ok || !type.startsWith('image/')) return nothing();
    const bytes = await res.arrayBuffer();
    if (keep[0] === 0 && keep[1] === SIZE) return { data: bytes };

    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    const c = canvas();
    const ctx = c.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!ctx) return { data: bytes };
    ctx.drawImage(bitmap, 0, 0, SIZE, SIZE);
    bitmap.close();
    ctx.clearRect(0, 0, keep[0], SIZE);
    ctx.clearRect(keep[1], 0, SIZE - keep[1], SIZE);
    // Hand MapLibre the picture itself; no need to encode it again.
    return { data: 'transferToImageBitmap' in c ? c.transferToImageBitmap() : await createImageBitmap(c) };
  });
}
