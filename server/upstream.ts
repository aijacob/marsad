// The only way this server talks to the outside world. Every upstream URL is
// built from constants in the source modules; nothing a visitor sends can
// change which host is contacted. Redirects are refused so a compromised or
// misconfigured upstream cannot bounce us somewhere else.

export const UPSTREAM_HOSTS = new Set([
  'earthquake.usgs.gov',
  'eonet.gsfc.nasa.gov',
  'www.gdacs.org',
  'api.weather.gov',
  'www.tsunami.gov',
  'services.swpc.noaa.gov',
  'api.rainviewer.com',
  'tle.ivanstanojevic.me',
  'celestrak.org',
  'api.adsb.lol',
  // news
  'data.gdeltproject.org',
  // ships
  'meri.digitraffic.fi',
  'live.ais.barentswatch.no',
  'id.barentswatch.no',
  // camera catalogues and images
  'api.tfl.gov.uk',
  's3-eu-west-1.amazonaws.com',
  'api.data.gov.sg',
  'images.data.gov.sg',
  'static.data.gov.hk',
  'tdcctv.data.one.gov.hk',
  'cwwp2.dot.ca.gov',
  'wzmedia.dot.ca.gov', // Caltrans live video, relayed by camera id only
  'tie.digitraffic.fi', // Finnish road weather cameras
  'weathercam.digitraffic.fi',
  'www.drivebc.ca', // British Columbia highway cameras
  'nap.dgt.es', // Spain: DGT cameras through the National Access Point
  'etraffic.dgt.es',
  'webcams.nyctmc.org', // New York City DOT
  'data.wsdot.wa.gov', // Washington State DOT
  'images.wsdot.wa.gov',
  'services.arcgis.com', // Iowa DOT open data (one fixed layer)
  'atmsqf.iowadot.gov',
  'gagnaveita.vegagerdin.is', // Iceland, Vegagerðin
  'www.vegagerdin.is',
  'ckan0.cf.opendata.inter.prod-toronto.ca', // City of Toronto open data
  'opendata.toronto.ca',
  'trafficnz.info', // NZ Transport Agency Waka Kotahi
  'tmc.deldot.gov', // Delaware DOT, live video only
  'video.deldot.gov',
  'eismoinfo.lt', // Lithuania, Via Lietuva
  'datahub.austintexas.gov', // City of Austin open data
  'cctv.austinmobility.io',
  'data.calgary.ca', // City of Calgary open data
  'trafficcam.calgary.ca',
  'web.seattle.gov', // Seattle DOT
  'www.seattle.gov',
  'tripcheck.com', // Oregon DOT TripCheck
  'chart.maryland.gov', // Maryland CHART, live video only
  ...['strmr1', 'strmr2', 'strmr3', 'strmr4', 'strmr5', 'strmr6', 'strmr7', 'strmr8', 'strmr9', 'strmr10', 'strmr11', 'strmr12'].map((h) => `${h}.sha.maryland.gov`),
  // 511 developer APIs (with the operator's own key) and their public camera pictures
  '511on.ca',
  '511.alberta.ca',
  '511.alaska.gov',
  '511.idaho.gov',
  'api.qldtraffic.qld.gov.au', // Queensland TMR, with the operator's own key
  'webcams.qldtraffic.qld.gov.au',
  'data.qldtraffic.qld.gov.au',
  'qldtraffic.qld.gov.au',
  'www.qldtraffic.qld.gov.au',
  'api.windy.com', // Windy webcams, only with the operator's key
  'images-webcams.windy.com',
  'imgproxy.windy.com', // Windy's current picture host
  // live satellite imagery: which image is newest
  'gibs.earthdata.nasa.gov',
  'view.eumetsat.int',
]);

// No more than this many upstream requests in flight at once, and no more
// than this many waiting. Past that we answer "busy" instead of queueing,
// so a burst of visitors can never pile up sockets or memory.
const MAX_ACTIVE = 12;
const MAX_WAITING = 48;
let active = 0;
const waiting: (() => void)[] = [];

async function slot(): Promise<() => void> {
  if (active >= MAX_ACTIVE) {
    if (waiting.length >= MAX_WAITING) throw new UpstreamError('server is busy', 'blocked');
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active -= 1;
    waiting.shift()?.();
  };
}

const USER_AGENT = 'marsad/1.0 (+https://github.com/aijacob/marsad)';

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'http' | 'size' | 'type' | 'network' | 'blocked' | 'parse',
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** content-type prefixes that are acceptable, e.g. ['application/json'] */
  accept?: string[];
  /** extra request headers; user-agent and accept cannot be overridden */
  headers?: Record<string, string>;
  /** POST is only used for OAuth token requests */
  method?: 'GET' | 'POST';
  body?: string;
}

export async function fetchBytes(
  target: string,
  { timeoutMs = 12_000, maxBytes = 4 * 1024 * 1024, accept, headers, method = 'GET', body }: FetchOptions = {},
): Promise<{ bytes: Uint8Array; contentType: string; lastModified?: number }> {
  const url = new URL(target);
  if (url.protocol !== 'https:' || !UPSTREAM_HOSTS.has(url.hostname) || url.username || url.password) {
    throw new UpstreamError(`refused host ${url.hostname}`, 'blocked');
  }
  const release = await slot();
  try {
    return await read(url, timeoutMs, maxBytes, accept, { headers, method, body });
  } finally {
    release();
  }
}

async function read(
  url: URL,
  timeoutMs: number,
  maxBytes: number,
  accept: string[] | undefined,
  extra: Pick<FetchOptions, 'headers' | 'method' | 'body'> = {},
): Promise<{ bytes: Uint8Array; contentType: string; lastModified?: number }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: extra.method ?? 'GET',
      body: extra.body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { ...extra.headers, 'user-agent': USER_AGENT, accept: accept?.join(', ') ?? '*/*' },
    });
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new UpstreamError(`timed out after ${timeoutMs / 1000}s`, 'timeout');
    }
    throw new UpstreamError('could not connect', 'network');
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(`answered ${res.status}`, 'http');
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (accept && !accept.some((a) => contentType.startsWith(a))) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError(`unexpected content type`, 'type');
  }

  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new UpstreamError('response too large', 'size');
  }

  // Read with a running cap; content-length can lie or be absent.
  const reader = res.body?.getReader();
  if (!reader) throw new UpstreamError('empty response', 'http');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let next: Awaited<ReturnType<typeof reader.read>>;
    try {
      next = await reader.read();
    } catch {
      throw new UpstreamError('connection dropped', 'network');
    }
    if (next.done) break;
    total += next.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new UpstreamError('response too large', 'size');
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  const modified = Date.parse(res.headers.get('last-modified') ?? '');
  return { bytes, contentType, lastModified: Number.isFinite(modified) ? modified : undefined };
}

export async function fetchJson(target: string, opts: FetchOptions = {}): Promise<unknown> {
  const { bytes } = await fetchBytes(target, {
    accept: ['application/json', 'application/geo+json', 'text/json', 'application/vnd.geo+json'],
    ...opts,
  });
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new UpstreamError('invalid JSON', 'parse');
  }
}

export async function fetchText(target: string, opts: FetchOptions = {}): Promise<string> {
  const { bytes } = await fetchBytes(target, opts);
  return new TextDecoder().decode(bytes);
}
