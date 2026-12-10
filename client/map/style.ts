import type { ExpressionSpecification, LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl';
import type { Settings } from '../lib/settings';
import { MARKER_SCALE } from '../lib/settings';
import { graticule, hexA, restyle, type Palette } from './palette';
import { bandKey, compactTime, GEO_SATS, type GeoImage } from '../../shared/geo';

// Builds the complete map style: the retinted base map, the futuristic
// layers (glowing coastlines, grid, night lights, imagery), and every data
// layer. The whole thing is rebuilt when a setting changes and handed to
// MapLibre, which applies only the difference.

export type MapOptions = Pick<
  Settings,
  'mapStyle' | 'projection' | 'grid' | 'countryLabels' | 'placeLabels' | 'otherLabels' | 'markerSize' | 'lights' | 'coastGlow' | 'stars' | 'orbits' | 'tracks'
> & {
  lang: 'en' | 'ar';
  radarTiles: string | null;
  imagery: boolean;
  aurora: boolean;
  /** newest picture from each weather satellite, when the live layer is on */
  liveSat: GeoImage[] | null;
};

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export const DATA_SOURCES = [
  'lk-hazards',
  'lk-tracks',
  'lk-warnings',
  'lk-areas',
  'lk-draft',
  'lk-cameras',
  'lk-mycams',
  'lk-aircraft',
  'lk-ships',
  'lk-news',
  'lk-sats',
  'lk-orbits',
  'lk-aurora',
  'lk-selected',
] as const;

function yesterdayUtc(): string {
  return new Date(Date.now() - 36 * 3600_000).toISOString().slice(0, 10);
}

function sev(p: Palette): ExpressionSpecification {
  return ['match', ['get', 'sev'], 3, p.severity[3], 2, p.severity[2], 1, p.severity[1], p.severity[0]];
}

export function buildStyle(base: StyleSpecification, p: Palette, o: MapOptions): StyleSpecification {
  const style = restyle(structuredClone(base), o.mapStyle, p, o.lang);
  const k = MARKER_SCALE[o.markerSize];
  const futuristic = p.futuristic;

  style.projection = { type: o.projection === 'globe' ? 'globe' : 'mercator' };
  const transparentSpace = futuristic && o.stars && o.projection === 'globe';
  style.sky = {
    'sky-color': transparentSpace ? 'rgba(0,0,0,0)' : p.space,
    'horizon-color': futuristic ? hexA(p.horizon, 0.55) : p.horizon,
    'fog-color': transparentSpace ? 'rgba(0,0,0,0)' : p.space,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, futuristic ? 1 : 0.6, 4, futuristic ? 0.8 : 0.3, 7, 0],
  };

  // Base map labels in three groups, each switchable on its own.
  for (const l of style.layers) {
    if (l.type !== 'symbol') continue;
    const country = l.id.startsWith('place_country');
    const place = !country && l.id.startsWith('place_');
    const show = country ? o.countryLabels : place ? o.placeLabels : o.otherLabels;
    if (!show) l.layout = { ...(l.layout ?? {}), visibility: 'none' };
  }

  const sources: Record<string, SourceSpecification> = {};
  for (const id of DATA_SOURCES) sources[id] = { type: 'geojson', data: empty };
  // News arrives by the thousand, so nearby headlines are grouped until you zoom in.
  sources['lk-news'] = { type: 'geojson', data: empty, cluster: true, clusterRadius: 38, clusterMaxZoom: 10 };
  sources['lk-coast'] = { type: 'geojson', data: '/geo/coastline.geojson', maxzoom: 7 };
  sources['lk-land'] = { type: 'geojson', data: '/geo/land.geojson', maxzoom: 6 };
  sources['lk-grid'] = { type: 'geojson', data: graticule() };
  sources['lk-lights'] = {
    type: 'raster',
    tiles: [`${GIBS}/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png`],
    tileSize: 256,
    maxzoom: 8,
    attribution: 'NASA Black Marble',
  };
  sources['lk-bluemarble'] = {
    type: 'raster',
    tiles: [`${GIBS}/BlueMarble_ShadedRelief_Bathymetry/default/2004-08-01/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg`],
    tileSize: 256,
    maxzoom: 8,
  };
  sources['lk-imagery'] = {
    type: 'raster',
    tiles: [`${GIBS}/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${yesterdayUtc()}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`],
    tileSize: 256,
    maxzoom: 9,
  };
  for (const img of o.liveSat ?? []) {
    const sat = GEO_SATS.find((g) => g.id === img.id);
    if (!sat) continue;
    sources[`lk-geo-${sat.id}`] = {
      type: 'raster',
      tiles: [`marsadgeo://${sat.id}/${compactTime(img.time)}/${bandKey(img.west, img.east)}/{z}/{x}/{y}`],
      // Shown at 512 so MapLibre asks for a quarter as many tiles: the pictures
      // are about 2 km per pixel anyway. Bounds keep each satellite to its band.
      tileSize: 512,
      maxzoom: sat.network === 'eumetsat' ? 6 : 7,
      bounds: [img.west, -81, img.east, 81],
      attribution: sat.network === 'eumetsat' ? `Contains modified EUMETSAT Meteosat data ${new Date(img.time).getUTCFullYear()}` : `${sat.name}: ${sat.operator} via NASA GIBS`,
    };
  }
  if (o.radarTiles) {
    sources['lk-radar'] = { type: 'raster', tiles: [o.radarTiles], tileSize: 256, maxzoom: 7 };
  }
  style.sources = { ...style.sources, ...sources };

  // Rasters go under the base map's labels; everything else goes on top.
  const firstSymbol = style.layers.findIndex((l) => l.type === 'symbol');
  const under: LayerSpecification[] = [];
  const fadeOut = (from: number, to: number, start = 1): ExpressionSpecification => [
    'interpolate', ['linear'], ['zoom'], from, start, to, 0,
  ];

  if (o.mapStyle === 'holo') {
    under.push({
      id: 'lk-bluemarble',
      type: 'raster',
      source: 'lk-bluemarble',
      paint: {
        'raster-opacity': fadeOut(6, 9, 0.95),
        'raster-saturation': -0.45,
        'raster-hue-rotate': 12,
        'raster-brightness-max': 0.82,
        'raster-contrast': 0.2,
      },
    });
  }
  if (o.mapStyle === 'ops' && o.lights) {
    under.push({
      id: 'lk-lights',
      type: 'raster',
      source: 'lk-lights',
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.95, 6, 0.75, 9, 0], 'raster-saturation': -0.1 },
    });
  }
  if (o.mapStyle === 'ember') {
    under.push({
      id: 'lk-land-dots',
      type: 'fill',
      source: 'lk-land',
      paint: { 'fill-pattern': 'lk-dot', 'fill-opacity': fadeOut(4, 7, 0.9) },
    });
  }
  if (o.imagery) {
    under.push({ id: 'lk-imagery', type: 'raster', source: 'lk-imagery', paint: { 'raster-opacity': 0.92 } });
  }
  for (const img of o.liveSat ?? []) {
    under.push({
      id: `lk-geo-${img.id}`,
      type: 'raster',
      source: `lk-geo-${img.id}`,
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 0, 1, 6, 0.92, 9, 0.55], 'raster-fade-duration': 0 },
    });
  }
  if (o.radarTiles) {
    under.push({ id: 'lk-radar', type: 'raster', source: 'lk-radar', paint: { 'raster-opacity': 0.7 } });
  }
  style.layers.splice(firstSymbol < 0 ? style.layers.length : firstSymbol, 0, ...under);

  const top: LayerSpecification[] = [];
  if (futuristic && o.coastGlow) {
    top.push(
      {
        id: 'lk-coast-glow',
        type: 'line',
        source: 'lk-coast',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': p.coast,
          'line-width': ['interpolate', ['linear'], ['zoom'], 0, 4, 6, 9],
          'line-blur': ['interpolate', ['linear'], ['zoom'], 0, 3, 6, 7],
          'line-opacity': fadeOut(6, 9, 0.38),
        },
      },
      {
        id: 'lk-coast',
        type: 'line',
        source: 'lk-coast',
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': p.coast,
          'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.7, 6, 1.4],
          'line-opacity': fadeOut(7, 10, 0.95),
        },
      },
    );
  }
  if (o.grid) {
    top.push({
      id: 'lk-grid',
      type: 'line',
      source: 'lk-grid',
      paint: {
        'line-color': p.grid,
        'line-width': ['case', ['==', ['get', 'major'], 1], 1.3, 0.6],
        'line-opacity': fadeOut(5, 8),
        ...(futuristic ? {} : { 'line-dasharray': [2, 3] }),
      },
    });
  }
  if (o.aurora) {
    top.push({
      id: 'lk-aurora',
      type: 'heatmap',
      source: 'lk-aurora',
      maxzoom: 7,
      paint: {
        'heatmap-weight': ['/', ['get', 'p'], 100],
        'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 0, 1.2, 5, 2.5],
        'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, 10, 3, 26, 6, 70],
        'heatmap-opacity': 0.75,
        'heatmap-color': [
          'interpolate', ['linear'], ['heatmap-density'],
          0, 'rgba(0,0,0,0)', 0.15, 'rgba(40,200,120,0.25)', 0.45, 'rgba(60,255,150,0.55)',
          0.75, 'rgba(160,255,120,0.75)', 1, 'rgba(255,120,200,0.85)',
        ],
      },
    });
  }

  top.push(
    { id: 'lk-warnings-fill', type: 'fill', source: 'lk-warnings', paint: { 'fill-color': sev(p), 'fill-opacity': 0.12 } },
    { id: 'lk-warnings-line', type: 'line', source: 'lk-warnings', paint: { 'line-color': sev(p), 'line-width': 1.2, 'line-opacity': 0.8 } },
    { id: 'lk-areas-fill', type: 'fill', source: 'lk-areas', paint: { 'fill-color': p.accent, 'fill-opacity': 0.07 } },
    { id: 'lk-areas-line', type: 'line', source: 'lk-areas', paint: { 'line-color': p.accent, 'line-width': 1.5, 'line-dasharray': [3, 2] } },
    { id: 'lk-draft', type: 'fill', source: 'lk-draft', paint: { 'fill-color': p.accent, 'fill-opacity': 0.14, 'fill-outline-color': p.accent } },
  );
  if (o.tracks) {
    top.push({
      id: 'lk-tracks',
      type: 'line',
      source: 'lk-tracks',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': sev(p), 'line-width': 1.5, 'line-opacity': 0.6, 'line-dasharray': [1, 2] },
    });
  }
  if (o.orbits) {
    top.push({
      id: 'lk-orbits',
      type: 'line',
      source: 'lk-orbits',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['==', ['get', 'selected'], 1], p.accent, p.satellite],
        'line-width': ['case', ['==', ['get', 'selected'], 1], 1.8, 1],
        'line-opacity': ['case', ['==', ['get', 'selected'], 1], 0.9, futuristic ? 0.3 : 0.25],
        'line-dasharray': [2, 3],
      },
    });
  }

  top.push(
    {
      id: 'lk-news-clusters',
      type: 'circle',
      source: 'lk-news',
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': hexA(p.news, futuristic ? 0.16 : 0.85),
        'circle-stroke-color': p.news,
        'circle-stroke-width': 1.2,
        'circle-stroke-opacity': 0.8,
        'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 9 * k, 20, 13 * k, 100, 18 * k, 400, 24 * k],
      },
    },
    ...(style.glyphs
      ? [
          {
            id: 'lk-news-count',
            type: 'symbol' as const,
            source: 'lk-news',
            filter: ['has', 'point_count'] as ExpressionSpecification,
            layout: {
              'text-field': ['get', 'point_count_abbreviated'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 10.5,
              'text-allow-overlap': true,
            },
            paint: { 'text-color': futuristic ? p.news : p.halo },
          } as LayerSpecification,
        ]
      : []),
    {
      id: 'lk-news',
      type: 'symbol',
      source: 'lk-news',
      filter: ['!', ['has', 'point_count']],
      layout: { 'icon-image': 'lk-news', 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.75 * k, 10, k] },
    },
    {
      id: 'lk-quakes',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['==', ['get', 'layer'], 'earthquakes'],
      paint: {
        'circle-color': sev(p),
        'circle-opacity': ['case', ['==', ['get', 'prelim'], 1], 0.45, ['==', ['get', 'recent'], 1], 0.95, 0.75],
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          1, ['*', k, ['interpolate', ['exponential', 1.6], ['get', 'mag'], 2.5, 2, 5, 4.5, 7, 11]],
          8, ['*', k, ['interpolate', ['exponential', 1.6], ['get', 'mag'], 2.5, 5, 5, 10, 7, 22]],
        ],
        'circle-stroke-color': futuristic ? sev(p) : p.halo,
        'circle-stroke-width': futuristic ? 4 : 1,
        'circle-stroke-opacity': futuristic ? 0.25 : 1,
        'circle-blur': futuristic ? 0.15 : 0,
      },
    },
    {
      id: 'lk-events',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['==', ['get', 'layer'], 'events'],
      paint: {
        'circle-color': sev(p),
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 3.5 * k, 8, 6 * k],
        'circle-stroke-color': p.halo,
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'lk-alerts',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['==', ['get', 'layer'], 'alerts'],
      paint: {
        'circle-color': 'rgba(0,0,0,0)',
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          1, ['*', k, ['+', 5, ['*', 2, ['get', 'sev']]]],
          8, ['*', k, ['+', 10, ['*', 3, ['get', 'sev']]]],
        ],
        'circle-stroke-color': sev(p),
        'circle-stroke-width': ['interpolate', ['linear'], ['get', 'sev'], 0, 1.25, 3, 2.75],
      },
    },
    // Tsunami bulletins: a wide, soft ring for the area of concern and a
    // solid centre. Colour is severity, like everything else.
    {
      id: 'lk-tsunami-ring',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['all', ['==', ['get', 'layer'], 'tsunami'], ['>=', ['get', 'sev'], 2]],
      paint: {
        'circle-color': sev(p),
        'circle-opacity': 0.08,
        'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 1, 18 * k, 4, 70 * k, 7, 360 * k],
        'circle-stroke-color': sev(p),
        'circle-stroke-width': 1,
        'circle-stroke-opacity': 0.5,
        'circle-pitch-alignment': 'map',
      },
    },
    {
      id: 'lk-tsunami',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['==', ['get', 'layer'], 'tsunami'],
      paint: {
        'circle-color': p.halo,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 5 * k, 8, 9 * k],
        'circle-stroke-color': sev(p),
        'circle-stroke-width': ['case', ['>=', ['get', 'sev'], 2], 4, 2.5],
      },
    },
    {
      id: 'lk-weather',
      type: 'circle',
      source: 'lk-hazards',
      filter: ['==', ['get', 'layer'], 'weather'],
      paint: {
        'circle-color': sev(p),
        'circle-radius': ['*', k, 4],
        'circle-stroke-color': p.halo,
        'circle-stroke-width': 1.5,
      },
    },
    {
      id: 'lk-cameras',
      type: 'symbol',
      source: 'lk-cameras',
      minzoom: 8,
      layout: { 'icon-image': ['case', ['==', ['get', 'live'], 1], 'lk-camera-live', 'lk-camera'], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.7 * k, 13, k] },
    },
    {
      id: 'lk-cameras-far',
      type: 'circle',
      source: 'lk-cameras',
      maxzoom: 8,
      paint: { 'circle-color': ['case', ['==', ['get', 'live'], 1], '#ff3d4f', p.camera], 'circle-radius': 1.6, 'circle-opacity': 0.7 },
    },
    {
      id: 'lk-mycams',
      type: 'symbol',
      source: 'lk-mycams',
      layout: { 'icon-image': 'lk-mycam', 'icon-allow-overlap': true, 'icon-size': k },
    },
    {
      id: 'lk-aircraft',
      type: 'symbol',
      source: 'lk-aircraft',
      layout: {
        'icon-image': ['case', ['==', ['get', 'ground'], 1], 'lk-plane-ground', 'lk-plane'],
        'icon-rotate': ['get', 'track'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.65 * k, 10, k],
      },
    },
    {
      id: 'lk-ships',
      type: 'symbol',
      source: 'lk-ships',
      minzoom: 3,
      layout: {
        'icon-image': ['case', ['==', ['get', 'moving'], 1], 'lk-ship', 'lk-ship-still'],
        'icon-rotate': ['case', ['==', ['get', 'moving'], 1], ['get', 'dir'], 0],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 3, 0.55 * k, 7, 0.8 * k, 11, k],
      },
    },
    {
      id: 'lk-ships-far',
      type: 'circle',
      source: 'lk-ships',
      maxzoom: 3,
      paint: { 'circle-color': p.ship, 'circle-radius': 1.4, 'circle-opacity': 0.8 },
    },
    {
      id: 'lk-sats-small',
      type: 'circle',
      source: 'lk-sats',
      filter: ['==', ['get', 'small'], 1],
      paint: { 'circle-color': p.satellite, 'circle-radius': ['*', k, 1.6], 'circle-opacity': 0.75 },
    },
    {
      id: 'lk-sats',
      type: 'symbol',
      source: 'lk-sats',
      filter: ['==', ['get', 'small'], 0],
      layout: {
        'icon-image': 'lk-sat',
        'icon-allow-overlap': true,
        'icon-size': ['*', k, 0.9],
        ...(style.glyphs
          ? {
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 10.5,
              'text-offset': [0, 1.3],
              'text-anchor': 'top',
              'text-allow-overlap': false,
              'text-optional': true,
            }
          : {}),
      },
      paint: { 'text-color': p.ink, 'text-halo-color': p.halo, 'text-halo-width': 1.5 },
    },
    {
      id: 'lk-selected',
      type: 'circle',
      source: 'lk-selected',
      paint: {
        'circle-color': 'rgba(0,0,0,0)',
        'circle-radius': 15,
        'circle-stroke-color': futuristic ? p.accent : p.ink,
        'circle-stroke-width': 1.5,
      },
    },
  );
  style.layers.push(...top);
  return style;
}
