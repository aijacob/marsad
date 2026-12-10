// Your own cameras: a doorbell, a driveway, the office lobby. They are
// stored encrypted in this browser only, and the browser loads them
// directly from your camera or video server. The Marsad server never sees
// their addresses and never fetches them, so it cannot be turned into a
// bridge into your home network.
//
// The site owner decides which origins are allowed (PERSONAL_CAMERA_ORIGINS),
// and the page's Content Security Policy enforces that list, so even a
// mistyped or malicious address cannot load from anywhere else.

import { t } from './i18n';

export type MyCameraKind = 'snapshot' | 'mjpeg' | 'hls';

export interface MyCamera {
  id: string;
  name: string;
  lat: number;
  lon: number;
  url: string;
  kind: MyCameraKind;
  /** seconds between snapshot refreshes */
  refresh: number;
  /** object recognition, run in this browser */
  vision?: CameraVision;
}

export interface CameraVision {
  on: boolean;
  /** seconds between looks */
  every: number;
  /** things to raise an alert for, by category, taught name or number plate */
  alerts: string[];
  /** read number plates on vehicles (off unless switched on) */
  plates?: boolean;
}

export const DEFAULT_VISION: CameraVision = { on: true, every: 15, alerts: [] };

function isVision(v: unknown): boolean {
  if (v === undefined) return true;
  const x = v as CameraVision;
  return (
    !!x &&
    typeof x.on === 'boolean' &&
    typeof x.every === 'number' &&
    x.every >= 5 &&
    x.every <= 600 &&
    (x.plates === undefined || typeof x.plates === 'boolean') &&
    Array.isArray(x.alerts) &&
    x.alerts.length <= 20 &&
    x.alerts.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 60)
  );
}

export const KIND_LABEL: Record<MyCameraKind, string> = {
  snapshot: 'Still image (JPEG), refreshed',
  mjpeg: 'Motion JPEG stream',
  hls: 'Video stream (HLS, .m3u8)',
};

export function isMyCameraList(v: unknown): v is MyCamera[] {
  return (
    Array.isArray(v) &&
    v.length <= 50 &&
    v.every(
      (c) =>
        c &&
        typeof c === 'object' &&
        typeof c.id === 'string' &&
        c.id.length <= 40 &&
        typeof c.name === 'string' &&
        c.name.length <= 60 &&
        typeof c.lat === 'number' &&
        Math.abs(c.lat) <= 90 &&
        typeof c.lon === 'number' &&
        Math.abs(c.lon) <= 180 &&
        typeof c.url === 'string' &&
        c.url.length <= 2000 &&
        ['snapshot', 'mjpeg', 'hls'].includes(c.kind) &&
        typeof c.refresh === 'number' &&
        c.refresh >= 2 &&
        c.refresh <= 600 &&
        isVision(c.vision),
    )
  );
}

/** Returns a plain-words problem with the address, or null if it is usable. */
export function cameraUrlProblem(value: string, allowed: string[]): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return t('That is not a complete web address. It should start with https://');
  }
  if (url.protocol !== 'https:') {
    return t('Only https addresses are allowed, so the feed is encrypted on its way to you.');
  }
  if (url.username || url.password) {
    return t('Remove the user name and password from the address. Use a viewer token or a link from your camera app instead.');
  }
  if (!allowed.length) {
    return t('This Marsad server does not allow personal cameras yet. Its owner needs to set PERSONAL_CAMERA_ORIGINS.');
  }
  if (!allowed.includes(url.origin)) {
    return t('This server only allows cameras from {list}.', { list: allowed.join(', ') });
  }
  return null;
}

export function guessKind(value: string): MyCameraKind {
  const path = value.split('?')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.includes('mjpg') || path.includes('mjpeg') || path.includes('video.cgi')) return 'mjpeg';
  return 'snapshot';
}

/** Show an address without its query string, which often holds a token. */
export function redact(value: string): string {
  try {
    const u = new URL(value);
    return `${u.origin}${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return '';
  }
}
