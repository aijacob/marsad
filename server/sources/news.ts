import { createHash } from 'node:crypto';
import type { NewsItem, NewsTopic } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon } from '../sanitize.js';
import { fetchBytes, fetchText, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { unzipSingle } from '../unzip.js';

// World news from the GDELT Project, which reads news sites in more than a
// hundred languages and publishes what it found every 15 minutes, with the
// places each article mentions. Two feeds: English-language outlets, and
// everything else (Arabic, Russian, Chinese, Spanish and many more), which
// GDELT machine-translates to find places but whose headlines stay in the
// original language.
//
// Marsad does not choose outlets or filter by viewpoint. Every headline is
// shown as published, with its source, and labelled as a news report that
// Marsad has not checked. The only things removed are broken records,
// duplicates, and markup.

const BASE = 'https://data.gdeltproject.org/gdeltv2/';
const FEEDS = [
  { list: `${BASE}lastupdate.txt`, kind: 'gkg' as const, translated: false },
  { list: `${BASE}lastupdate-translation.txt`, kind: 'translation.gkg' as const, translated: true },
];

const WINDOW = 4 * 3600_000;
// Room for both feeds: translated files arrive later, so they would lose a
// plain newest-first cut to English every time.
const MAX_ENGLISH = 1200;
const MAX_OTHER = 800;
const MAX_PER_DOMAIN = 25;
const STEP = 15 * 60_000;

// --- parsing -------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 31 && code < 0x110000 && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Article links: plain http(s) on a real domain name, nothing else. */
export function articleUrl(raw: string): URL | null {
  if (raw.length > 600) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return null;
  // Readers are sent over an encrypted connection: nearly every outlet serves
  // https today, and the rare one that does not is better missed than read in
  // the clear.
  if (u.protocol === 'http:') {
    u.protocol = 'https:';
    if (u.port === '80') u.port = '';
  }
  return u;
}

const TOPICS: [NewsTopic, RegExp][] = [
  ['disaster', /(^|;)(NATURAL_DISASTER|MANMADE_DISASTER_(?!IMPLIED))/],
  ['conflict', /(^|;)(ARMEDCONFLICT|MILITARY|KILL|TERROR|WMD|REBELLION|WB_2433_CONFLICT|SECURITY_SERVICES|BLOCKADE|SIEGE)/],
  ['protest', /(^|;)(PROTEST|STRIKE|DEMONSTRAT)/],
  ['crime', /(^|;)(CRIME|ARREST|KIDNAP|CORRUPTION|TRAFFICKING|DRUG_TRADE)/],
  ['health', /(^|;)(GENERAL_HEALTH|HEALTH_PANDEMIC|MEDICAL|DISEASE|TAX_DISEASE|EPIDEMIC)/],
  ['politics', /(^|;)(ELECTION|LEGISLATION|GENERAL_GOVERNMENT|LEADER|DEMOCRACY|CONSTITUTIONAL|SOVEREIGNTY|DIPLOMACY)/],
  ['economy', /(^|;)(ECON_|WB_[0-9]+_(FINANCE|TRADE|MACRO)|TAX_ECON)/],
];

export function topicOf(themes: string): NewsTopic {
  for (const [t, re] of TOPICS) if (re.test(themes)) return t;
  return 'other';
}

interface Loc {
  type: number;
  name: string;
  lat: number;
  lon: number;
  offset: number;
}

/** The most specific place, first mentioned. Cities beat regions beat countries. */
export function primaryLocation(v2: string): Loc | null {
  let best: Loc | null = null;
  const rank = (t: number) => (t === 3 || t === 4 ? 3 : t === 2 || t === 5 ? 2 : t === 1 ? 1 : 0);
  for (const part of v2.split(';').slice(0, 200)) {
    if (!part) continue;
    const f = part.split('#');
    const type = Number(f[0]);
    const lat = finite(f[5]);
    const lon = finite(f[6]);
    const offset = Number(f[8] ?? 1e9);
    if (!rank(type) || !isLat(lat) || !isLon(lon) || (Math.abs(lat) < 0.01 && Math.abs(lon) < 0.01)) continue;
    const loc = { type, name: f[1] ?? '', lat, lon, offset: Number.isFinite(offset) ? offset : 1e9 };
    if (!best || rank(type) > rank(best.type) || (rank(type) === rank(best.type) && loc.offset < best.offset)) best = loc;
  }
  return best;
}

function gdeltTime(s: string): number {
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Number.NaN;
}

export function parseGkg(text: string, now = Date.now(), translated = false): Loaded<NewsItem> {
  const out: NewsItem[] = [];
  let rejected = 0;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line) continue;
    const f = line.split('\t');
    if (f.length < 27) {
      rejected += 1;
      continue;
    }
    // Web articles only (collection 1).
    if (f[2] !== '1') continue;
    const time = gdeltTime(f[1]);
    const url = articleUrl(f[4]);
    const titleRaw = f[26].match(/<PAGE_TITLE>([\s\S]*?)<\/PAGE_TITLE>/)?.[1];
    const title = cleanText(titleRaw ? decodeEntities(titleRaw) : undefined, 220);
    if (!url || !title || title.length < 12 || !Number.isFinite(time) || time > now + 15 * 60_000 || time < now - 24 * 3600_000) {
      rejected += 1;
      continue;
    }
    const lang = translated ? (f[25].match(/srclc:([a-z]{3})/)?.[1] ?? 'und') : 'eng';
    const loc = primaryLocation(f[10]);
    const domain = (cleanText(f[3], 80) ?? url.hostname).toLowerCase();
    out.push({
      id: createHash('sha256').update(url.href).digest('base64url').slice(0, 16),
      title,
      url: url.href,
      domain,
      lang,
      time,
      topic: topicOf(`${f[7]};${f[8]}`),
      ...(loc
        ? {
            place: cleanText(loc.name, 100),
            lat: Math.round(loc.lat * 1e4) / 1e4,
            lon: Math.round(loc.lon * 1e4) / 1e4,
            precision: loc.type === 1 ? ('country' as const) : loc.type === 3 || loc.type === 4 ? ('city' as const) : ('region' as const),
          }
        : {}),
    });
  }
  return { items: out, rejected };
}

// --- fetching ------------------------------------------------------------------

/** Reads a lastupdate file: "<size> <md5> <url>" per line. */
export function latestFile(listing: string, kind: 'gkg' | 'translation.gkg'): { url: string; md5: string; size: number; stamp: string } | null {
  for (const line of listing.split('\n')) {
    const m = line.trim().match(/^(\d{1,9}) ([0-9a-f]{32}) https?:\/\/data\.gdeltproject\.org\/gdeltv2\/(\d{14})\.([a-z.]+)\.csv\.zip$/i);
    if (m && m[4].toLowerCase() === kind) return { size: Number(m[1]), md5: m[2], stamp: m[3], url: `${BASE}${m[3]}.${kind}.csv.zip` };
  }
  return null;
}

function previousStamp(stamp: string, steps: number): string {
  const t = gdeltTime(stamp) - steps * STEP;
  return new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

async function download(url: string, md5?: string, size?: number): Promise<string> {
  const { bytes } = await fetchBytes(url, {
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 60_000,
    accept: ['application/zip', 'application/x-zip', 'application/x-zip-compressed', 'application/octet-stream'],
  });
  if (size !== undefined && bytes.byteLength !== size) throw new UpstreamError('file size does not match its listing', 'parse');
  if (md5 && createHash('md5').update(bytes).digest('hex') !== md5) throw new UpstreamError('file checksum does not match', 'parse');
  return unzipSingle(bytes, 120 * 1024 * 1024).toString('utf8');
}

const seen = new Map<string, NewsItem>();
const loadedStamps = new Set<string>();

function merge(items: NewsItem[], now: number): NewsItem[] {
  for (const it of items) if (!seen.has(it.id)) seen.set(it.id, it);
  for (const [id, it] of seen) if (it.time < now - WINDOW) seen.delete(id);
  // Same headline from syndication sites counts once; no single site floods the list.
  const titles = new Set<string>();
  const perDomain = new Map<string, number>();
  const out: NewsItem[] = [];
  let english = 0;
  let other = 0;
  for (const it of [...seen.values()].sort((a, b) => b.time - a.time)) {
    const key = it.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const n = perDomain.get(it.domain) ?? 0;
    if (titles.has(key) || n >= MAX_PER_DOMAIN) continue;
    const isEnglish = it.lang === 'eng';
    if (isEnglish ? english >= MAX_ENGLISH : other >= MAX_OTHER) continue;
    if (isEnglish) english += 1;
    else other += 1;
    titles.add(key);
    perDomain.set(it.domain, n + 1);
    out.push(it);
  }
  return out;
}

/** For tests. */
export function _resetNews(): void {
  seen.clear();
  loadedStamps.clear();
}

export const news: SourceDef<NewsItem> = {
  id: 'news',
  name: 'World news',
  publisher: 'The GDELT Project',
  every: 15 * 60_000,
  staleAfter: 60 * 60_000,
  load: async () => {
    const now = Date.now();
    let rejected = 0;
    let ok = 0;
    for (const feed of FEEDS) {
      try {
        const file = latestFile(await fetchText(feed.list, { maxBytes: 4096, accept: ['text/plain'] }), feed.kind);
        if (!file) throw new UpstreamError('no file in listing', 'parse');
        // English files appear on time. Translated files run an hour or more
        // behind their listing, so look back further for those. The first run
        // fills the last hour so the map is not empty.
        const back = feed.translated ? 8 : loadedStamps.size === 0 ? 3 : 1;
        const budget = feed.translated ? (loadedStamps.size === 0 ? 4 : 2) : 4;
        let loadedHere = 0;
        for (let i = 0; i <= back && loadedHere < budget; i++) {
          const stamp = previousStamp(file.stamp, i);
          const key = `${feed.kind}:${stamp}`;
          if (loadedStamps.has(key)) continue;
          const isLatest = i === 0;
          try {
            const text = await download(`${BASE}${stamp}.${feed.kind}.csv.zip`, isLatest ? file.md5 : undefined, isLatest ? file.size : undefined);
            const r = parseGkg(text, now, feed.translated);
            rejected += r.rejected;
            merge(r.items, now);
            loadedStamps.add(key);
            loadedHere += 1;
            ok += 1;
          } catch (err) {
            // A file not published yet is normal; a bad latest English file is not.
            if (isLatest && !feed.translated) throw err;
            if (!(err instanceof UpstreamError)) throw err;
          }
        }
      } catch (err) {
        if (!(err instanceof UpstreamError)) throw err;
      }
    }
    if (ok === 0 && seen.size === 0) throw new UpstreamError('GDELT files unavailable', 'network');
    if (loadedStamps.size > 64) {
      const keep = [...loadedStamps].slice(-32);
      loadedStamps.clear();
      for (const k of keep) loadedStamps.add(k);
    }
    return { items: merge([], now), rejected };
  },
};
