// English and Arabic. The English text is the key: t('Layers') returns
// "Layers" or "الطبقات". Anything without a translation falls back to the
// English, and a test fails the build if any string in the app is missing
// from the Arabic list, so a gap is caught before anyone sees it.
//
// Like the number and date formats, the language is module-level and set by
// App during render, before any child formats anything.

import { AR } from './i18n-ar';

export type Lang = 'en' | 'ar';
export type LangSetting = 'auto' | Lang;

let lang: Lang = 'en';

export function detectLang(): Lang {
  const list = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  return list.some((l) => typeof l === 'string' && l.toLowerCase().startsWith('ar')) ? 'ar' : 'en';
}

export function resolveLang(s: LangSetting): Lang {
  return s === 'auto' ? detectLang() : s;
}

export function setLang(next: Lang): void {
  lang = next;
}

export function currentLang(): Lang {
  return lang;
}

/** Locale for Intl formatters. Arabic keeps Western digits, as UAE interfaces do. */
export function locale(): string | undefined {
  return lang === 'ar' ? 'ar-AE-u-nu-latn' : undefined;
}

export function isRtl(): boolean {
  return lang === 'ar';
}

type Vars = Record<string, string | number>;

function fill(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Translate a fixed English string, filling {placeholders} from vars. */
export function t(en: string, vars?: Vars): string {
  return fill(lang === 'ar' ? (AR[en] ?? en) : en, vars);
}

/** Pick the singular or plural English key by count, then translate. */
export function tn(n: number, one: string, many: string, vars?: Vars): string {
  return t(n === 1 ? one : many, { n, ...vars });
}

// --- text that arrives from publishers -----------------------------------------------
// Titles and notes are built by our own server from fixed patterns, so the
// common ones can be translated without touching names of places or storms.

const TITLE_RULES: [RegExp, string][] = [
  [/^M([0-9.]+) earthquake$/, 'M{1} earthquake'],
  [/^M([0-9.]+)$/, 'M{1}'],
  [/^No tsunami threat, M([0-9.]+)$/, 'No tsunami threat, M{1}'],
  [/^Tsunami (warning|advisory|watch|threat|information), M([0-9.]+)$/, 'Tsunami {1}, M{2}'],
  [/^Tsunami (warning|advisory|watch|threat|information)$/, 'Tsunami {1}'],
  [/^(Tropical storm|Tropical depression|Typhoon|Hurricane|Cyclone|Super typhoon|Tropical cyclone) (.+)$/, '{1} {2}'],
  [/^Wildfire, ([0-9,]+) ha$/, 'Wildfire, {1} ha'],
  [/^Volcanic eruption, (.+)$/, 'Volcanic eruption, {1}'],
];

/** Translate a title from our server where it follows a known pattern. */
export function tTitle(title: string): string {
  if (lang === 'en') return title;
  const exact = AR[title];
  if (exact) return exact;
  for (const [re, key] of TITLE_RULES) {
    const m = title.match(re);
    if (!m) continue;
    const parts = m.slice(1).map((p) => AR[p] ?? AR[p.charAt(0).toUpperCase() + p.slice(1)] ?? p);
    const template = AR[key] ?? key;
    return template.replace(/\{(\d)\}/g, (_x, i: string) => parts[Number(i) - 1] ?? '');
  }
  return title;
}

/** Verification notes are fixed sentences, sometimes with a centre name in them. */
export function tNote(note: string): string {
  if (lang === 'en') return note;
  if (AR[note]) return AR[note];
  const m = note.match(/^Bulletin from NOAA's (.+?)(, matching a USGS earthquake solution)?$/);
  if (m) return t(m[2] ? "Bulletin from NOAA's {centre}, matching a USGS earthquake solution" : "Bulletin from NOAA's {centre}", { centre: t(m[1]) });
  const w = note.match(/^Issued by the US National Weather Service(?:, certainty (\w+))?$/);
  if (w) return w[1] ? t('Issued by the US National Weather Service, certainty {c}', { c: t(w[1]) }) : t('Issued by the US National Weather Service');
  return note;
}
