// API keys a person adds for themselves (Windy webcams, 511 services,
// QLDTraffic). They are kept in the encrypted store in this browser, sent
// only with this person's own requests to this Marsad server, in headers,
// and never shown again in full once saved.

export type KeySource = 'windy' | 'on' | 'ab' | 'ak' | 'id' | 'qld';
export type ApiKeys = Partial<Record<KeySource, string>>;

export const KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export const KEY_SOURCES: { id: KeySource; name: string; what: string; get: string; how: string }[] = [
  { id: 'windy', name: 'Windy Webcams', what: 'Webcams worldwide, strongest in Japan, Southeast Asia, Korea, China and Europe', get: 'https://api.windy.com/keys', how: 'Sign in at api.windy.com, Keys, Add new, choose Webcams API' },
  { id: 'on', name: 'Ontario 511', what: 'Ontario highway cameras', get: 'https://511on.ca/developers/doc', how: 'Sign up on 511on.ca, then Developers, request a developer key' },
  { id: 'ab', name: '511 Alberta', what: 'Alberta highway cameras', get: 'https://511.alberta.ca/developers/doc', how: 'Sign up on 511.alberta.ca, then Developers, request a developer key' },
  { id: 'ak', name: 'Alaska 511', what: 'Alaska highway cameras', get: 'https://511.alaska.gov/developers/doc', how: 'Sign up on 511.alaska.gov, then Developers, request a developer key' },
  { id: 'id', name: 'Idaho 511', what: 'Idaho highway cameras', get: 'https://511.idaho.gov/developers/doc', how: 'Sign up on 511.idaho.gov, then Developers, request a developer key' },
  { id: 'qld', name: 'QLDTraffic', what: 'Queensland road cameras', get: 'https://qldtraffic.qld.gov.au/more/Developers-and-Data/', how: 'Email QLDTraffic@tmr.qld.gov.au with your organisation, contact name, email and app name' },
];

const IDS = new Set<string>(KEY_SOURCES.map((s) => s.id));

/** A saved key list, checked field by field: anything unknown or malformed is refused whole. */
export function isApiKeys(v: unknown): v is ApiKeys {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Object.entries(v).every(([k, val]) => IDS.has(k) && typeof val === 'string' && KEY_RE.test(val));
}

/** "zR65…U8LFx": enough to recognise a key, not enough to use it. */
export function maskKey(k: string): string {
  return k.length <= 10 ? '•'.repeat(k.length) : `${k.slice(0, 4)}…${k.slice(-4)}`;
}

// The keys in use right now, for the request helpers. Set by the app.
let current: ApiKeys = {};
export function setApiKeys(k: ApiKeys): void {
  current = { ...k };
}
export function apiKeys(): ApiKeys {
  return current;
}

/** Headers for the 511 and QLDTraffic keys the person has added. */
export function cameraKeyHeaders(k: ApiKeys = current): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of ['on', 'ab', 'ak', 'id', 'qld'] as const) if (k[s]) out[`x-camera-key-${s}`] = k[s]!;
  return out;
}
