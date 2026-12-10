import { XMLParser } from 'fast-xml-parser';
import type { GeoEvent, Severity } from '../../shared/types.js';
import { cleanText, finite, isLat, isLon, safeId, safeLink } from '../sanitize.js';
import { fetchText, UpstreamError } from '../upstream.js';
import type { Loaded, SourceDef } from '../store.js';
import { dedupe, nullIsland, plausibleTime } from '../validate.js';

// GDACS, the UN and European Commission's disaster alert system. Its RSS
// feed carries an alert level for every event based on expected impact on
// people, which is what makes it worth showing next to the raw science feeds.
const FEED = 'https://www.gdacs.org/xml/rss.xml';

const KIND: Record<string, string> = {
  EQ: 'earthquake',
  TC: 'cyclone',
  FL: 'flood',
  VO: 'volcano',
  DR: 'drought',
  WF: 'wildfire',
  TS: 'tsunami',
};

// GDACS green means little expected impact on people, so it maps to our
// lowest level; orange and red are the ones worth stopping for.
const LEVEL: Record<string, Severity> = { green: 0, orange: 2, red: 3 };

// Hardened parser settings: no entity expansion beyond the five XML basics,
// attributes ignored, and no tag is ever mapped onto an object prototype.
const parser = new XMLParser({
  ignoreAttributes: true,
  processEntities: true,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  removeNSPrefix: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === 'item',
});

const LABEL: Record<string, string> = {
  EQ: 'Earthquake',
  TC: 'Tropical cyclone',
  FL: 'Flood',
  VO: 'Volcanic eruption',
  DR: 'Drought',
  WF: 'Wildfire',
  TS: 'Tsunami',
};

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
}

/** GDACS titles pack everything into one sentence; rebuild a short one. */
export function alertTitle(type: string, severityText?: string, eventName?: string): string {
  const base = LABEL[type] ?? 'Disaster';
  if (type === 'EQ') {
    const m = severityText?.match(/Magnitude\s+([0-9.]+)/i);
    return m ? `M${Number(m[1]).toFixed(1)} earthquake` : base;
  }
  if (type === 'TC') {
    const kind = severityText?.match(/^(Tropical (?:Storm|Depression)|Typhoon|Hurricane|Cyclone|Super Typhoon)/i)?.[1];
    const name = eventName?.replace(/-\d+$/, '');
    const label = kind ? kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase() : base;
    return name ? `${label} ${titleCase(name)}` : label;
  }
  if (type === 'WF') {
    const ha = severityText?.match(/([0-9][0-9,]*)\s*ha/i)?.[1];
    return ha ? `Wildfire, ${Number(ha.replace(/,/g, '')).toLocaleString('en-US')} ha` : base;
  }
  if (type === 'VO' && eventName) return `${base}, ${titleCase(eventName)}`;
  return base;
}

function usefulDetail(text?: string): string | undefined {
  if (!text || /^0\s/.test(text) || /\bis 0\b(?!\s*\()/.test(text)) return undefined;
  return text;
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return undefined;
}

export function parseAlerts(xml: string, now = Date.now()): Loaded<GeoEvent> {
  if (xml.length > 6 * 1024 * 1024 || /<!ENTITY/i.test(xml)) {
    throw new UpstreamError('refused suspicious feed', 'parse');
  }
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch {
    throw new UpstreamError('invalid XML', 'parse');
  }
  const items = (doc as { rss?: { channel?: { item?: unknown[] } } })?.rss?.channel?.item;
  if (!Array.isArray(items)) throw new UpstreamError('unexpected feed shape', 'parse');

  const out: GeoEvent[] = [];
  let rejected = 0;
  for (const raw of items.slice(0, 1_000)) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as Record<string, unknown>;
    if (str(it['gdacs:iscurrent']) === 'false') continue;

    const type = str(it['gdacs:eventtype'])?.toUpperCase() ?? '';
    const eventId = safeId(str(it['gdacs:eventid']));
    const level = str(it['gdacs:alertlevel'])?.toLowerCase() ?? '';
    const point = it['geo:Point'] as Record<string, unknown> | undefined;
    const lat = finite(str(point?.['geo:lat']));
    const lon = finite(str(point?.['geo:long']));
    const title = cleanText(
      alertTitle(type, str(it['gdacs:severity']), str(it['gdacs:eventname'])),
      120,
    );
    const time = Date.parse(str(it['gdacs:fromdate']) ?? str(it.pubDate) ?? '');
    if (
      !eventId ||
      !title ||
      !isLat(lat) ||
      !isLon(lon) ||
      nullIsland(lat, lon) ||
      !plausibleTime(time, now, 400 * 24 * 3600_000)
    ) {
      rejected += 1;
      continue;
    }

    out.push({
      id: `gdacs:${type}${eventId}`,
      layer: 'alerts',
      kind: KIND[type] ?? 'other',
      title,
      place: cleanText(str(it['gdacs:country']), 80),
      detail: usefulDetail(cleanText(str(it['gdacs:population']), 160)),
      lat,
      lon,
      time,
      severity: LEVEL[level] ?? 0,
      link: safeLink(str(it.link)),
      source: 'gdacs',
      verification: 'official',
      verificationNote: 'Issued by GDACS, the UN and European Commission alert system',
    });
  }
  return { items: dedupe(out).sort((a, b) => b.severity - a.severity || b.time - a.time), rejected };
}

export const disasterAlerts: SourceDef<GeoEvent> = {
  id: 'gdacs',
  name: 'Disaster alerts',
  publisher: 'GDACS (UN and European Commission)',
  every: 10 * 60_000,
  staleAfter: 45 * 60_000,
  load: async () =>
    parseAlerts(
      await fetchText(FEED, {
        maxBytes: 6 * 1024 * 1024,
        timeoutMs: 25_000,
        accept: ['application/rss+xml', 'application/xml', 'text/xml'],
      }),
    ),
};
