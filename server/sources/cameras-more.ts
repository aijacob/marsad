import { XMLParser } from 'fast-xml-parser';
import { z } from 'zod';
import { cleanText, finite, safeId } from '../sanitize.js';
import { fetchJson, fetchText, UpstreamError } from '../upstream.js';
import { checkUrl, located, type CameraRecord, type Provider } from './camera-kit.js';

// More open road cameras, each from the agency that runs them, with no key:
//
//   Spain           DGT, through Spain's National Access Point (DATEX II)
//   New York City   NYC DOT Traffic Management Center
//   Washington      WSDOT
//   Iowa            Iowa DOT open data
//   Iceland         Vegagerðin (Icelandic Road and Coastal Administration)
//   Toronto         City of Toronto open data
//   New Zealand     NZ Transport Agency Waka Kotahi (CC BY 4.0)
//   Delaware        DelDOT, live video only
//   Lithuania       Via Lietuva, eismoinfo.lt
//   Austin          City of Austin Transportation (public domain)
//   Calgary         City of Calgary (Open Government Licence – City of Calgary)
//   Seattle         Seattle Department of Transportation (City of Seattle open data)
//   Oregon          ODOT TripCheck
//   Maryland        MDOT SHA CHART, live video only
//   Ontario, Alberta, Alaska, Idaho
//                   their 511 services' developer APIs, each with the operator's
//                   own free key (pictures are public; the camera list needs the key)
//
// The same rules as the first set: every image and stream address is checked
// against one exact host and path shape when the catalogue loads, and the
// browser only ever asks this server for a camera by id.

const capped = <T>(list: T[], n: number) => list.slice(0, n);

// --- Spain -----------------------------------------------------------------

const dgtXml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  processEntities: true,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (n) => n === 'device',
});

export function validEsImage(v: string) {
  return checkUrl(v, 'etraffic.dgt.es', /^\/camarasEtraffic\/[0-9]{1,7}\.jpg$/);
}

const title = (s: string) => s.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
/** Title case for place names, keeping Spanish particles small: "Villanueva de la Serena". */
const placeName = (s: string) => title(s).replace(/(?<=\s)(De|Del|La|Las|Los|Y|El)(?=\s)/g, (w) => w.toLowerCase());
/** Title case for road names, keeping road and direction codes in capitals: "US 13", "SB". */
const roadName = (s: string) => title(s).replace(/\b(Us|Sr|De|Nb|Sb|Eb|Wb|Ne|Nw|Se|Sw|Dot|Ttc)\b/g, (w) => w.toUpperCase());

export function parseSpain(text: string) {
  if (text.length > 8 * 1024 * 1024 || /<!ENTITY/i.test(text)) throw new UpstreamError('refused suspicious catalogue', 'parse');
  let doc: Record<string, unknown>;
  try {
    doc = dgtXml.parse(text) as Record<string, unknown>;
  } catch {
    throw new UpstreamError('invalid XML', 'parse');
  }
  const list = (doc.payload as { device?: unknown[] } | undefined)?.device;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const raw of capped(list, 4_000)) {
    const d = raw as Record<string, any>;
    if (d?.typeOfDevice !== 'camera') continue;
    const id = safeId(String(d['@id'] ?? ''), 7);
    const loc = d.pointLocation;
    const point = loc?.tpegPointLocation?.point;
    const lat = finite(point?.pointCoordinates?.latitude);
    const lon = finite(point?.pointCoordinates?.longitude);
    const road = cleanText(String(loc?.supplementaryPositionalDescription?.roadInformation?.roadName ?? ''), 20);
    const towards = cleanText(String(loc?.supplementaryPositionalDescription?.roadInformation?.roadDestination ?? ''), 40);
    const ext = point?._tpegNonJunctionPointExtension?.extendedTpegNonJunctionPoint;
    const km = finite(ext?.kilometerPoint);
    const province = cleanText(String(ext?.province ?? ''), 40);
    const imageUrl = validEsImage(String(d.deviceUrl ?? ''));
    if (!id || !/^[0-9]+$/.test(id) || !imageUrl || !road || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    const name = [road, km !== undefined ? `km ${km}` : '', towards ? `towards ${placeName(towards)}` : ''].filter(Boolean).join(', ');
    items.push({
      id: `es-${id}`,
      name,
      lat: lat as number,
      lon: lon as number,
      region: province ? `${placeName(province)}, Spain` : 'Spain',
      publisher: 'DGT (Dirección General de Tráfico)',
      imageUrl,
      every: 180,
      maxAge: 3 * 3600_000,
    });
  }
  return { items, rejected };
}

const spain: Provider = {
  key: 'es',
  publisher: 'DGT',
  ttl: 12 * 3600_000,
  load: async () =>
    parseSpain(
      await fetchText('https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml', {
        maxBytes: 8 * 1024 * 1024,
        timeoutMs: 40_000,
        accept: ['text/xml', 'application/xml'],
      }),
    ),
};

// --- New York City -----------------------------------------------------------

const NycCam = z.object({
  id: z.string(),
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  area: z.string().nullable().optional(),
  isOnline: z.union([z.string(), z.boolean()]),
  imageUrl: z.string(),
});

export function validNycImage(v: string) {
  return checkUrl(v, 'webcams.nyctmc.org', /^\/api\/cameras\/[0-9a-f-]{36}\/image$/);
}

export function parseNyc(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(raw, 3_000)) {
    const p = NycCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    if (String(c.isOnline) !== 'true') continue;
    const id = c.id.toLowerCase();
    const imageUrl = validNycImage(c.imageUrl);
    const name = cleanText(c.name, 100);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || !imageUrl || imageUrl !== `https://webcams.nyctmc.org/api/cameras/${id}/image` || !name || !located(c.latitude, c.longitude)) {
      rejected += 1;
      continue;
    }
    const area = cleanText(c.area ?? '', 30);
    items.push({ id: `nyc-${id}`, name, lat: c.latitude, lon: c.longitude, region: area ? `${area}, New York City` : 'New York City', publisher: 'NYC DOT', imageUrl });
  }
  return { items, rejected };
}

const nyc: Provider = {
  key: 'nyc',
  publisher: 'NYC DOT',
  ttl: 6 * 3600_000,
  load: async () => parseNyc(await fetchJson('https://webcams.nyctmc.org/api/cameras', { maxBytes: 3 * 1024 * 1024, timeoutMs: 25_000 })),
};

// --- Washington State --------------------------------------------------------

const WaCam = z.object({
  id: z.number().int().positive().max(9_999_999),
  url: z.string(),
  title: z.string(),
  roadName: z.string().nullable().optional(),
  direction: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
});

export function validWaImage(v: string) {
  return checkUrl(v, 'images.wsdot.wa.gov', /^\/[A-Za-z0-9_-]{1,40}(\/[A-Za-z0-9_.-]{1,60}){0,3}\.jpe?g$/);
}

export function parseWsdot(raw: unknown) {
  const list = (raw as { cameras?: { items?: unknown } })?.cameras?.items;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(list, 4_000)) {
    const p = WaCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    // Only WSDOT's own image host; a few airport cameras point at third parties.
    const imageUrl = validWaImage(c.url);
    const name = cleanText(c.title, 100);
    if (!imageUrl || !name || !located(c.lat, c.lon)) {
      rejected += 1;
      continue;
    }
    const road = cleanText(c.roadName ?? '', 30);
    items.push({
      id: `wa-${c.id}`,
      name,
      lat: c.lat,
      lon: c.lon,
      view: cleanText(c.direction ?? '', 4),
      region: road && road !== 'Airports' && road !== 'Ferries' ? `${road}, Washington` : 'Washington',
      publisher: 'WSDOT',
      imageUrl,
      every: 120,
      maxAge: 3 * 3600_000,
    });
  }
  return { items, rejected };
}

const washington: Provider = {
  key: 'wa',
  publisher: 'WSDOT',
  ttl: 6 * 3600_000,
  load: async () => parseWsdot(await fetchJson('https://data.wsdot.wa.gov/mobile/Cameras.json', { maxBytes: 4 * 1024 * 1024, timeoutMs: 25_000 })),
};

// --- Iowa ----------------------------------------------------------------------

const IaCam = z.object({
  attributes: z.object({
    FID: z.number().int().positive().max(9_999_999_999),
    Desc_: z.string().nullable(),
    ImageURL: z.string().nullable(),
    latitude: z.number(),
    longitude: z.number(),
    REGION: z.string().nullable().optional(),
  }),
});

export function validIaImage(v: string) {
  return checkUrl(v, 'atmsqf.iowadot.gov', /^\/snapshots\/public\/[a-z]{2,12}\/[A-Za-z0-9_-]{1,40}\.jpe?g$/i);
}

export function parseIowa(raw: unknown) {
  const list = (raw as { features?: unknown })?.features;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(list, 4_000)) {
    const p = IaCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data.attributes;
    const imageUrl = validIaImage(c.ImageURL ?? '');
    // "DM - I-235 @ MM 9.8 (E 14th St)": drop the district prefix.
    const name = cleanText((c.Desc_ ?? '').replace(/^[A-Z]{2,4}\s+-\s+/, ''), 100);
    if (!imageUrl || !name || !located(c.latitude, c.longitude)) {
      rejected += 1;
      continue;
    }
    const region = cleanText((c.REGION ?? '').replace(/\s*cameras?$/i, '').replace(/^RWIS$/, 'Road weather'), 30);
    items.push({
      id: `ia-${c.FID}`,
      name,
      lat: c.latitude,
      lon: c.longitude,
      region: region ? `${region}, Iowa` : 'Iowa',
      publisher: 'Iowa DOT',
      imageUrl,
      every: 120,
      maxAge: 3 * 3600_000,
    });
  }
  return { items, rejected };
}

const iowa: Provider = {
  key: 'ia',
  publisher: 'Iowa DOT',
  ttl: 6 * 3600_000,
  load: async () =>
    parseIowa(
      await fetchJson(
        'https://services.arcgis.com/8lRhdTsQyJpO52F1/arcgis/rest/services/Traffic_Cameras_View/FeatureServer/0/query?where=1%3D1&outFields=FID,Desc_,ImageURL,latitude,longitude,REGION&returnGeometry=false&resultRecordCount=4000&f=json',
        { maxBytes: 4 * 1024 * 1024, timeoutMs: 25_000 },
      ),
    ),
};

// --- Iceland -------------------------------------------------------------------

const IsCam = z.object({
  Maelist_nr: z.number().int().positive().max(9_999_999),
  Myndavel: z.string().nullable(),
  Skyring: z.string().nullable().optional(),
  Slod: z.string().nullable(),
  Breidd: z.number(),
  Lengd: z.number(),
});

export function validIsImage(v: string) {
  return checkUrl(v, 'www.vegagerdin.is', /^\/vgdata\/vefmyndavelar\/[a-z0-9_-]{1,60}\.jpg$/);
}

export function parseIceland(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const r of capped(raw, 3_000)) {
    const p = IsCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    const imageUrl = validIsImage(c.Slod ?? '');
    // One station has several views, each its own picture: the picture is the id.
    const key = imageUrl ? imageUrl.slice(imageUrl.lastIndexOf('/') + 1, -4) : '';
    const name = cleanText(c.Skyring || c.Myndavel || '', 100);
    if (!imageUrl || !key || seen.has(key) || !name || !located(c.Breidd, c.Lengd)) {
      rejected += 1;
      continue;
    }
    seen.add(key);
    items.push({ id: `is-${key}`, name, lat: c.Breidd, lon: c.Lengd, region: 'Iceland', publisher: 'Vegagerðin', imageUrl, every: 600, maxAge: 3 * 3600_000 });
  }
  return { items, rejected };
}

const iceland: Provider = {
  key: 'is',
  publisher: 'Vegagerðin',
  ttl: 12 * 3600_000,
  load: async () => parseIceland(await fetchJson('https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1', { maxBytes: 2 * 1024 * 1024, timeoutMs: 25_000 })),
};

// --- Toronto -------------------------------------------------------------------

const TorCam = z.object({
  REC_ID: z.union([z.string(), z.number()]),
  IMAGEURL: z.string(),
  MAINROAD: z.string().nullable().optional(),
  CROSSROAD: z.string().nullable().optional(),
  geometry: z.union([z.string(), z.object({ coordinates: z.unknown() })]),
});

export function validTorImage(v: string) {
  return checkUrl(v, 'opendata.toronto.ca', /^\/transportation\/tmc\/rescucameraimages\/CameraImages\/loc[0-9]{1,6}\.jpg$/);
}

function torPoint(g: unknown): [number, number] | undefined {
  let geo = g;
  if (typeof geo === 'string') {
    if (geo.length > 2_000) return undefined;
    try {
      geo = JSON.parse(geo);
    } catch {
      return undefined;
    }
  }
  let c = (geo as { coordinates?: unknown })?.coordinates;
  if (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
  if (!Array.isArray(c) || c.length < 2) return undefined;
  const [lon, lat] = c as number[];
  return located(lat, lon) ? [lat, lon] : undefined;
}

export function parseToronto(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(raw, 2_000)) {
    const p = TorCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    const id = String(c.REC_ID);
    const imageUrl = validTorImage(c.IMAGEURL.replace(/^http:/, 'https:'));
    const at = torPoint(c.geometry);
    const name = cleanText([c.MAINROAD, c.CROSSROAD].filter(Boolean).map((x) => roadName(String(x))).join(' at '), 100);
    if (!/^[0-9]{1,6}$/.test(id) || !imageUrl || !at || !name) {
      rejected += 1;
      continue;
    }
    items.push({ id: `to-${id}`, name, lat: at[0], lon: at[1], region: 'Toronto', publisher: 'City of Toronto', imageUrl, every: 120, maxAge: 3 * 3600_000 });
  }
  return { items, rejected };
}

const CkanShape = z.object({
  success: z.literal(true),
  result: z.object({ resources: z.array(z.object({ id: z.string(), format: z.string().nullable().optional(), datastore_active: z.boolean().optional() })).max(50) }),
});

const toronto: Provider = {
  key: 'to',
  publisher: 'City of Toronto',
  ttl: 24 * 3600_000,
  load: async () => {
    // Find the live table in the catalogue, then read it as JSON rows.
    const pkg = CkanShape.safeParse(
      await fetchJson('https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id=traffic-cameras', { maxBytes: 256 * 1024, timeoutMs: 20_000 }),
    );
    if (!pkg.success) throw new UpstreamError('unexpected catalogue shape', 'parse');
    const table = pkg.data.result.resources.find((r) => r.datastore_active && /^[0-9a-f-]{36}$/.test(r.id));
    if (!table) throw new UpstreamError('no camera table', 'parse');
    const rows = (await fetchJson(`https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/datastore_search?resource_id=${table.id}&limit=2000`, {
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 25_000,
    })) as { success?: boolean; result?: { records?: unknown } };
    if (rows?.success !== true) throw new UpstreamError('unexpected catalogue shape', 'parse');
    return parseToronto(rows.result?.records);
  },
};

// --- New Zealand -----------------------------------------------------------------

const nzXml = new XMLParser({
  ignoreAttributes: true,
  processEntities: true,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (n) => n === 'camera',
});

export function validNzImage(v: string) {
  return checkUrl(v, 'trafficnz.info', /^\/camera\/[0-9]{1,6}\.jpg$/);
}

export function parseNz(text: string) {
  if (text.length > 4 * 1024 * 1024 || /<!ENTITY/i.test(text)) throw new UpstreamError('refused suspicious catalogue', 'parse');
  let doc: Record<string, unknown>;
  try {
    doc = nzXml.parse(text) as Record<string, unknown>;
  } catch {
    throw new UpstreamError('invalid XML', 'parse');
  }
  const list = (doc.response as { camera?: unknown[] } | undefined)?.camera;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const raw of capped(list, 2_000)) {
    const c = raw as Record<string, any>;
    if (c.offline === 'true' || c.underMaintenance === 'true') continue;
    const id = String(c.id ?? '');
    const imageUrl = /^\/camera\/[0-9]{1,6}\.jpg$/.test(String(c.imageUrl ?? '')) ? validNzImage(`https://trafficnz.info${c.imageUrl}`) : undefined;
    const lat = finite(c.latitude);
    const lon = finite(c.longitude);
    const name = cleanText(String(c.name ?? ''), 100);
    if (!/^[0-9]{1,6}$/.test(id) || !imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    const region = cleanText(String(c.region?.name ?? ''), 30);
    items.push({
      id: `nz-${id}`,
      name,
      lat: lat as number,
      lon: lon as number,
      view: cleanText(String(c.direction ?? ''), 20),
      region: region ? `${region}, New Zealand` : 'New Zealand',
      publisher: 'NZ Transport Agency Waka Kotahi',
      imageUrl,
      every: 120,
      maxAge: 3 * 3600_000,
    });
  }
  return { items, rejected };
}

const newZealand: Provider = {
  key: 'nz',
  publisher: 'NZ Transport Agency Waka Kotahi',
  ttl: 12 * 3600_000,
  load: async () =>
    parseNz(
      await fetchText('https://trafficnz.info/service/traffic/rest/4/cameras/all', {
        maxBytes: 4 * 1024 * 1024,
        timeoutMs: 25_000,
        accept: ['application/xml', 'text/xml'],
      }),
    ),
};

// --- Delaware ------------------------------------------------------------------
// DelDOT publishes live video only (Wowza HLS, the same shape as Caltrans).

const DeCam = z.object({
  id: z.string(),
  title: z.string(),
  county: z.string().nullable().optional(),
  lat: z.number(),
  lon: z.number(),
  enabled: z.boolean(),
  status: z.string().nullable().optional(),
  urls: z.object({ m3u8s: z.string().optional() }),
});

export function validDeStream(v: string) {
  return checkUrl(v.replace(/^https:\/\/video\.deldot\.gov:443\//, 'https://video.deldot.gov/'), 'video.deldot.gov', /^\/live\/[A-Z0-9_-]{2,20}\.stream\/playlist\.m3u8$/);
}

export function parseDelaware(raw: unknown) {
  const list = (raw as { videoCameras?: unknown })?.videoCameras;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(list, 2_000)) {
    const p = DeCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    if (!c.enabled || (c.status && c.status !== 'Active')) continue;
    const id = safeId(c.id, 20);
    const streamUrl = validDeStream(c.urls.m3u8s ?? '');
    const name = cleanText(roadName(c.title), 100);
    if (!id || !/^[A-Z0-9_-]{2,20}$/.test(id) || !streamUrl || !name || !located(c.lat, c.lon)) {
      rejected += 1;
      continue;
    }
    const county = cleanText(c.county ?? '', 30);
    items.push({ id: `de-${id}`, name, lat: c.lat, lon: c.lon, region: county ? `${county} County, Delaware` : 'Delaware', publisher: 'DelDOT', streamUrl, live: true, videoOnly: true });
  }
  return { items, rejected };
}

const delaware: Provider = {
  key: 'de',
  publisher: 'DelDOT',
  ttl: 6 * 3600_000,
  load: async () => parseDelaware(await fetchJson('https://tmc.deldot.gov/json/videocamera.json', { maxBytes: 1024 * 1024, timeoutMs: 20_000 })),
};


// --- Lithuania -----------------------------------------------------------------
// The national traffic information service, eismoinfo.lt (Via Lietuva). Its
// positions are on the Lithuanian grid, LKS-94 (EPSG:3346), and are turned
// into latitude and longitude here.

/** LKS-94 (transverse Mercator on GRS80, central meridian 24°E) to latitude and longitude. */
export function lks94ToLatLon(x: number, y: number): [number, number] {
  const a = 6378137;
  const f = 1 / 298.257222101;
  const k0 = 0.9998;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const m = y / k0;
  const mu = m / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const n1 = a / Math.sqrt(1 - e2 * sin1 * sin1);
  const t1 = tan1 * tan1;
  const c1 = ep2 * cos1 * cos1;
  const r1 = (a * (1 - e2)) / (1 - e2 * sin1 * sin1) ** 1.5;
  const d = (x - 500_000) / (n1 * k0);
  const lat =
    phi1 -
    ((n1 * tan1) / r1) *
      ((d * d) / 2 - ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24 + ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6) / 720);
  const lon = (d - ((1 + 2 * t1 + c1) * d ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5) / 120) / cos1;
  return [(lat * 180) / Math.PI, 24 + (lon * 180) / Math.PI];
}

const LtCam = z.object({
  id: z.number().int().positive().max(999_999),
  name: z.string(),
  roadName: z.string().nullable().optional(),
  roadNr: z.string().nullable().optional(),
  date: z.number().nullable().optional(),
  image: z.string(),
  x: z.number(),
  y: z.number(),
});

/** The one image address shape eismoinfo.lt uses; built from the id, then compared. */
export function ltImageFor(id: number): string {
  return `https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=${id}`;
}

export function parseLithuania(raw: unknown, now = Date.now()) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(raw, 2_000)) {
    const p = LtCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    // A camera that has not sent a picture for six hours is not showing what is there now.
    if (c.date && now - c.date > 6 * 3600_000) continue;
    const imageUrl = ltImageFor(c.id);
    // Lithuania spans roughly x 300,000 to 680,000 and y 5,970,000 to 6,260,000 on LKS-94.
    const onGrid = c.x > 250_000 && c.x < 750_000 && c.y > 5_900_000 && c.y < 6_300_000;
    const [lat, lon] = onGrid ? lks94ToLatLon(c.x, c.y) : [NaN, NaN];
    const name = cleanText(c.name, 100);
    if (c.image !== imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    const road = cleanText(c.roadName ?? '', 60);
    items.push({
      id: `lt-${c.id}`,
      name,
      lat,
      lon,
      region: road ? `${road}, Lithuania` : 'Lithuania',
      publisher: 'Via Lietuva (eismoinfo.lt)',
      imageUrl,
      every: 300,
    });
  }
  return { items, rejected };
}

const lithuania: Provider = {
  key: 'lt',
  publisher: 'Via Lietuva',
  ttl: 6 * 3600_000,
  load: async () => parseLithuania(await fetchJson('https://eismoinfo.lt/eismoinfo-backend/camera-info-table', { maxBytes: 1024 * 1024, timeoutMs: 20_000 })),
};

// --- Austin --------------------------------------------------------------------
// City of Austin Transportation and Public Works, from the city's open data
// portal (public domain). Only cameras the city lists as switched on.

const AtxCam = z.object({
  camera_id: z.string(),
  location_name: z.string().optional(),
  camera_status: z.string().optional(),
  screenshot_address: z.string().optional(),
  location: z.object({ coordinates: z.tuple([z.number(), z.number()]) }).optional(),
});

export function validAtxImage(v: string) {
  return checkUrl(v, 'cctv.austinmobility.io', /^\/image\/[0-9]{1,6}\.jpg$/);
}

export function parseAustin(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  for (const r of capped(raw, 3_000)) {
    const p = AtxCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    if (c.camera_status !== 'TURNED_ON') continue;
    const id = /^[0-9]{1,6}$/.test(c.camera_id) ? c.camera_id : undefined;
    const imageUrl = validAtxImage(c.screenshot_address ?? '');
    const [lon, lat] = c.location?.coordinates ?? [NaN, NaN];
    const name = cleanText(roadName((c.location_name ?? '').trim().replace(/\s+/g, ' ').replace(/\bSvrd\b/gi, 'service rd')), 100);
    if (!id || !imageUrl || imageUrl !== `https://cctv.austinmobility.io/image/${id}.jpg` || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    items.push({ id: `atx-${id}`, name, lat, lon, region: 'Austin, Texas', publisher: 'City of Austin', imageUrl, every: 60 });
  }
  return { items, rejected };
}

const austin: Provider = {
  key: 'atx',
  publisher: 'City of Austin',
  ttl: 6 * 3600_000,
  load: async () => parseAustin(await fetchJson('https://datahub.austintexas.gov/resource/b4k4-adkb.json?$limit=3000', { maxBytes: 4 * 1024 * 1024, timeoutMs: 20_000 })),
};

// --- Calgary -------------------------------------------------------------------
// City of Calgary open data, under the Open Government Licence – City of Calgary.

const YycCam = z.object({
  camera_url: z.object({ url: z.string() }),
  camera_location: z.string().optional(),
  quadrant: z.string().optional(),
  point: z.object({ coordinates: z.tuple([z.number(), z.number()]) }).optional(),
});

export function validYycImage(v: string) {
  return checkUrl(v, 'trafficcam.calgary.ca', /^\/loc[0-9]{1,4}\.jpg$/);
}

export function parseCalgary(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const r of capped(raw, 1_000)) {
    const p = YycCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    const imageUrl = validYycImage(c.camera_url.url);
    const id = imageUrl?.match(/loc([0-9]{1,4})\.jpg$/)?.[1];
    const [lon, lat] = c.point?.coordinates ?? [NaN, NaN];
    const name = cleanText(c.camera_location ?? '', 100);
    if (!imageUrl || !id || seen.has(id) || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    seen.add(id);
    const quadrant = cleanText(c.quadrant ?? '', 10);
    items.push({ id: `yyc-${id}`, name, lat, lon, region: quadrant ? `${quadrant}, Calgary` : 'Calgary', publisher: 'City of Calgary', imageUrl });
  }
  return { items, rejected };
}

const calgary: Provider = {
  key: 'yyc',
  publisher: 'City of Calgary',
  ttl: 6 * 3600_000,
  load: async () => parseCalgary(await fetchJson('https://data.calgary.ca/resource/k7p9-kppz.json?$limit=1000', { maxBytes: 1024 * 1024, timeoutMs: 20_000 })),
};

// --- Seattle -------------------------------------------------------------------
// Seattle Department of Transportation cameras, published under the City of
// Seattle's open data policy. The state's own cameras in the same feed come
// from WSDOT already, so only the city's are kept.

const SeaPoint = z.object({
  PointCoordinate: z.tuple([z.number(), z.number()]),
  Cameras: z.array(z.object({ Id: z.string(), Description: z.string(), ImageUrl: z.string(), Type: z.string() })).max(20),
});

export function validSeaImage(v: string) {
  return checkUrl(v, 'www.seattle.gov', /^\/trafficcams\/images\/[A-Za-z0-9_.-]{1,80}\.jpg$/);
}

export function parseSeattle(raw: unknown) {
  const list = (raw as { Features?: unknown })?.Features;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const r of capped(list, 1_500)) {
    const p = SeaPoint.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const [lat, lon] = p.data.PointCoordinate;
    for (const c of p.data.Cameras) {
      if (c.Type !== 'sdot') continue;
      const id = /^[A-Za-z0-9_-]{1,40}$/.test(c.Id) ? c.Id : undefined;
      const imageUrl = /^[A-Za-z0-9_.-]{1,80}\.jpg$/.test(c.ImageUrl) ? validSeaImage(`https://www.seattle.gov/trafficcams/images/${c.ImageUrl}`) : undefined;
      const name = cleanText(c.Description, 100);
      if (!id || seen.has(id) || !imageUrl || !name || !located(lat, lon)) {
        rejected += 1;
        continue;
      }
      seen.add(id);
      items.push({ id: `sea-${id}`, name, lat, lon, region: 'Seattle', publisher: 'Seattle DOT', imageUrl });
    }
  }
  return { items, rejected };
}

const seattle: Provider = {
  key: 'sea',
  publisher: 'Seattle DOT',
  ttl: 6 * 3600_000,
  load: async () => parseSeattle(await fetchJson('https://web.seattle.gov/Travelers/api/Map/Data?zoomId=13&type=2', { maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000 })),
};

// --- Oregon --------------------------------------------------------------------
// ODOT's TripCheck camera inventory. Some picture names have spaces or "@" in
// them, so each name is checked against a narrow set of characters first and
// then encoded into the address.

const OrCam = z.object({
  attributes: z.object({
    publishedImageId: z.number().int(),
    filename: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    route: z.string().nullable().optional(),
    title: z.string(),
  }),
});

const OR_FILE = /^[A-Za-z0-9 _.()@&,'+-]{1,120}\.(jpg|jpeg)$/i;

export function validOrImage(v: string) {
  return checkUrl(v, 'tripcheck.com', /^\/RoadCams\/cams\/[A-Za-z0-9_.()%@&,'+-]{1,400}\.(jpg|jpeg)$/i);
}

export function parseOregon(raw: unknown) {
  const list = (raw as { features?: unknown })?.features;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<number>();
  for (const r of capped(list, 3_000)) {
    const p = OrCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data.attributes;
    const file = c.filename.trim();
    const imageUrl = OR_FILE.test(file) && !file.includes('..') ? validOrImage(`https://tripcheck.com/RoadCams/cams/${encodeURIComponent(file)}`) : undefined;
    const name = cleanText(c.title, 100);
    if (seen.has(c.publishedImageId) || c.publishedImageId < 0 || c.publishedImageId > 99_999 || !imageUrl || !name || !located(c.latitude, c.longitude)) {
      rejected += 1;
      continue;
    }
    seen.add(c.publishedImageId);
    const route = cleanText((c.route ?? '').trim(), 20);
    items.push({ id: `or-${c.publishedImageId}`, name, lat: c.latitude, lon: c.longitude, region: route ? `${route}, Oregon` : 'Oregon', publisher: 'ODOT TripCheck', imageUrl, every: 300 });
  }
  return { items, rejected };
}

const oregon: Provider = {
  key: 'or',
  publisher: 'ODOT TripCheck',
  ttl: 6 * 3600_000,
  // The inventory is JSON served as JavaScript; it is only ever parsed as JSON, never run.
  load: async () => parseOregon(await fetchJson('https://tripcheck.com/Scripts/map/data/cctvinventory.js', { maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000, accept: ['application/javascript', 'application/json'] })),
};

// --- Maryland ------------------------------------------------------------------
// MDOT State Highway Administration's CHART public data feed: live video only,
// Wowza HLS on a few numbered stream hosts, relayed like Caltrans and DelDOT.

export const MD_STREAM_HOSTS = ['strmr1', 'strmr2', 'strmr3', 'strmr4', 'strmr5', 'strmr6', 'strmr7', 'strmr8', 'strmr9', 'strmr10', 'strmr11', 'strmr12'].map((h) => `${h}.sha.maryland.gov`);

const MdCam = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  cctvIp: z.string(),
  lat: z.number(),
  lon: z.number(),
  commMode: z.string().nullable().optional(),
  opStatus: z.string().nullable().optional(),
  cameraCategories: z.array(z.string()).max(10).nullable().optional(),
});

export function validMdStream(v: string) {
  let host: string;
  try {
    host = new URL(v).hostname;
  } catch {
    return undefined;
  }
  return MD_STREAM_HOSTS.includes(host) ? checkUrl(v, host, /^\/rtplive\/[0-9a-f]{32}\/playlist\.m3u8$/) : undefined;
}

/** CHART names many cameras by a code ("710002"); its description is the place. */
function mdName(name: string, description?: string | null): string {
  const code = /^[A-Z0-9-]{2,12}$/.test(name.trim());
  const text = (code && description ? description : name).replace(/\s*\((?:CAM|C)\s*[0-9A-Z-]{1,8}\)\s*$/i, '').trim();
  // Only names written all in capitals are re-cased; road codes stay in capitals.
  if (text !== text.toUpperCase()) return text;
  return roadName(text)
    .replace(/\b(Md|Mp|Ex|Rwis|Etl|Gwb|Bw|Icc)\b/g, (w) => w.toUpperCase())
    .replace(/(?<=\s)(At|Of|On|And|To)(?=\s)/g, (w) => w.toLowerCase());
}

export function parseMaryland(raw: unknown) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const r of capped(raw, 2_000)) {
    const p = MdCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    if (c.commMode && c.commMode !== 'ONLINE') continue;
    if (c.opStatus === 'COMM_FAILURE') continue;
    const id = /^[0-9a-f]{32}$/.test(c.id) ? c.id : undefined;
    const streamUrl = id ? validMdStream(`https://${c.cctvIp}/rtplive/${id}/playlist.m3u8`) : undefined;
    const name = cleanText(mdName(c.name, c.description), 100);
    if (!id || seen.has(id) || !streamUrl || !name || !located(c.lat, c.lon)) {
      rejected += 1;
      continue;
    }
    seen.add(id);
    const area = cleanText(c.cameraCategories?.[0] ?? '', 30);
    items.push({ id: `md-${id}`, name, lat: c.lat, lon: c.lon, region: area ? `${area}, Maryland` : 'Maryland', publisher: 'MDOT SHA CHART', streamUrl, live: true, videoOnly: true, reencode: true });
  }
  return { items, rejected };
}

const maryland: Provider = {
  key: 'md',
  publisher: 'MDOT SHA CHART',
  ttl: 6 * 3600_000,
  load: async () => parseMaryland(await fetchJson('https://chart.maryland.gov/DataFeeds/GetCamerasJson', { maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000 })),
};

// --- Ontario, Alberta, Alaska and Idaho -----------------------------------------
// The same developer API on each 511 service. The camera list needs the
// operator's own free key (10 calls a minute; Marsad asks every six hours);
// the pictures are public, one per camera view, at /map/Cctv/<view id>.

export interface CameraKeys {
  ontario?: string;
  alberta?: string;
  alaska?: string;
  idaho?: string;
  queensland?: string;
}
let keys: CameraKeys = {};
/** Set from the configuration at start-up. */
export function setCameraKeys(k: CameraKeys): void {
  keys = { ...k };
}

const Ibi = z.object({
  Id: z.number().int(),
  Roadway: z.string().nullable().optional(),
  Latitude: z.number(),
  Longitude: z.number(),
  Location: z.string().nullable().optional(),
  Views: z.array(z.object({ Id: z.number().int(), Status: z.string().nullable().optional(), Description: z.string().nullable().optional() })).max(12),
});

export function validIbiImage(v: string, host: string) {
  return checkUrl(v, host, /^\/map\/Cctv\/[0-9]{1,7}$/);
}

/** One camera record per enabled view; the picture address is built from the view id. */
export function parseIbi(raw: unknown, o: { prefix: string; host: string; region: string; publisher: string }) {
  if (!Array.isArray(raw)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<number>();
  for (const r of capped(raw, 6_000)) {
    const p = Ibi.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const c = p.data;
    const place = cleanText(c.Location ?? '', 100);
    if (!place || !located(c.Latitude, c.Longitude)) {
      rejected += 1;
      continue;
    }
    const views = c.Views.filter((v) => v.Status === 'Enabled' && v.Id > 0 && v.Id < 10_000_000 && !seen.has(v.Id));
    for (const v of views) {
      seen.add(v.Id);
      const imageUrl = validIbiImage(`https://${o.host}/map/Cctv/${v.Id}`, o.host);
      if (!imageUrl) continue;
      const what = cleanText(v.Description ?? '', 40);
      const name = views.length > 1 && what && !/^(n\/?a|none|road|unknown)$/i.test(what) ? `${place} (${what})` : place;
      const road = cleanText(c.Roadway ?? '', 40);
      items.push({ id: `${o.prefix}-${v.Id}`, name, lat: c.Latitude, lon: c.Longitude, region: road ? `${road}, ${o.region}` : o.region, publisher: o.publisher, imageUrl });
    }
  }
  return { items, rejected };
}

const IBI: Record<string, { host: string; region: string; publisher: string }> = {
  on: { host: '511on.ca', region: 'Ontario', publisher: 'Ontario 511' },
  ab: { host: '511.alberta.ca', region: 'Alberta', publisher: '511 Alberta' },
  ak: { host: '511.alaska.gov', region: 'Alaska', publisher: 'Alaska 511' },
  id: { host: '511.idaho.gov', region: 'Idaho', publisher: 'Idaho 511' },
};

async function loadIbi(prefix: string, key: string) {
  const o = IBI[prefix];
  const raw = await fetchJson(`https://${o.host}/api/v2/get/cameras?key=${encodeURIComponent(key)}&format=json`, { maxBytes: 8 * 1024 * 1024, timeoutMs: 30_000 });
  return parseIbi(raw, { prefix, ...o });
}

function ibiProvider(prefix: string, key: () => string | undefined): Provider {
  return {
    key: prefix,
    publisher: IBI[prefix].publisher,
    ttl: 6 * 3600_000,
    enabled: () => Boolean(key()),
    load: async () => {
      const k = key();
      return k ? loadIbi(prefix, k) : { items: [], rejected: 0 };
    },
  };
}

export const IBI_HOSTS = ['511on.ca', '511.alberta.ca', '511.alaska.gov', '511.idaho.gov'];

// --- Queensland ------------------------------------------------------------------
// QLDTraffic's API (Department of Transport and Main Roads, CC BY 4.0 AU).
// It needs a key: the shared public key in TMR's specification is usually
// over its quota, so the operator asks TMR for their own (QLDTRAFFIC_KEY).
// Pictures are only taken from TMR's own QLDTraffic hosts.

export const QLD_IMAGE_HOSTS = ['webcams.qldtraffic.qld.gov.au', 'data.qldtraffic.qld.gov.au', 'qldtraffic.qld.gov.au', 'www.qldtraffic.qld.gov.au'];

const QldCam = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
  properties: z.object({
    id: z.number().int(),
    description: z.string(),
    direction: z.string().nullable().optional(),
    district: z.string().nullable().optional(),
    locality: z.string().nullable().optional(),
    image_url: z.string(),
  }),
});

export function validQldImage(v: string) {
  let url: URL;
  try {
    url = new URL(v.replace(/^http:\/\//, 'https://'));
  } catch {
    return undefined;
  }
  if (!QLD_IMAGE_HOSTS.includes(url.hostname)) return undefined;
  return checkUrl(url.toString(), url.hostname, /^\/[A-Za-z0-9_./-]{1,200}\.(jpg|jpeg)$/i);
}

export function parseQueensland(raw: unknown) {
  const list = (raw as { features?: unknown })?.features;
  if (!Array.isArray(list)) throw new UpstreamError('unexpected catalogue shape', 'parse');
  const items: CameraRecord[] = [];
  let rejected = 0;
  const seen = new Set<number>();
  for (const r of capped(list, 3_000)) {
    const p = QldCam.safeParse(r);
    if (!p.success) {
      rejected += 1;
      continue;
    }
    const { properties: c, geometry } = p.data;
    const [lon, lat] = geometry.coordinates;
    const imageUrl = validQldImage(c.image_url);
    const name = cleanText(c.description, 100);
    if (seen.has(c.id) || c.id < 0 || c.id > 9_999_999 || !imageUrl || !name || !located(lat, lon)) {
      rejected += 1;
      continue;
    }
    seen.add(c.id);
    const place = cleanText(c.locality ?? c.district ?? '', 40);
    items.push({ id: `qld-${c.id}`, name, lat, lon, region: place ? `${place}, Queensland` : 'Queensland', publisher: 'QLDTraffic (TMR)', imageUrl });
  }
  return { items, rejected };
}

const queensland: Provider = {
  key: 'qld',
  publisher: 'QLDTraffic (TMR)',
  ttl: 6 * 3600_000,
  enabled: () => Boolean(keys.queensland),
  load: async () => {
    const k = keys.queensland;
    return k ? loadQueensland(k) : { items: [], rejected: 0 };
  },
};

async function loadQueensland(key: string) {
  return parseQueensland(await fetchJson(`https://api.qldtraffic.qld.gov.au/v1/webcams?apikey=${encodeURIComponent(key)}`, { maxBytes: 4 * 1024 * 1024, timeoutMs: 30_000 }));
}

/** Camera sources a visitor can unlock with their own key, by id prefix. */
export const VISITOR_KEY_SOURCES: Record<string, { publisher: string; load(key: string): Promise<{ items: CameraRecord[]; rejected: number }> }> = {
  on: { publisher: 'Ontario 511', load: (k) => loadIbi('on', k) },
  ab: { publisher: '511 Alberta', load: (k) => loadIbi('ab', k) },
  ak: { publisher: 'Alaska 511', load: (k) => loadIbi('ak', k) },
  id: { publisher: 'Idaho 511', load: (k) => loadIbi('id', k) },
  qld: { publisher: 'QLDTraffic (TMR)', load: loadQueensland },
};
/** Every camera key has this shape. */
export const CAMERA_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const ontario = ibiProvider('on', () => keys.ontario);
const alberta = ibiProvider('ab', () => keys.alberta);
const alaska = ibiProvider('ak', () => keys.alaska);
const idaho = ibiProvider('id', () => keys.idaho);

export const MORE_PROVIDERS: Provider[] = [spain, nyc, washington, iowa, iceland, toronto, newZealand, delaware, lithuania, austin, calgary, seattle, oregon, maryland, ontario, alberta, alaska, idaho, queensland];

/** Ids these providers make. */
export const MORE_ID = /^(es-[0-9]{1,7}|nyc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|wa-[0-9]{1,7}|ia-[0-9]{1,10}|is-[a-z0-9_-]{1,60}|to-[0-9]{1,6}|nz-[0-9]{1,6}|de-[A-Z0-9_-]{2,20}|lt-[0-9]{1,6}|atx-[0-9]{1,6}|yyc-[0-9]{1,4}|sea-[A-Za-z0-9_-]{1,40}|or-[0-9]{1,5}|md-[0-9a-f]{32}|(?:on|ab|ak|id)-[0-9]{1,7}|qld-[0-9]{1,7})$/;
