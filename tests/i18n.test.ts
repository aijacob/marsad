import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AR } from '../client/lib/i18n-ar';
import { setLang, t, tn, tNote, tTitle } from '../client/lib/i18n';
import { LAYER_INFO } from '../client/components/Layers';
import { SHIP_KIND } from '../client/components/Detail';
import { KIND_LABEL } from '../client/lib/mycams';
import { LOG_LABEL } from '../client/components/ActivityLog';
import { KEY_SOURCES } from '../client/lib/apikeys';
import { ACCENTS } from '../client/lib/settings';
import { SEVERITY_LABEL } from '../client/lib/format';
import { parse } from '../client/lib/assistant/intents';
import { findPlace } from '../client/lib/assistant/answers';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : [];
  });
}

/** Every literal passed to t() or tn() anywhere in the client. */
function usedKeys(): Set<string> {
  const keys = new Set<string>();
  const re = /\b(?:t|tn)\(\s*(?:[^,'"`()]+,\s*)?(['"])((?:\\.|(?!\1).)*)\1(?:\s*,\s*(['"])((?:\\.|(?!\3).)*)\3)?/gs;
  for (const f of files('client')) {
    if (f.endsWith('i18n-ar.ts')) continue;
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(re)) {
      for (const g of [m[2], m[4]]) if (g) keys.add(g.replace(/\\'/g, "'").replace(/\\"/g, '"'));
    }
  }
  return keys;
}

/** Strings that reach t() through tables rather than literals. */
function tableKeys(): string[] {
  const tables = [
    ...LAYER_INFO.flatMap((l) => [l.name, l.group, ...(l.hint ? [l.hint] : [])]),
    ...Object.values(SHIP_KIND),
    ...Object.values(KIND_LABEL),
    ...Object.values(LOG_LABEL),
    ...KEY_SOURCES.flatMap((k) => [k.what, k.how]),
    ...Object.values(ACCENTS).map((a) => a.label),
    ...SEVERITY_LABEL,
  ];
  // Fixed strings from component tables, kept in step with the source by
  // checking they still appear there.
  const fromSource: [string, string[]][] = [
    ['client/components/Detail.tsx', ['Earthquake', 'Wildfire', 'Storm', 'Tropical cyclone', 'Volcano', 'Flood', 'Drought', 'Sea and lake ice', 'Dust and haze', 'Landslide', 'Snow', 'Temperature extreme', 'Tsunami', 'Weather warning', 'Event', 'US Geological Survey', 'NASA EONET', 'GDACS', 'US National Weather Service', 'NOAA Tsunami Warning Centers', 'Reviewed', 'Official', 'Corroborated', 'Curated', 'Preliminary', 'Crewed space station', 'Earth and space science', 'Weather satellite', 'Navigation (GPS, Galileo)', 'Starlink', 'green', 'orange', 'red']],
    ['client/components/Settings.tsx', ['Ops', 'Holo', 'Ember', 'Chart', 'Night', 'City lights from space, glowing coasts', 'Blue Marble imagery under glass', 'Molten coastlines on black', 'Calm and light, for daytime', 'Plain dark map']],
    ['client/components/Feed.tsx', ['All', 'Notable', 'Serious']],
    ['client/components/Areas.tsx', ['Anything', 'Notable and up', 'Serious and up', 'Severe only']],
    ['client/components/Fresh.tsx', ['Live', 'Stale', 'Not answering', 'Waiting for first update']],
    ['client/lib/assistant/speech.ts', ['Microphone access was blocked. Allow it for this site in your browser settings.', 'This browser does not allow speech recognition here.', 'I did not hear anything.', 'No microphone was found.', 'The browser’s speech service could not be reached.', 'Listening stopped.']],
    ['client/lib/crypto.ts', ['Use at least 14 characters. Four or five unrelated words works well.', 'That would not take long enough to guess. Add another word or two.', 'Wrong passphrase, or the file has been changed', 'That is one character repeated.', 'That is too easy to guess.', 'Mix in more different characters.', 'This is not a Marsad backup file', 'This backup uses settings Marsad does not accept']],
    ['client/lib/vault.ts', ['Saving needs a secure (HTTPS) connection, so nothing you set up here will be kept after you close the tab.', 'This browser is blocking local storage, so nothing you set up here will be kept after you close the tab.']],
    ['client/lib/push.ts', ['Notifications were not allowed.', 'Turn alerts on first.']],
    ['server/sources/ships.ts', ['Under way', 'At anchor', 'Not under command', 'Restricted in how it can move', 'Limited by its draught', 'Moored', 'Aground', 'Fishing', 'Under sail']],
    ['server/sources/earthquakes.ts', ['Reviewed by a USGS seismologist', 'Automatic USGS solution, not yet reviewed. Location and magnitude may change']],
    ['server/validate.ts', ['GDACS alert matches an independent USGS solution', 'Automatic USGS solution, matched by a GDACS alert', 'Automatic USGS solution, matched by a NOAA tsunami bulletin', 'Also tracked by NASA EONET', 'Also rated by GDACS']],
    ['server/sources/alerts.ts', ['Issued by GDACS, the UN and European Commission alert system']],
    ['server/sources/events.ts', ['Compiled by NASA from the agency named as its source']],
    ['server/sources/tsunami.ts', ['National Tsunami Warning Center', 'Pacific Tsunami Warning Center']],
    ['server/app.ts', ['That is not a push subscription this server accepts', 'This server has reached its limit of alert subscribers', 'The push service did not accept it']],
  ];
  for (const [file, list] of fromSource) {
    const src = readFileSync(file, 'utf8');
    for (const s of list) expect(src.includes(s), `${s} should still appear in ${file}`).toBe(true);
    tables.push(...list);
  }
  // Source names come from the server.
  for (const f of files('server/sources')) {
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s+name: '([^']+)',$/gm)) tables.push(m[1]);
  }
  return tables;
}

afterEach(() => setLang('en'));

describe('Arabic interface', () => {
  it('has Arabic for every string the interface uses', () => {
    const missing = [...usedKeys(), ...tableKeys()].filter((k) => !(k in AR));
    expect(missing).toEqual([]);
  });

  it('keeps every placeholder in each translation', () => {
    const bad: string[] = [];
    for (const [en, ar] of Object.entries(AR)) {
      const want = [...en.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      const got = [...ar.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      // A singular form may drop {n} ("one report"); nothing else may go missing or appear.
      const extra = got.filter((g) => !want.includes(g));
      const lost = want.filter((w) => !got.includes(w) && w !== 'n');
      if (extra.length || lost.length) bad.push(en);
    }
    expect(bad).toEqual([]);
  });

  it('translates and fills placeholders', () => {
    setLang('ar');
    expect(t('Layers')).toBe('الطبقات');
    expect(t('Going to {place}.', { place: 'دبي' })).toBe('ننتقل إلى دبي.');
    expect(tn(1, '{n} item', '{n} items')).toBe('عنصر واحد');
    expect(tn(4, '{n} item', '{n} items')).toBe('4 عنصر');
    setLang('en');
    expect(t('Going to {place}.', { place: 'Dubai' })).toBe('Going to Dubai.');
  });

  it('translates titles and notes our server builds, and leaves names alone', () => {
    setLang('ar');
    expect(tTitle('M6.2 earthquake')).toBe('زلزال بقوة 6.2');
    expect(tTitle('Tsunami warning, M7.1')).toBe('إنذار تسونامي، زلزال بقوة 7.1');
    expect(tTitle('No tsunami threat, M5.5')).toBe('لا خطر تسونامي، زلزال بقوة 5.5');
    expect(tTitle('Tropical storm Kaani')).toBe('عاصفة استوائية Kaani');
    expect(tTitle('Wildfire, 6,171 ha')).toBe('حريق غابات، 6,171 هكتار');
    expect(tTitle('Some NASA title we do not know')).toBe('Some NASA title we do not know');
    expect(tNote("Bulletin from NOAA's Pacific Tsunami Warning Center")).toContain('مركز المحيط الهادئ');
    expect(tNote('Issued by the US National Weather Service, certainty Likely')).toContain('مرجح');
  });
});

describe('Arabic voice commands', () => {
  const cases: [string, object][] = [
    ['اذهب إلى دبي', { kind: 'goto', place: 'دبي' }],
    ['خذني إلى أبوظبي', { kind: 'goto', place: 'ابوظبي' }],
    ['أعطني ملخصًا', { kind: 'briefing' }],
    ['مرصد، ماذا يحدث؟', { kind: 'briefing' }],
    ['أظهر السفن', { kind: 'layer', layer: 'ships', on: true }],
    ['أخفِ الطائرات', { kind: 'layer', layer: 'aircraft', on: false }],
    ['اعرض تحذيرات تسونامي', { kind: 'layer', layer: 'tsunami', on: true }],
    ['تتبع محطة الفضاء', { kind: 'track' }],
    ['توقف عن التتبع', { kind: 'stopFollow' }],
    ['أكبر زلزال اليوم', { kind: 'biggest', layer: 'earthquakes' }],
    ['هل هناك شيء قربي؟', { kind: 'near', place: 'me' }],
    ['زلازل بالقرب من طوكيو', { kind: 'near', place: 'طوكيو', layer: 'earthquakes' }],
    ['نمط الجمر', { kind: 'style', style: 'ember' }],
    ['الخريطة فقط', { kind: 'labels', on: false }],
    ['أعد تشغيل آخر أسبوع', { kind: 'replay', range: '7d' }],
    ['طقس الفضاء', { kind: 'spaceWeather' }],
    ['العالم كله', { kind: 'world' }],
    ['تحدث بالإنجليزية', { kind: 'language', lang: 'en' }],
    ['speak Arabic', { kind: 'language', lang: 'ar' }],
    ['show ships', { kind: 'layer', layer: 'ships', on: true }],
    ['hide tsunami warnings', { kind: 'layer', layer: 'tsunami', on: false }],
    ['شكرا', { kind: 'thanks' }],
    ['news', { kind: 'news' }],
    ['news about gaza', { kind: 'news', about: 'gaza' }],
    ['headlines from dubai', { kind: 'news', place: 'dubai' }],
    ['news near me', { kind: 'news', place: 'me' }],
    ['hide the news', { kind: 'layer', layer: 'news', on: false }],
    ['الأخبار', { kind: 'news' }],
    ['أخبار عن السودان', { kind: 'news', about: 'السودان' }],
    ['أخبار من دبي', { kind: 'news', place: 'دبي' }],
    ['show the live satellite', { kind: 'layer', layer: 'live', on: true }],
    ['show me the clouds right now', { kind: 'layer', layer: 'live', on: true }],
    ['show live cameras', { kind: 'layer', layer: 'cameras', on: true }],
    ['go live', { kind: 'live' }],
    ['أظهر الأقمار الصناعية المباشرة', { kind: 'layer', layer: 'live', on: true }],
    ['اعرض الغيوم', { kind: 'layer', layer: 'live', on: true }],
    ['ارجع للمباشر', { kind: 'live' }],
  ];
  for (const [text, want] of cases) {
    it(`understands “${text}”`, () => expect(parse(text, 'Marsad')).toMatchObject(want));
  }

  it('does not guess at Arabic it does not understand', () => {
    expect(parse('اصنع لي شطيرة', 'Marsad').kind).toBe('unknown');
  });

  it('finds places by their Arabic names, however the alef is written', () => {
    expect(findPlace('دبي')?.lat).toBeCloseTo(25.2);
    expect(findPlace('ابوظبي')?.lat).toBeCloseTo(24.45);
    expect(findPlace('أبوظبي')?.lat).toBeCloseTo(24.45);
    expect(findPlace('الشارقة')?.lat).toBeCloseTo(25.35);
    expect(findPlace('الخليج')?.box).toBeDefined();
  });
});
