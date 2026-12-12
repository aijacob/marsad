import type { SourceHealth, SourceId } from '../../shared/types';
import { Fresh } from './Fresh';
import { int } from '../lib/format';
import { t } from '../lib/i18n';

export type LayerKey =
  | 'earthquakes'
  | 'tsunami'
  | 'events'
  | 'alerts'
  | 'weather'
  | 'aircraft'
  | 'ships'
  | 'cameras'
  | 'webcams'
  | 'mycams'
  | 'satellites'
  | 'aurora'
  | 'radar'
  | 'imagery'
  | 'live'
  | 'news';
export type LayerState = Record<LayerKey, boolean>;

export const DEFAULT_LAYERS: LayerState = {
  earthquakes: true,
  tsunami: true,
  events: true,
  alerts: true,
  weather: true,
  aircraft: false,
  ships: false,
  cameras: false,
  webcams: false,
  mycams: true,
  satellites: true,
  aurora: false,
  radar: false,
  imagery: false,
  live: false,
  news: true,
};

/** Merge untrusted saved layers onto the defaults, keeping only valid fields. */
export function sanitizeLayers(v: unknown): LayerState {
  const out = { ...DEFAULT_LAYERS };
  if (!v || typeof v !== 'object') return out;
  for (const k of Object.keys(DEFAULT_LAYERS) as LayerKey[]) {
    const val = (v as Record<string, unknown>)[k];
    if (typeof val === 'boolean') out[k] = val;
  }
  return out;
}

interface LayerInfo {
  key: LayerKey;
  name: string;
  source?: SourceId;
  hint?: string;
  group: 'Hazards' | 'News' | 'Movement' | 'Sky' | 'Cameras';
}

export const LAYER_INFO: LayerInfo[] = [
  { key: 'earthquakes', name: 'Earthquakes', source: 'usgs', hint: 'USGS, magnitude 2.5 and up', group: 'Hazards' },
  { key: 'tsunami', name: 'Tsunami warnings', source: 'tsunami', hint: 'NOAA warning centres, including all-clears', group: 'Hazards' },
  { key: 'events', name: 'Fires and storms', source: 'eonet', hint: 'Also volcanoes and ice, from NASA', group: 'Hazards' },
  { key: 'alerts', name: 'Disaster alerts', source: 'gdacs', hint: 'Rated by impact on people', group: 'Hazards' },
  { key: 'weather', name: 'Severe weather warnings', source: 'nws', hint: 'United States, official warnings', group: 'Hazards' },
  { key: 'news', name: 'World news', source: 'news', hint: 'Headlines from outlets worldwide, unverified', group: 'News' },
  { key: 'aircraft', name: 'Aircraft', source: 'adsb', hint: 'Loads when you zoom in', group: 'Movement' },
  { key: 'ships', name: 'Ships', source: 'ais', hint: 'Baltic and Norwegian waters, open AIS', group: 'Movement' },
  { key: 'satellites', name: 'Satellites', source: 'sats', hint: 'Stations, science, weather, GPS, Middle East', group: 'Movement' },
  { key: 'aurora', name: 'Aurora forecast', source: 'aurora', hint: 'Chance of seeing it, next 30 minutes', group: 'Sky' },
  { key: 'radar', name: 'Rain radar', source: 'radar', hint: 'RainViewer, personal and educational use', group: 'Sky' },
  { key: 'live', name: 'Live satellite', source: 'geo', hint: 'Five weather satellites, pictures from the last hour or so', group: 'Sky' },
  { key: 'imagery', name: 'Satellite imagery', hint: 'NASA VIIRS, yesterday', group: 'Sky' },
  { key: 'cameras', name: 'Road cameras', source: 'cams', hint: 'Europe, the Americas, Asia, Australia and New Zealand; live video in California, Delaware and Maryland', group: 'Cameras' },
  { key: 'webcams', name: 'Webcams', source: 'windy', hint: 'Windy.com webcams worldwide, strongest in Asia and Europe; zoom in to load', group: 'Cameras' },
  { key: 'mycams', name: 'My cameras', hint: 'Your own, added below', group: 'Cameras' },
];

interface Props {
  layers: LayerState;
  counts: Partial<Record<LayerKey, number>>;
  health: Map<SourceId, SourceHealth>;
  zoom: number;
  /** layers this server has switched off */
  hidden?: LayerKey[];
  /** a note that replaces the layer's usual hint while it is on */
  notes?: Partial<Record<LayerKey, string>>;
  onToggle(key: LayerKey): void;
}

export function Layers({ layers, counts, health, zoom, hidden = [], notes = {}, onToggle }: Props) {
  const list = LAYER_INFO.filter((l) => !hidden.includes(l.key));
  return (
    <ul className="layers" aria-label={t('Map layers')}>
      {list.map((l, i) => {
        const on = layers[l.key];
        const src = l.source ? health.get(l.source) : undefined;
        const heading = i === 0 || list[i - 1].group !== l.group;
        const count = counts[l.key];
        let note = l.hint ? t(l.hint) : undefined;
        if (on && notes[l.key]) note = notes[l.key];
        if (on && l.key === 'aircraft' && zoom < 5) note = t('Zoom in further to load aircraft');
        if (on && l.key === 'cameras' && zoom < 8) note = t('Zoom in on a covered city to see them');
        if (on && l.key === 'webcams' && zoom < 6 && !notes.webcams) note = t('Zoom in on a region to load webcams');
        if (on && l.key === 'ships' && zoom < 3) note = t('Zoom in on the Baltic or Norway to see each ship');
        return (
          <li key={l.key}>
            {heading && <p className="layer-group">{t(l.group)}</p>}
            <button
              type="button"
              className="layer"
              aria-pressed={on}
              onClick={() => onToggle(l.key)}
            >
              <span className="switch" aria-hidden="true" />
              <span className="layer-text">
                <span className="layer-name">{t(l.name)}</span>
                <span className="layer-note">{note}</span>
              </span>
              <span className="layer-meta">
                {on && count !== undefined && <span className="count">{int(count)}</span>}
                {src && <Fresh state={src.state} />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
