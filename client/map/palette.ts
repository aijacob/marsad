import type { StyleSpecification } from 'maplibre-gl';
import { ACCENTS, type Accent, type MapStyleId } from '../lib/settings';

// Colours each map style draws with. MapLibre paints on a canvas and cannot
// read CSS variables, so the palettes live here.
//
// Hazard colour means one thing everywhere: how serious it is. The layer an
// item belongs to is carried by shape instead (filled dot, ringed dot, open
// ring, outlined area), so the two never compete.

export type Theme = 'light' | 'dark';

export interface Palette {
  space: string;
  land: string;
  water: string;
  ink: string;
  inkSoft: string;
  accent: string;
  coast: string;
  grid: string;
  label: string;
  severity: [string, string, string, string];
  aircraft: string;
  ship: string;
  news: string;
  camera: string;
  mine: string;
  satellite: string;
  halo: string;
  horizon: string;
  dark: boolean;
  futuristic: boolean;
}

export function hexA(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// Ships are a calm sea-glass colour in every style: moving traffic, not a hazard.
const SHIP = '#7fd1c1';
// News is a warm paper colour: reporting, not a measurement or a hazard.
const NEWS = '#f2e6cf';

const HOT: [string, string, string, string] = ['#7fa6ae', '#ffc44d', '#ff7a45', '#ff3d5a'];

export function paletteFor(style: MapStyleId, accent: Accent): Palette {
  switch (style) {
    case 'chart':
      return {
        space: '#e8ebe8', land: '#e8ebe8', water: '#c9d4d6', ink: '#1e2a2e', inkSoft: '#56636a',
        accent: '#2f5f8f', coast: '#56636a', grid: 'rgba(47,95,143,0.16)', label: '#46535a',
        severity: ['#7d8b86', '#c08a1e', '#d0562a', '#a01d2e'],
        aircraft: '#2f5f8f', ship: '#1f7a6b', news: '#5a4632', camera: '#1f6b62', mine: '#8a3ea8', satellite: '#1e2a2e', halo: '#f4f5f2',
        horizon: '#d5dcd8', dark: false, futuristic: false,
      };
    case 'night':
      return {
        space: '#121716', land: '#1b2120', water: '#121718', ink: '#e4e9e6', inkSoft: '#a3b0ab',
        accent: '#8fb4dc', coast: '#a3b0ab', grid: 'rgba(143,180,220,0.12)', label: '#a3b0ab',
        severity: ['#8c9a95', '#e0a63a', '#f0784a', '#ff5a63'],
        aircraft: '#8fb4dc', ship: SHIP, news: NEWS, camera: '#5fbfae', mine: '#d59cf0', satellite: '#e4e9e6', halo: '#161b1a',
        horizon: '#24302e', dark: true, futuristic: false,
      };
    case 'holo':
      // A glass globe in a dark room: real Blue Marble imagery, cooled and
      // lifted, with pale-blue coastlines and a bright limb.
      return {
        space: '#04080d', land: '#0a1622', water: '#06101a', ink: '#e6f6ff', inkSoft: '#8fb9d1',
        accent: '#8fd8ff', coast: '#bfeaff', grid: 'rgba(143,216,255,0.22)', label: '#b7dcef',
        severity: HOT, aircraft: '#8fd8ff', ship: SHIP, news: NEWS, camera: '#9ff0d0', mine: '#f0b2ff', satellite: '#e6f6ff',
        halo: '#06101a', horizon: '#3f9fe0', dark: true, futuristic: true,
      };
    case 'ember':
      // Black glass with molten coastlines and a cyan instrument grid.
      return {
        space: '#030405', land: '#07090b', water: '#030506', ink: '#fff1e0', inkSoft: '#b08a6a',
        accent: '#3fd7e6', coast: '#ff8a2a', grid: 'rgba(63,215,230,0.20)', label: '#d9a273',
        severity: ['#a08a78', '#ffd24d', '#ff8a2a', '#ff3d5a'], aircraft: '#3fd7e6', ship: SHIP, news: NEWS, camera: '#3fd7e6',
        mine: '#f0b2ff', satellite: '#fff1e0', halo: '#030405', horizon: '#14a9b8', dark: true, futuristic: true,
      };
    default: {
      // Ops: a radar room at 3 a.m. City lights from space on near-black
      // land, coastlines and grid in the chosen accent.
      const a = ACCENTS[accent].ops;
      return {
        space: '#03080a', land: '#061114', water: '#030a0d', ink: '#d6ecf0', inkSoft: '#6f969e',
        accent: a, coast: a, grid: hexA(a, 0.16), label: '#7fa6ae', severity: HOT, aircraft: a,
        ship: SHIP, news: NEWS, camera: '#9be7c4', mine: '#f0b2ff', satellite: '#e6f6ff', halo: '#030a0d', horizon: a,
        dark: true, futuristic: true,
      };
    }
  }
}

export const BASE_STYLE: Record<MapStyleId, string> = {
  ops: 'https://tiles.openfreemap.org/styles/dark',
  holo: 'https://tiles.openfreemap.org/styles/dark',
  ember: 'https://tiles.openfreemap.org/styles/dark',
  chart: 'https://tiles.openfreemap.org/styles/positron',
  night: 'https://tiles.openfreemap.org/styles/dark',
};

type Layer = StyleSpecification['layers'][number];

function paint(layer: Layer, values: Record<string, unknown>) {
  const l = layer as { paint?: Record<string, unknown> };
  l.paint = { ...(l.paint ?? {}), ...values };
}

// Fewer, plainer labels on the globe: one name in English where the map
// has one, countries in small capitals, and smaller places only once you
// are close enough for them to matter.
const LABEL_MINZOOM: Record<string, number> = {
  place_state: 5,
  place_other: 7,
  place_suburb: 10,
  place_village: 9,
  place_town: 6.5,
  place_city: 3.5,
  place_country_other: 3,
  place_country_minor: 2.5,
};

function quieterLabels(layer: Layer, lang: 'en' | 'ar') {
  if (layer.type !== 'symbol') return;
  const l = layer as { id: string; minzoom?: number; layout?: Record<string, unknown> };
  if (!l.id.startsWith('place_')) return;
  const min = LABEL_MINZOOM[l.id];
  if (min !== undefined) l.minzoom = Math.max(l.minzoom ?? 0, min);
  const country = l.id.startsWith('place_country');
  l.layout = {
    ...(l.layout ?? {}),
    'text-field': labelField(lang),
    // Arabic letters join, so they get no letter spacing and no capitals.
    'text-transform': country && lang === 'en' ? 'uppercase' : 'none',
    'text-letter-spacing': country && lang === 'en' ? 0.12 : 0,
    'text-max-width': 7,
  };
}

/** Names in the interface language where OpenStreetMap has them, the local name otherwise. */
function labelField(lang: 'en' | 'ar'): unknown {
  return lang === 'ar'
    ? ['coalesce', ['get', 'name:ar'], ['get', 'name']]
    : ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
}

function localise(layer: Layer, lang: 'en' | 'ar') {
  if (layer.type !== 'symbol') return;
  const l = layer as { layout?: Record<string, unknown> };
  if (!l.layout?.['text-field']) return;
  l.layout = { ...l.layout, 'text-field': labelField(lang) };
  if (lang === 'ar') l.layout['text-letter-spacing'] = 0;
}

/** Retint OpenFreeMap's base style so it sits quietly under our data. */
export function restyle(style: StyleSpecification, id: MapStyleId, p: Palette, lang: 'en' | 'ar' = 'en'): StyleSpecification {
  for (const layer of style.layers) {
    const lid = layer.id;
    localise(layer, lang);
    if (layer.type === 'background') paint(layer, { 'background-color': p.land });
    if (layer.type === 'raster') paint(layer, { 'raster-opacity': id === 'chart' ? 0.35 : p.futuristic ? 0 : 0.25 });
    if (lid === 'water' && layer.type === 'fill') paint(layer, { 'fill-color': p.water });
    if (!p.futuristic) continue;

    if (layer.type === 'fill') {
      if (lid === 'water') continue;
      if (lid === 'building') paint(layer, { 'fill-color': p.land, 'fill-outline-color': hexA(p.accent, 0.18) });
      else paint(layer, { 'fill-color': p.land, 'fill-opacity': 0.9 });
    } else if (layer.type === 'line') {
      if (lid.startsWith('waterway')) paint(layer, { 'line-color': p.water });
      else if (lid.startsWith('boundary_country')) paint(layer, { 'line-color': hexA(p.accent, 0.45) });
      else if (lid.startsWith('boundary')) paint(layer, { 'line-color': hexA(p.accent, 0.2) });
      else if (lid.includes('casing')) paint(layer, { 'line-color': 'rgba(0,0,0,0)' });
      else if (lid.includes('motorway')) paint(layer, { 'line-color': hexA(p.coast, 0.24) });
      else if (lid.includes('major')) paint(layer, { 'line-color': hexA(p.coast, 0.14) });
      else if (lid.startsWith('railway') && lid.endsWith('dashline')) paint(layer, { 'line-color': p.land });
      else paint(layer, { 'line-color': hexA(p.coast, 0.08) });
    } else if (layer.type === 'symbol') {
      if (lid === 'water_name') paint(layer, { 'text-color': hexA(p.label, 0.5), 'text-halo-color': p.water });
      else if (lid.startsWith('highway')) paint(layer, { 'text-color': hexA(p.label, 0.6), 'text-halo-color': p.land });
      else paint(layer, { 'text-color': p.label, 'text-halo-color': p.space, 'text-halo-width': 1.2 });
      quieterLabels(layer, lang);
    }
  }
  return style;
}

/** Latitude and longitude lines every 15 degrees; the equator and prime meridian are marked. */
export function graticule(): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (let lon = -180; lon < 180; lon += 15) {
    const coords: [number, number][] = [];
    for (let lat = -85; lat <= 85; lat += 2.5) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { major: lon === 0 ? 1 : 0 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const coords: [number, number][] = [];
    for (let lon = -180; lon <= 180; lon += 2.5) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { major: lat === 0 ? 1 : 0 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  return { type: 'FeatureCollection', features };
}
