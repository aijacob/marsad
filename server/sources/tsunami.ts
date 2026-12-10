import { XMLParser } from 'fast-xml-parser';
import type { GeoEvent, Severity } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon, safeId, safeLink } from '../sanitize.js';
import { fetchText, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { dedupe, nullIsland, plausibleTime } from '../validate.js';

// NOAA's two tsunami warning centres. Palmer (PAAQ) covers the US and
// Canadian coasts; Honolulu (PHEB) covers Hawaii, the Pacific basin and the
// Caribbean. Each Atom feed carries the latest bulletin for every event,
// including "no threat" statements, which are worth showing too: after a big
// quake near a coast, "no tsunami" is the news people are looking for.
const FEEDS = [
  { url: 'https://www.tsunami.gov/events/xml/PAAQAtom.xml', centre: 'National Tsunami Warning Center' },
  { url: 'https://www.tsunami.gov/events/xml/PHEBAtom.xml', centre: 'Pacific Tsunami Warning Center' },
] as const;

/** How long each kind of bulletin stays on the map after it was issued. */
const KEEP: Record<string, number> = {
  warning: 24 * 3600_000,
  threat: 24 * 3600_000,
  advisory: 24 * 3600_000,
  watch: 24 * 3600_000,
  information: 3 * 24 * 3600_000,
};

const SEVERITY: Record<string, Severity> = {
  warning: 3,
  threat: 3,
  advisory: 2,
  watch: 2,
  information: 0,
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: true,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  // The summary is XHTML; keep it as raw text and read it with patterns.
  stopNodes: ['feed.entry.summary'],
  isArray: (name) => name === 'entry' || name === 'link',
});

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object' && '#text' in v) return str((v as { '#text': unknown })['#text']);
  return undefined;
}

/** "CHIAPAS  MEXICO" → "Chiapas Mexico"; mixed case is left alone. */
function tidyPlace(s?: string): string | undefined {
  if (!s) return undefined;
  const one = s.replace(/\s+/g, ' ').trim();
  if (one !== one.toUpperCase()) return one;
  return one.toLowerCase().replace(/(^|[\s,.(-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

/** Flatten the XHTML summary into lines of plain text. */
function summaryLines(raw: string): string[] {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p)>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function field(lines: string[], name: string): string | undefined {
  const re = new RegExp(`^${name}:\\s*(.*)$`, 'i');
  for (const l of lines) {
    const m = l.match(re);
    if (m) return m[1].trim();
  }
  return undefined;
}

export function tsunamiTitle(category: string, noThreat: boolean): string {
  if (category === 'information') return noThreat ? 'No tsunami threat' : 'Tsunami information';
  return `Tsunami ${category}`;
}

export function parseTsunami(xml: string, centre: string, now = Date.now()): Loaded<GeoEvent> {
  if (xml.length > 2 * 1024 * 1024 || /<!ENTITY/i.test(xml)) {
    throw new UpstreamError('refused suspicious feed', 'parse');
  }
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch {
    throw new UpstreamError('invalid XML', 'parse');
  }
  const feed = (doc as { feed?: { entry?: unknown[] } })?.feed;
  if (!feed || typeof feed !== 'object') throw new UpstreamError('unexpected feed shape', 'parse');
  const entries = Array.isArray(feed.entry) ? feed.entry : [];

  const out: GeoEvent[] = [];
  let rejected = 0;
  for (const raw of entries.slice(0, 200)) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const lines = summaryLines(str(e.summary) ?? '');
    const category = field(lines, 'Category')?.toLowerCase().split(/\s+/)[0] ?? '';
    // Cancellations end an earlier bulletin; there is nothing left to show.
    if (category === 'cancellation' || category === 'cancel') continue;

    const lat = finite(str(e['geo:lat']));
    const lon = finite(str(e['geo:long']));
    const time = Date.parse(str(e.updated) ?? '');
    const links = (Array.isArray(e.link) ? e.link : []) as Record<string, unknown>[];
    // Prefer the plain-text bulletin people can read; the CAP XML also works for the id.
    const hrefs = links
      .map((l) => str(l['@_href']))
      .filter((h): h is string => !!h && /\/events\/[A-Z]{4}\/\d{4}\/\d{2}\/\d{2}\//.test(h));
    const bulletin = hrefs.find((h) => h.endsWith('.txt')) ?? hrefs[0];
    // The event part of the bulletin path stays the same across numbered
    // updates, so a new bulletin replaces the old one instead of piling up.
    const path = bulletin?.match(/\/events\/([A-Z]{4})\/(\d{4})\/(\d{2})\/(\d{2})\/([A-Za-z0-9]+)\//);
    const id = path ? safeId(`${path[1]}-${path[2]}${path[3]}${path[4]}-${path[5]}`) : undefined;
    const keep = KEEP[category];
    const magText = field(lines, 'Preliminary Magnitude');
    const magnitude = finite(magText?.match(/^([0-9]+(?:\.[0-9]+)?)/)?.[1], 0, 10);
    const note = cleanText(field(lines, 'Note')?.replace(/^\*\s*/, ''), 200);
    const noThreat = /\bno (tsunami )?(danger|threat)\b/i.test(note ?? '') || /\bno tsunami\b/i.test(note ?? '');
    const place = cleanText(tidyPlace(str(e.title)), 100);

    if (
      !id ||
      keep === undefined ||
      !isLat(lat) ||
      !isLon(lon) ||
      nullIsland(lat, lon) ||
      !plausibleTime(time, now, keep)
    ) {
      // Old bulletins aging out is normal, not a validation failure.
      if (!(keep !== undefined && Number.isFinite(time) && time < now - keep)) rejected += 1;
      continue;
    }

    out.push({
      id: `tsunami:${id}`,
      layer: 'tsunami',
      kind: 'tsunami',
      title: magnitude !== undefined ? `${tsunamiTitle(category, noThreat)}, M${magnitude.toFixed(1)}` : tsunamiTitle(category, noThreat),
      place,
      detail: note,
      lat,
      lon,
      time,
      severity: SEVERITY[category] ?? 0,
      magnitude,
      unit: magnitude !== undefined ? 'M' : undefined,
      link: safeLink(bulletin),
      source: 'tsunami',
      verification: 'official',
      verificationNote: `Bulletin from NOAA's ${centre}`,
    });
  }
  return { items: out, rejected };
}

export const tsunamiBulletins: SourceDef<GeoEvent> = {
  id: 'tsunami',
  name: 'Tsunami warnings',
  publisher: 'NOAA Tsunami Warning Centers',
  every: 2 * 60_000,
  staleAfter: 20 * 60_000,
  load: async () => {
    const now = Date.now();
    const results = await Promise.allSettled(
      FEEDS.map(async (f) =>
        parseTsunami(
          await fetchText(f.url, {
            maxBytes: 2 * 1024 * 1024,
            timeoutMs: 20_000,
            accept: ['application/atom+xml', 'application/xml', 'text/xml'],
          }),
          f.centre,
          now,
        ),
      ),
    );
    const ok = results.filter((r): r is PromiseFulfilledResult<Loaded<GeoEvent>> => r.status === 'fulfilled');
    // One centre down is survivable; both down means we know nothing new.
    if (ok.length === 0) {
      const first = results[0];
      throw first.status === 'rejected' && first.reason instanceof UpstreamError
        ? first.reason
        : new UpstreamError('both tsunami feeds failed', 'network');
    }
    const items = dedupe(ok.flatMap((r) => r.value.items)).sort((a, b) => b.severity - a.severity || b.time - a.time);
    return { items, rejected: ok.reduce((n, r) => n + r.value.rejected, 0) };
  },
};
