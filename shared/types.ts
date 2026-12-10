// Shapes shared by the server and the browser. Everything the API returns is
// normalised into these before it leaves the server, so the client never sees
// raw upstream payloads.

export const EVENT_LAYERS = ['earthquakes', 'tsunami', 'events', 'alerts', 'weather'] as const;
export type EventLayer = (typeof EVENT_LAYERS)[number];

export const SOURCE_IDS = [
  'usgs',
  'tsunami',
  'eonet',
  'gdacs',
  'nws',
  'cams',
  'geo',
  'sats',
  'aurora',
  'radar',
  'swpc',
  'adsb',
  'ais',
  'news',
  'windy',
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

/** 0 = minor, 1 = notable, 2 = serious, 3 = severe */
export type Severity = 0 | 1 | 2 | 3;

/**
 * How much to trust a report.
 * - reviewed: checked by a person at the publishing agency
 * - official: issued by the responsible authority (a warning, an alert)
 * - corroborated: reported independently by two sources that agree
 * - curated: compiled by an agency from other agencies' reports
 * - preliminary: automatic, not yet reviewed; may change or be withdrawn
 */
export type Verification = 'reviewed' | 'official' | 'corroborated' | 'curated' | 'preliminary';

export interface GeoEvent {
  id: string;
  layer: EventLayer;
  /** earthquake, wildfire, storm, volcano, flood, drought, cyclone, ice, weather, other */
  kind: string;
  title: string;
  place?: string;
  /** one extra line from the publisher, e.g. people affected */
  detail?: string;
  lat: number;
  lon: number;
  /** epoch ms */
  time: number;
  /** epoch ms when a warning stops being in force */
  expires?: number;
  severity: Severity;
  magnitude?: number;
  unit?: string;
  depthKm?: number;
  /** https link to the publisher's own page for this event */
  link?: string;
  source: SourceId;
  verification: Verification;
  /** plain words on why it has that verification */
  verificationNote: string;
  /** for moving events such as storms: [lon, lat] points, oldest first */
  track?: [number, number][];
  /** for warnings issued for an area: outer ring as [lon, lat] points */
  area?: [number, number][];
}

export interface Camera {
  id: string;
  name: string;
  lat: number;
  lon: number;
  view?: string;
  region: string;
  publisher: string;
  /** the publisher also streams live video, relayed by this server */
  live?: boolean;
  /** the publisher sends live video and no stills */
  videoOnly?: boolean;
  /** roughly how often the publisher takes a new still, seconds */
  every?: number;
  /** the camera's own page, where its publisher asks pictures to link to */
  link?: string;
}

export interface Aircraft {
  id: string;
  callsign?: string;
  lat: number;
  lon: number;
  altFt?: number;
  speedKt?: number;
  track?: number;
  type?: string;
  onGround: boolean;
}

export type ShipKind =
  | 'cargo'
  | 'tanker'
  | 'passenger'
  | 'fishing'
  | 'tug'
  | 'highspeed'
  | 'service'
  | 'military'
  | 'other';

export interface Ship {
  /** MMSI, the vessel's nine-digit radio identity */
  id: string;
  name?: string;
  lat: number;
  lon: number;
  speedKt?: number;
  /** course over ground, degrees */
  course?: number;
  /** where the bow points, degrees */
  heading?: number;
  kind: ShipKind;
  /** plain words, e.g. "Under way", "At anchor", "Moored" */
  status?: string;
  destination?: string;
  /** epoch ms of the position report */
  time: number;
  /** which open network reported it */
  network: 'digitraffic' | 'barentswatch';
}

export type NewsTopic = 'disaster' | 'conflict' | 'protest' | 'crime' | 'health' | 'politics' | 'economy' | 'other';

/** One news article, as GDELT found it. Not checked by Marsad. */
export interface NewsItem {
  id: string;
  title: string;
  /** link to the article on the publisher's site */
  url: string;
  /** publisher's domain, e.g. reuters.com */
  domain: string;
  /** ISO 639-3 language of the original article, e.g. eng, ara */
  lang: string;
  /** epoch ms when GDELT saw it */
  time: number;
  topic: NewsTopic;
  /** the first specific place the article mentions */
  place?: string;
  lat?: number;
  lon?: number;
  precision?: 'city' | 'region' | 'country';
}

export type SatelliteGroup = 'stations' | 'science' | 'weather' | 'navigation' | 'starlink' | 'mideast';

export interface Satellite {
  id: string;
  name: string;
  group: SatelliteGroup;
  /** who runs it, for satellites where that is the point (the Middle East set) */
  operator?: string;
  /** validated two-line element set */
  line1: string;
  line2: string;
  /** epoch of the elements, ms */
  epoch: number;
}

/** One cell of NOAA's aurora forecast: chance of visible aurora, 0 to 100 */
export interface AuroraCell {
  lon: number;
  lat: number;
  p: number;
}

export interface AuroraForecast {
  observed: number;
  forecastFor: number;
  cells: AuroraCell[];
}

export interface RadarFrame {
  time: number;
  /** tile URL template on RainViewer's tile host */
  tiles: string;
}

export interface SpaceWeather {
  kp: number;
  time: number;
  /** last 24 readings, oldest first */
  history: { time: number; kp: number }[];
}

export type SourceState = 'live' | 'stale' | 'down' | 'waiting';

export interface SourceHealth {
  id: SourceId;
  name: string;
  publisher: string;
  state: SourceState;
  /** epoch ms of the last successful refresh */
  updatedAt: number | null;
  /** epoch ms of the last attempt, successful or not */
  checkedAt: number | null;
  /** short, safe description of the last failure, never a stack trace */
  lastError?: string;
  items: number;
  /** records dropped by validation in the last refresh */
  rejected?: number;
}

export interface Health {
  status: 'ok' | 'degraded' | 'down';
  time: number;
  sources: SourceHealth[];
}

export interface LayerResponse<T> {
  source: SourceHealth;
  items: T[];
}
