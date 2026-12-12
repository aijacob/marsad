// Formatting follows the person's settings: local time or UTC, 12 or 24
// hour clock, metric or imperial. App calls configureFormat whenever those
// settings change; everything else just calls these helpers.

import { currentLang, locale, t } from './i18n';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface FormatPrefs {
  clock: 'local' | 'utc';
  hour24: boolean;
  units: 'metric' | 'imperial';
}

let prefs: FormatPrefs = { clock: 'local', hour24: true, units: 'metric' };
let fmtLang = currentLang();
let timeFmt = makeTime();
let dayFmt = makeDay();
let weekdayFmt = makeWeekday();

function zone() {
  return prefs.clock === 'utc' ? 'UTC' : undefined;
}
function makeTime() {
  return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: !prefs.hour24, timeZone: zone() });
}
function makeDay() {
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone() });
}
function makeWeekday() {
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: zone() });
}

export function configureFormat(next: FormatPrefs): void {
  if (
    next.clock === prefs.clock &&
    next.hour24 === prefs.hour24 &&
    next.units === prefs.units &&
    fmtLang === currentLang()
  ) {
    return;
  }
  prefs = { ...next };
  fmtLang = currentLang();
  intFmt = new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 });
  rel = currentLang() === 'ar' ? new Intl.RelativeTimeFormat(locale(), { numeric: 'auto', style: 'short' }) : null;
  timeFmt = makeTime();
  dayFmt = makeDay();
  weekdayFmt = makeWeekday();
}

let rel: Intl.RelativeTimeFormat | null = null;

export function ago(time: number | null | undefined, now = Date.now()): string {
  if (!time) return t('never');
  const d = Math.max(0, now - time);
  if (d < 45_000) return t('just now');
  if (rel) {
    if (d < HOUR) return rel.format(-Math.round(d / MIN), 'minute');
    if (d < DAY) return rel.format(-Math.floor(d / HOUR), 'hour');
    return rel.format(-Math.floor(d / DAY), 'day');
  }
  if (d < HOUR) return `${Math.round(d / MIN)} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`;
  const days = Math.floor(d / DAY);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function clock(time: number): string {
  return timeFmt.format(time) + (prefs.clock === 'utc' ? ' UTC' : '');
}

/** Hours, minutes and seconds, for live readouts. */
export function clockSeconds(time: number): string {
  return (
    new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: prefs.hour24 ? 'h23' : 'h12', timeZone: zone() }).format(time) +
    (prefs.clock === 'utc' ? ' UTC' : '')
  );
}

export function weekday(time: number): string {
  return weekdayFmt.format(time);
}

function dayKey(t: number) {
  const d = new Date(t);
  return prefs.clock === 'utc'
    ? `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`
    : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function stamp(time: number, now = Date.now()): string {
  return dayKey(time) === dayKey(now) ? t('Today {time}', { time: clock(time) }) : `${dayFmt.format(time)}${currentLang() === 'ar' ? '،' : ','} ${clock(time)}`;
}

export function utc(time: number): string {
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

let intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
export function int(n: number | undefined): string {
  return n === undefined ? '' : intFmt.format(n);
}

export function coords(lat: number, lon: number): string {
  const ns = lat >= 0 ? t('N') : t('S');
  const ew = lon >= 0 ? t('E') : t('W');
  return `${Math.abs(lat).toFixed(2)}° ${ns}, ${Math.abs(lon).toFixed(2)}° ${ew}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${intFmt.format(n)} ${n === 1 ? one : many}`;
}

/** kilometres in, a distance in the person's units out */
export function distance(km: number): string {
  return prefs.units === 'imperial' ? t('{n} mi', { n: int(km * 0.621371) }) : t('{n} km', { n: int(km) });
}

/** A short distance, such as between two cameras on the same street: metres or feet below 1 km. */
export function nearDistance(km: number): string {
  if (prefs.units === 'imperial') {
    const mi = km * 0.621371;
    return mi < 0.2 ? t('{n} ft', { n: int(Math.max(10, Math.round((km * 3280.84) / 10) * 10)) }) : t('{n} mi', { n: mi < 10 ? mi.toFixed(1) : int(mi) });
  }
  return km < 1 ? t('{n} m', { n: int(Math.max(10, Math.round((km * 1000) / 10) * 10)) }) : t('{n} km', { n: km < 10 ? km.toFixed(1) : int(km) });
}

/** feet in (aviation's unit), shown as feet or metres */
export function altitude(ft: number): string {
  return prefs.units === 'imperial' ? t('{n} ft', { n: int(ft) }) : t('{n} m', { n: int(ft * 0.3048) });
}

/** knots in, shown as km/h or mph */
export function speedFromKnots(kt: number): string {
  return prefs.units === 'imperial' ? t('{n} mph', { n: int(kt * 1.15078) }) : t('{n} km/h', { n: int(kt * 1.852) });
}

export function speedFromKmh(kmh: number): string {
  return prefs.units === 'imperial' ? t('{n} mph', { n: int(kmh * 0.621371) }) : t('{n} km/h', { n: int(kmh) });
}

export const SEVERITY_LABEL = ['Minor', 'Notable', 'Serious', 'Severe'] as const;

export function kpLabel(kp: number): string {
  if (kp >= 7) return t('Strong storm');
  if (kp >= 5) return t('Geomagnetic storm');
  if (kp >= 4) return t('Unsettled');
  return t('Quiet');
}
