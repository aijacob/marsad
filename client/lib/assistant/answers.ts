import type { GeoEvent, NewsItem, Satellite, Ship, SourceHealth, SpaceWeather } from '../../../shared/types';
import { ago, int, kpLabel } from '../format';
import { currentLang, t, tn, tNote, tTitle } from '../i18n';
import { positionAt } from '../orbits';
import { PLACES, REGIONS } from '../../places';
import { normArabic } from './intents';

// Spoken and written answers, built only from data already on screen.
// Every number in a reply comes from a report the person could click on;
// the assistant never estimates, rounds up or fills gaps.

const DAY = 24 * 3600_000;

export interface Knowledge {
  events: GeoEvent[];
  satellites: Satellite[];
  ships?: Ship[];
  news?: NewsItem[];
  sources: SourceHealth[];
  space?: SpaceWeather;
  areaAlerts: number;
  heldBack: number;
  now: number;
}

const list = (items: string[]) => items.join(currentLang() === 'ar' ? '، ' : ', ');

function where(e: GeoEvent) {
  if (!e.place) return '';
  if (currentLang() === 'ar') return ` ${t('in')} ${e.place}`;
  return ` ${e.place.startsWith('near') || /^\d/.test(e.place) ? '' : 'in '}${e.place}`;
}

export function briefing(k: Knowledge): string {
  const day = k.events.filter((e) => k.now - e.time < DAY);
  const quakes = day.filter((e) => e.layer === 'earthquakes');
  const strong = quakes.filter((e) => (e.magnitude ?? 0) >= 5).sort((a, b) => (b.magnitude ?? 0) - (a.magnitude ?? 0));
  const storms = k.events.filter((e) => e.layer === 'events' && e.kind === 'storm');
  const serious = k.events.filter((e) => e.layer === 'alerts' && e.severity >= 2);
  const warnings = k.events.filter((e) => e.layer === 'weather');
  const waves = k.events.filter((e) => e.layer === 'tsunami' && e.severity >= 2);
  const down = k.sources.filter((s) => s.state === 'down' && s.id !== 'adsb');

  const parts: string[] = [];
  parts.push(
    tn(
      quakes.length,
      'In the last 24 hours there was {n} confirmed earthquake of magnitude 2.5 or more.',
      'In the last 24 hours there were {n} confirmed earthquakes of magnitude 2.5 or more.',
    ),
  );
  if (strong.length) {
    const top = strong[0];
    parts.push(t('The strongest was magnitude {m}{where}, {ago}.', { m: top.magnitude?.toFixed(1) ?? '', where: where(top), ago: ago(top.time, k.now) }));
  }
  if (waves.length) {
    parts.push(
      tn(waves.length, '{n} tsunami warning or advisory is in force: {list}.', '{n} tsunami warnings or advisories are in force: {list}.', {
        list: list(waves.slice(0, 3).map((w) => `${tTitle(w.title)}${w.place ? `, ${w.place}` : ''}`)),
      }),
    );
  } else {
    parts.push(t('No tsunami warnings are in force from the NOAA centres.'));
  }
  if (storms.length) {
    parts.push(
      tn(storms.length, '{n} tropical storm is active: {list}.', '{n} tropical storms are active: {list}.', {
        list: list(storms.slice(0, 3).map((s) => s.title.replace(/^Tropical (Cyclone|Storm) /i, ''))),
      }),
    );
  }
  if (serious.length) parts.push(tn(serious.length, 'GDACS has {n} orange or red alert out.', 'GDACS has {n} orange or red alerts out.'));
  else parts.push(t('There are no orange or red disaster alerts.'));
  if (warnings.length) parts.push(tn(warnings.length, 'The US Weather Service has {n} severe warning in force.', 'The US Weather Service has {n} severe warnings in force.'));
  if (k.space) parts.push(t('Space weather is {level}, Kp {kp}.', { level: kpLabel(k.space.kp).toLowerCase(), kp: k.space.kp.toFixed(0) }));
  if (k.areaAlerts) parts.push(tn(k.areaAlerts, '{n} new event in your watch areas.', '{n} new events in your watch areas.'));
  if (k.heldBack) parts.push(tn(k.heldBack, '{n} preliminary report is held back until confirmed.', '{n} preliminary reports are held back until confirmed.'));
  if (down.length) parts.push(t('Not answering right now: {list}.', { list: list(down.map((s) => t(s.name).toLowerCase())) }));
  else parts.push(t('All feeds are reporting.'));
  return parts.join(' ');
}

export function biggest(k: Knowledge, layer: 'earthquakes' | 'any'): { text: string; event?: GeoEvent } {
  const day = k.events.filter((e) => k.now - e.time < DAY && (layer === 'any' || e.layer === 'earthquakes'));
  if (!day.length) return { text: t('Nothing confirmed in the last 24 hours.') };
  const top =
    layer === 'earthquakes'
      ? [...day].sort((a, b) => (b.magnitude ?? 0) - (a.magnitude ?? 0))[0]
      : [...day].sort((a, b) => b.severity - a.severity || (b.magnitude ?? 0) - (a.magnitude ?? 0) || b.time - a.time)[0];
  return { text: `${tTitle(top.title)}${where(top)}, ${ago(top.time, k.now)}. ${tNote(top.verificationNote)}.`, event: top };
}

function km(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function near(k: Knowledge, lat: number, lon: number, label: string, layer: 'earthquakes' | 'any', radiusKm = 500) {
  const hits = k.events
    .filter((e) => (layer === 'any' || e.layer === 'earthquakes') && k.now - e.time < 7 * DAY)
    .map((e) => ({ e, d: km(lat, lon, e.lat, e.lon) }))
    .filter((x) => x.d <= radiusKm)
    .sort((a, b) => a.d - b.d);
  if (!hits.length) return { text: t('Nothing confirmed within {r} kilometres of {place} in the past week.', { r: radiusKm, place: label }), events: [] };
  const first = hits[0];
  return {
    text: tn(
      hits.length,
      '{n} report within {r} kilometres of {place} this week. Closest: {title}, {d} kilometres away, {ago}.',
      '{n} reports within {r} kilometres of {place} this week. Closest: {title}, {d} kilometres away, {ago}.',
      { r: radiusKm, place: label, title: tTitle(first.e.title), d: Math.round(first.d), ago: ago(first.e.time, k.now) },
    ),
    events: hits.map((h) => h.e),
  };
}

const norm = (s: string) => normArabic(s.toLowerCase()).replace(/^(the|ال)\s*/, '').trim();

export function findPlace(name: string): { lon: number; lat: number; zoom?: number; box?: [number, number, number, number]; label: string } | null {
  const raw = name.toLowerCase().replace(/^the\s+/, '').trim();
  const n = norm(raw);
  const ar = currentLang() === 'ar';
  const names = (x: { name: string; ar?: string }) => [norm(x.name), ...(x.ar ? [norm(x.ar), normArabic(x.ar)] : [])];
  const label = (x: { name: string; ar?: string }) => (ar && x.ar ? x.ar : x.name);
  const p =
    PLACES.find((x) => names(x).includes(n) || names(x).includes(normArabic(raw))) ??
    PLACES.find((x) => names(x).some((v) => v.startsWith(n)) && n.length >= 3);
  if (p) return { lon: p.lon, lat: p.lat, zoom: p.zoom, label: label(p) };
  const r =
    REGIONS.find((x) => names(x).includes(n)) ?? REGIONS.find((x) => names(x).some((v) => v.includes(n)) && n.length >= 4);
  if (r) return { lon: (r.box[0] + r.box[2]) / 2, lat: (r.box[1] + r.box[3]) / 2, box: r.box, label: label(r) };
  return null;
}

const SAT_ALIASES: [RegExp, string][] = [
  [/\b(iss|international space station|space station|station)\b|محطه الفضاء|الفضاء الدوليه|^المحطه$/, '25544'],
  [/\btiangong|chinese station\b|تيانغونغ|المحطه الصينيه/, '48274'],
  [/\bhubble|telescope\b|هابل|التلسكوب/, '20580'],
];

export function findSatellite(name: string, sats: Satellite[]): Satellite | null {
  const n = normArabic(name.toLowerCase());
  for (const [re, id] of SAT_ALIASES) if (re.test(n)) return sats.find((s) => s.id === id) ?? null;
  return sats.find((s) => s.name.toLowerCase() === n) ?? sats.find((s) => s.name.toLowerCase().includes(n) && n.length >= 3) ?? null;
}

export function satelliteNow(s: Satellite, now: Date): string {
  const p = positionAt(s, now);
  if (!p) return t('I cannot work out where {name} is from its current orbital elements.', { name: s.name });
  return t('{name} is {alt} kilometres up, at {lat} degrees {ns}, {lon} degrees {ew}, moving at {speed} kilometres an hour.', {
    name: s.name,
    alt: Math.round(p.altKm),
    lat: Math.abs(p.lat).toFixed(1),
    ns: p.lat >= 0 ? t('north') : t('south'),
    lon: Math.abs(p.lon).toFixed(1),
    ew: p.lon >= 0 ? t('east') : t('west'),
    speed: int(Math.round(p.speedKmh)),
  });
}

/** Read out the newest few headlines, each with the outlet that published it. */
export function headlines(items: NewsItem[], what?: string): string {
  if (!items.length) return what ? t('No headlines about {q} in the last few hours.', { q: what }) : t('No headlines have arrived yet.');
  const top = items.slice(0, 3).map((n) => `${n.title} (${n.domain})`);
  const lead = what
    ? tn(items.length, '{n} headline about {q}.', '{n} headlines about {q}. Newest:', { q: what })
    : t('Newest headlines:');
  return `${lead} ${top.join(currentLang() === 'ar' ? '؛ ' : '; ')}.`;
}

export function newsNear(items: NewsItem[], lat: number, lon: number, radiusKm = 600): NewsItem[] {
  return items.filter((n) => n.lat !== undefined && n.lon !== undefined && km(lat, lon, n.lat, n.lon) <= radiusKm);
}

export function help(): string {
  return t(
    'Try: give me a briefing. Fly to Dubai. Show ships. Cameras in London. Open the camera wall. Track the space station. Biggest earthquake today. Anything near me. Switch to ember style. Just the map. Replay the last day. Space weather. Speak Arabic.',
  );
}
