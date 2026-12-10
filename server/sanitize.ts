// Upstream data is untrusted. Everything that reaches the browser passes
// through these helpers first: text is flattened and capped, numbers are
// range-checked, and links are only kept when they point at a publisher we
// already know.

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const TAGS = /<[^>]*>/g;

export function cleanText(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const out = value
    .replace(TAGS, ' ')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!out) return undefined;
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

export function isLat(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= -90 && n <= 90;
}

export function isLon(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= -180 && n <= 180;
}

export function finite(n: unknown, min = -Infinity, max = Infinity): number | undefined {
  const v = typeof n === 'string' ? Number(n) : n;
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (v < min || v > max) return undefined;
  return v;
}

/** Hosts we are willing to link out to. Anything else is dropped. */
const LINK_HOSTS = new Set([
  'earthquake.usgs.gov',
  'eonet.gsfc.nasa.gov',
  'www.gdacs.org',
  'gdacs.org',
  'www.nhc.noaa.gov',
  'www.metoc.navy.mil',
  'inciweb.wildfire.gov',
  'firms.modaps.eosdis.nasa.gov',
  'volcano.si.edu',
  'www.ssec.wisc.edu',
  'www.jma.go.jp',
  'reliefweb.int',
  'api.weather.gov',
  'www.tsunami.gov',
]);

export function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:') return undefined;
  if (url.username || url.password || url.port) return undefined;
  if (!LINK_HOSTS.has(url.hostname)) return undefined;
  return url.toString();
}

/** A short identifier safe to use as a key and in a URL path. */
export function safeId(value: unknown, max = 64): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const s = String(value);
  if (s.length === 0 || s.length > max) return undefined;
  return /^[A-Za-z0-9._:-]+$/.test(s) ? s : undefined;
}
