// Every choice a person can make about how Marsad looks and behaves. Kept
// in one object, validated field by field on load so a bad or tampered
// value falls back to its default instead of breaking the app.

export type MapStyleId = 'ops' | 'holo' | 'ember' | 'chart' | 'night';
export type Accent = 'cyan' | 'amber' | 'lime' | 'coral';

export interface Settings {
  mapStyle: MapStyleId;
  projection: 'globe' | 'flat';
  spin: boolean;
  grid: boolean;
  countryLabels: boolean;
  placeLabels: boolean;
  otherLabels: boolean;
  markerSize: 'small' | 'medium' | 'large';
  accent: Accent;
  lights: boolean;
  coastGlow: boolean;
  stars: boolean;
  orbits: boolean;
  starlink: boolean;
  minQuake: number;
  tracks: boolean;
  minorAlerts: boolean;
  reports: 'confirmed' | 'all';
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
  clock: 'local' | 'utc';
  hour24: boolean;
  units: 'metric' | 'imperial';
  motion: 'system' | 'reduced';
  /** what the assistant is called, and the word that wakes it */
  assistantName: string;
  voiceReplies: boolean;
  voice: string;
  voiceRate: number;
  spokenAlerts: 'off' | 'areas' | 'severe';
  wakeWord: boolean;
  /** the person has read and accepted how voice input works */
  voiceConsent: boolean;
  /** interface language; auto follows the browser */
  language: 'auto' | 'en' | 'ar';
  /** which push alerts this device asked the server for */
  pushLevel: 'off' | 'severe' | 'tsunami';
  ships: 'all' | 'moving';
  /** lock after this many idle minutes (passphrase only); 0 = never */
  autoLock: 0 | 5 | 15 | 60;
  /** how big the tiles on the camera wall are */
  wallSize: 'small' | 'medium' | 'large';
}

export const DEFAULT_SETTINGS: Settings = {
  mapStyle: 'ops',
  projection: 'globe',
  spin: true,
  grid: true,
  countryLabels: true,
  placeLabels: true,
  otherLabels: true,
  markerSize: 'medium',
  accent: 'cyan',
  lights: true,
  coastGlow: true,
  stars: true,
  orbits: true,
  starlink: false,
  minQuake: 2.5,
  tracks: true,
  minorAlerts: false,
  reports: 'confirmed',
  theme: 'system',
  density: 'comfortable',
  clock: 'local',
  hour24: true,
  units: 'metric',
  motion: 'system',
  assistantName: 'Marsad',
  voiceReplies: true,
  voice: '',
  voiceRate: 1,
  spokenAlerts: 'areas',
  wakeWord: false,
  voiceConsent: false,
  language: 'auto',
  pushLevel: 'off',
  ships: 'all',
  autoLock: 15,
  wallSize: 'medium',
};

const CHOICES: { [K in keyof Settings]?: readonly Settings[K][] } = {
  mapStyle: ['ops', 'holo', 'ember', 'chart', 'night'],
  reports: ['confirmed', 'all'],
  projection: ['globe', 'flat'],
  markerSize: ['small', 'medium', 'large'],
  accent: ['cyan', 'amber', 'lime', 'coral'],
  minQuake: [2.5, 3, 4, 5, 6],
  theme: ['system', 'light', 'dark'],
  density: ['comfortable', 'compact'],
  clock: ['local', 'utc'],
  units: ['metric', 'imperial'],
  motion: ['system', 'reduced'],
  voiceRate: [0.85, 1, 1.15, 1.3],
  spokenAlerts: ['off', 'areas', 'severe'],
  language: ['auto', 'en', 'ar'],
  pushLevel: ['off', 'severe', 'tsunami'],
  ships: ['all', 'moving'],
  autoLock: [0, 5, 15, 60],
  wallSize: ['small', 'medium', 'large'],
};

/** Merge an untrusted object onto the defaults, keeping only valid fields. */
export function sanitizeSettings(input: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!input || typeof input !== 'object') return out;
  const src = input as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = src[key];
    const allowed = CHOICES[key] as readonly unknown[] | undefined;
    if (allowed) {
      if (allowed.includes(v)) (out as unknown as Record<string, unknown>)[key] = v;
    } else if (key === 'assistantName') {
      if (typeof v === 'string' && /^[\p{L}][\p{L} '-]{0,19}$/u.test(v.trim())) out.assistantName = v.trim();
    } else if (key === 'voice') {
      if (typeof v === 'string' && v.length <= 120) out.voice = v;
    } else if (typeof v === typeof DEFAULT_SETTINGS[key]) {
      (out as unknown as Record<string, unknown>)[key] = v;
    }
  }
  return out;
}

export const ACCENTS: Record<Accent, { label: string; ops: string }> = {
  cyan: { label: 'Cyan', ops: '#4fd1e0' },
  amber: { label: 'Amber', ops: '#f0b44c' },
  lime: { label: 'Lime', ops: '#a6e05a' },
  coral: { label: 'Coral', ops: '#ff8a6b' },
};

export const MARKER_SCALE: Record<Settings['markerSize'], number> = {
  small: 0.75,
  medium: 1,
  large: 1.35,
};
