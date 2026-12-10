import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MlMap, MapMouseEvent, MapTouchEvent, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Aircraft, AuroraCell, Camera, GeoEvent, NewsItem, Satellite, Ship } from '../../shared/types';
import { t } from '../lib/i18n';
import type { Box } from '../lib/geo';
import { boxPolygon } from '../lib/geo';
import { reducedMotion } from '../lib/motion';
import { groundTrack, positionAt, type SatState } from '../lib/orbits';
import type { Accent } from '../lib/settings';
import type { MyCamera } from '../lib/mycams';
import { drawIcon, isOurIcon, redrawAll } from './icons';
import { BASE_STYLE, paletteFor } from './palette';
import { buildStyle, type MapOptions } from './style';
import { registerGeoProtocol } from './geo';

export type Selection =
  | { kind: 'event'; item: GeoEvent }
  | { kind: 'camera'; item: Camera }
  | { kind: 'mycam'; item: MyCamera }
  | { kind: 'aircraft'; item: Aircraft }
  | { kind: 'ship'; item: Ship }
  | { kind: 'news'; item: NewsItem }
  | { kind: 'satellite'; item: Satellite };

export function selectionId(s: Selection | null): string | null {
  if (!s) return null;
  if (s.kind === 'satellite') return `sat:${s.item.id}`;
  if (s.kind === 'ship') return `ship:${s.item.id}`;
  if (s.kind === 'news') return `news:${s.item.id}`;
  return s.item.id;
}

export interface WatchAreaShape {
  id: string;
  name: string;
  box: Box;
}

export interface View {
  center: [number, number];
  zoom: number;
  bounds: Box;
}

export interface MapHandle {
  flyTo(lon: number, lat: number, zoom?: number): void;
  fitBox(box: Box): void;
  zoomBy(delta: number): void;
  center(): [number, number];
}

interface Props {
  options: MapOptions & { accent: Accent; spin: boolean };
  initial: { center: [number, number]; zoom: number };
  hazards: GeoEvent[];
  cameras: Camera[];
  myCameras: MyCamera[];
  aircraft: Aircraft[];
  ships: Ship[];
  news: NewsItem[];
  satellites: Satellite[];
  aurora: AuroraCell[];
  areas: WatchAreaShape[];
  selected: Selection | null;
  drawing: boolean;
  placing: boolean;
  /** satellite id the camera should stay on, or null */
  follow: string | null;
  onSelect(sel: Selection | null): void;
  onView(view: View): void;
  onAreaDrawn(box: Box): void;
  onPlace(lon: number, lat: number): void;
  onStatus(status: 'loading' | 'ready' | 'failed'): void;
}

const INTERACTIVE = [
  'lk-sats',
  'lk-sats-small',
  'lk-mycams',
  'lk-aircraft',
  'lk-ships',
  'lk-cameras',
  'lk-tsunami',
  'lk-weather',
  'lk-alerts',
  'lk-events',
  'lk-quakes',
  'lk-warnings-fill',
  'lk-news',
  'lk-news-clusters',
] as const;

const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
const pt = (lon: number, lat: number, properties: Record<string, unknown>): GeoJSON.Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [lon, lat] },
});

const shipFeatures = (ships: Ship[]) =>
  fc(
    ships.map((s) =>
      pt(s.lon, s.lat, {
        id: `ship:${s.id}`,
        // Moving ships point where they are going; still ones sit as dots.
        moving: (s.speedKt ?? 0) >= 0.8 ? 1 : 0,
        dir: s.course ?? s.heading ?? 0,
        kind: s.kind,
      }),
    ),
  );

const newsFeatures = (items: NewsItem[]) =>
  fc(items.filter((n) => n.lat !== undefined && n.lon !== undefined).map((n) => pt(n.lon!, n.lat!, { id: `news:${n.id}` })));

const baseCache = new Map<string, StyleSpecification>();
async function baseStyle(url: string): Promise<StyleSpecification> {
  const hit = baseCache.get(url);
  if (hit) return hit;
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`style ${res.status}`);
  const style = (await res.json()) as StyleSpecification;
  if (!style || style.version !== 8 || !Array.isArray(style.layers)) throw new Error('bad style');
  baseCache.set(url, style);
  return style;
}

function fallbackBase(): StyleSpecification {
  return { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#000' } }] };
}

/** A night sky drawn once behind the transparent globe. */
function paintStars(canvas: HTMLCanvasElement) {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.scale(ratio, ratio);
  c.clearRect(0, 0, w, h);
  // A fixed seed, so stars do not jump when the window resizes.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const count = Math.round((w * h) / 2600);
  for (let i = 0; i < count; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = rand() < 0.92 ? 0.5 + rand() * 0.6 : 1 + rand() * 0.9;
    c.globalAlpha = 0.25 + rand() * 0.6;
    c.fillStyle = rand() < 0.85 ? '#dfefff' : '#ffe3c4';
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
}

export const MapView = forwardRef<MapHandle, Props>(function MapView(props, ref) {
  const container = useRef<HTMLDivElement>(null);
  const stars = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const palette = useRef(paletteFor(props.options.mapStyle, props.options.accent));
  const satStates = useRef(new Map<string, SatState>());
  const spinning = useRef(false);
  const lookup = useRef({
    events: new Map<string, GeoEvent>(),
    cameras: new Map<string, Camera>(),
    mycams: new Map<string, MyCamera>(),
    aircraft: new Map<string, Aircraft>(),
    ships: new Map<string, Ship>(),
    news: new Map<string, NewsItem>(),
    sats: new Map<string, Satellite>(),
  });

  const set = (id: string, data: GeoJSON.FeatureCollection) => {
    const src = mapRef.current?.getSource(id) as GeoJSONSource | undefined;
    src?.setData(data);
  };

  const pushHazards = () => {
    const p = latest.current;
    const now = Date.now();
    set(
      'lk-hazards',
      fc(
        p.hazards.map((e) =>
          pt(e.lon, e.lat, {
            id: e.id,
            layer: e.layer,
            sev: e.severity,
            mag: e.layer === 'earthquakes' ? (e.magnitude ?? 2.5) : 0,
            recent: now - e.time < 3 * 3600_000 ? 1 : 0,
            prelim: e.verification === 'preliminary' ? 1 : 0,
          }),
        ),
      ),
    );
    set(
      'lk-tracks',
      fc(
        p.hazards
          .filter((e) => e.track && e.track.length > 1)
          .map((e) => ({ type: 'Feature', properties: { id: e.id, sev: e.severity }, geometry: { type: 'LineString', coordinates: e.track! } })),
      ),
    );
    set(
      'lk-warnings',
      fc(
        p.hazards
          .filter((e) => e.area && e.area.length > 3)
          .map((e) => ({ type: 'Feature', properties: { id: e.id, sev: e.severity }, geometry: { type: 'Polygon', coordinates: [e.area!] } })),
      ),
    );
  };

  const pushSats = () => {
    const p = latest.current;
    const now = new Date();
    const states = new Map<string, SatState>();
    const points: GeoJSON.Feature[] = [];
    for (const s of p.satellites) {
      const st = positionAt(s, now);
      if (!st) continue;
      states.set(s.id, st);
      const small = s.group === 'starlink' || s.group === 'navigation' ? 1 : 0;
      points.push(pt(st.lon, st.lat, { id: `sat:${s.id}`, small, label: s.group === 'stations' ? (s.id === '25544' ? 'ISS' : s.name) : '' }));
    }
    satStates.current = states;
    set('lk-sats', fc(points));
  };

  const pushOrbits = () => {
    const p = latest.current;
    const now = new Date();
    const sel = p.selected?.kind === 'satellite' ? p.selected.item.id : null;
    const lines: GeoJSON.Feature[] = [];
    for (const s of p.satellites) {
      const show = s.id === sel || s.group === 'stations' || (s.group === 'science' && !sel);
      if (!show) continue;
      const coords = groundTrack(s, now, s.id === sel ? undefined : 50);
      if (coords.length > 1) lines.push({ type: 'Feature', properties: { selected: s.id === sel ? 1 : 0 }, geometry: { type: 'LineString', coordinates: coords } });
    }
    set('lk-orbits', fc(lines));
  };

  const pushSelected = () => {
    const s = latest.current.selected;
    let coords: [number, number] | null = null;
    if (s?.kind === 'satellite') {
      const st = satStates.current.get(s.item.id);
      if (st) coords = [st.lon, st.lat];
    } else if (s && s.item.lon !== undefined && s.item.lat !== undefined) coords = [s.item.lon, s.item.lat];
    set('lk-selected', coords ? fc([pt(coords[0], coords[1], {})]) : empty);
  };

  const pushAll = () => {
    const p = latest.current;
    pushHazards();
    set('lk-cameras', fc(p.cameras.map((c) => pt(c.lon, c.lat, { id: c.id, live: c.live ? 1 : 0 }))));
    set('lk-mycams', fc(p.myCameras.map((c) => pt(c.lon, c.lat, { id: c.id }))));
    set('lk-aircraft', fc(p.aircraft.map((a) => pt(a.lon, a.lat, { id: a.id, track: a.track ?? 0, ground: a.onGround ? 1 : 0 }))));
    set('lk-ships', shipFeatures(p.ships));
    set('lk-news', newsFeatures(p.news));
    set('lk-aurora', fc(p.aurora.map((a) => pt(a.lon, a.lat, { p: a.p }))));
    set(
      'lk-areas',
      fc(p.areas.map((a) => ({ type: 'Feature', properties: { id: a.id }, geometry: { type: 'Polygon', coordinates: boxPolygon(a.box) } }))),
    );
    pushSats();
    pushOrbits();
    pushSelected();
  };

  const applyStyle = async (map: MlMap) => {
    const o = latest.current.options;
    const p = paletteFor(o.mapStyle, o.accent);
    palette.current = p;
    let base: StyleSpecification;
    let ok = true;
    try {
      base = await baseStyle(BASE_STYLE[o.mapStyle]);
    } catch {
      base = fallbackBase();
      ok = false;
    }
    if (mapRef.current !== map) return ok;
    map.setStyle(buildStyle(base, p, o), { diff: true });
    redrawAll(map, p);
    map.once('styledata', pushAll);
    if (stars.current) {
      stars.current.hidden = !(p.futuristic && o.stars && o.projection === 'globe');
      if (!stars.current.hidden) paintStars(stars.current);
    }
    return ok;
  };

  // --- create the map once -------------------------------------------------
  useEffect(() => {
    if (!container.current) return;
    let cancelled = false;
    latest.current.onStatus('loading');
    registerGeoProtocol();
    const map = new maplibregl.Map({
      container: container.current,
      style: fallbackBase(),
      center: latest.current.initial.center,
      zoom: latest.current.initial.zoom,
      attributionControl: false,
      maxPitch: 0,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      fadeDuration: 0,
      canvasContextAttributes: { alpha: true, antialias: true },
    });
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();

    // Our icons are drawn the first time a layer asks for them. A few base
    // map layers ask for icons the sprite lacks; they get an empty one.
    map.setMissingStyleImageResolver((id) => {
      if (map.hasImage(id)) return;
      if (isOurIcon(id)) drawIcon(map, id, palette.current);
      else map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });

    const emitView = () => {
      if (spinning.current) return;
      const b = map.getBounds();
      const c = map.getCenter();
      latest.current.onView({ center: [c.lng, c.lat], zoom: map.getZoom(), bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] });
    };
    map.on('moveend', emitView);
    map.on('style.load', pushAll);

    applyStyle(map).then((ok) => {
      if (cancelled) return;
      if (!ok) latest.current.onStatus('failed');
      const done = () => {
        if (cancelled) return;
        if (ok) latest.current.onStatus('ready');
        emitView();
      };
      // The style is in place once MapLibre has parsed it; tiles keep
      // streaming in after that, which is not worth a loading notice.
      if (map.isStyleLoaded()) done();
      else map.once('styledata', done);
    });

    // Clicks: pick the most specific thing under the pointer.
    map.on('click', (e: MapMouseEvent) => {
      const P = latest.current;
      if (P.drawing) return;
      if (P.placing) return P.onPlace(e.lngLat.lng, e.lngLat.lat);
      const pad = 8;
      const layers = INTERACTIVE.filter((l) => map.getLayer(l));
      const hits = map.queryRenderedFeatures([[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]], { layers: [...layers] });
      const order = (id: string) => INTERACTIVE.indexOf(id as (typeof INTERACTIVE)[number]);
      hits.sort((a, b) => order(a.layer.id) - order(b.layer.id));
      const top = hits[0];
      // A group of headlines: zoom in until it splits.
      if (top?.layer.id === 'lk-news-clusters') {
        const src = map.getSource('lk-news') as GeoJSONSource | undefined;
        const cid = top.properties?.cluster_id as number | undefined;
        const geom = top.geometry as GeoJSON.Point;
        if (src && cid !== undefined) {
          src.getClusterExpansionZoom(cid).then((z) => {
            const [lon, lat] = geom.coordinates;
            if (reducedMotion()) map.jumpTo({ center: [lon, lat], zoom: z });
            else map.easeTo({ center: [lon, lat], zoom: z, duration: 500 });
          }).catch(() => {});
        }
        return;
      }
      const id = top?.properties?.id as string | undefined;
      const L = lookup.current;
      if (!id) return P.onSelect(null);
      if (id.startsWith('news:')) {
        const n = L.news.get(id.slice(5));
        return P.onSelect(n ? { kind: 'news', item: n } : null);
      }
      if (id.startsWith('ship:')) {
        const sh = L.ships.get(id.slice(5));
        return P.onSelect(sh ? { kind: 'ship', item: sh } : null);
      }
      if (id.startsWith('sat:')) {
        const s = L.sats.get(id.slice(4));
        return P.onSelect(s ? { kind: 'satellite', item: s } : null);
      }
      const ev = L.events.get(id);
      if (ev) return P.onSelect({ kind: 'event', item: ev });
      const mine = L.mycams.get(id);
      if (mine) return P.onSelect({ kind: 'mycam', item: mine });
      const cam = L.cameras.get(id);
      if (cam) return P.onSelect({ kind: 'camera', item: cam });
      const ac = L.aircraft.get(id);
      if (ac) return P.onSelect({ kind: 'aircraft', item: ac });
      P.onSelect(null);
    });

    for (const l of INTERACTIVE) {
      map.on('mouseenter', l, () => {
        if (!latest.current.drawing && !latest.current.placing) map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', l, () => {
        if (!latest.current.drawing && !latest.current.placing) map.getCanvas().style.cursor = '';
      });
    }

    // Drawing a watch area: press, drag, release.
    let start: maplibregl.LngLat | null = null;
    const draftBox = (a: maplibregl.LngLat, b: maplibregl.LngLat): Box => [
      Math.max(-180, Math.min(a.lng, b.lng)),
      Math.max(-85, Math.min(a.lat, b.lat)),
      Math.min(180, Math.max(a.lng, b.lng)),
      Math.min(85, Math.max(a.lat, b.lat)),
    ];
    const setDraft = (box: Box | null) =>
      set('lk-draft', box ? fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: boxPolygon(box) } }]) : empty);
    const down = (e: MapMouseEvent | MapTouchEvent) => {
      if (!latest.current.drawing) return;
      e.preventDefault();
      start = e.lngLat;
    };
    const move = (e: MapMouseEvent | MapTouchEvent) => {
      if (start) setDraft(draftBox(start, e.lngLat));
    };
    const up = (e: MapMouseEvent | MapTouchEvent) => {
      if (!start) return;
      const box = draftBox(start, e.lngLat);
      start = null;
      setDraft(null);
      if (box[2] - box[0] > 0.01 && box[3] - box[1] > 0.01) latest.current.onAreaDrawn(box);
    };
    map.on('mousedown', down);
    map.on('mousemove', move);
    map.on('mouseup', up);
    map.on('touchstart', down);
    map.on('touchmove', move);
    map.on('touchend', up);

    const onResize = () => {
      if (stars.current && !stars.current.hidden) paintStars(stars.current);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      map.remove();
      mapRef.current = null;
    };
    // The map is created once; later prop changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- settings: rebuild the style, MapLibre applies only the difference ----
  const o = props.options;
  const styleKey = [o.mapStyle, o.accent, o.projection, o.grid, o.countryLabels, o.placeLabels, o.otherLabels, o.markerSize, o.lights, o.coastGlow, o.stars, o.orbits, o.tracks, o.radarTiles, o.imagery, o.aurora, o.lang, (o.liveSat ?? []).map((g) => `${g.id}@${g.time}@${g.west}_${g.east}`).join(',')].join('|');
  const firstKey = useRef(styleKey);
  useEffect(() => {
    if (firstKey.current === styleKey) return;
    firstKey.current = styleKey;
    const map = mapRef.current;
    if (map) applyStyle(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleKey]);

  // --- data updates ----------------------------------------------------------
  useEffect(() => {
    lookup.current.events = new Map(props.hazards.map((e) => [e.id, e]));
    pushHazards();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.hazards]);
  useEffect(() => {
    lookup.current.cameras = new Map(props.cameras.map((c) => [c.id, c]));
    set('lk-cameras', fc(props.cameras.map((c) => pt(c.lon, c.lat, { id: c.id, live: c.live ? 1 : 0 }))));
  }, [props.cameras]);
  useEffect(() => {
    lookup.current.mycams = new Map(props.myCameras.map((c) => [c.id, c]));
    set('lk-mycams', fc(props.myCameras.map((c) => pt(c.lon, c.lat, { id: c.id }))));
  }, [props.myCameras]);
  useEffect(() => {
    lookup.current.aircraft = new Map(props.aircraft.map((a) => [a.id, a]));
    set('lk-aircraft', fc(props.aircraft.map((a) => pt(a.lon, a.lat, { id: a.id, track: a.track ?? 0, ground: a.onGround ? 1 : 0 }))));
  }, [props.aircraft]);
  useEffect(() => {
    lookup.current.news = new Map(props.news.map((x) => [x.id, x]));
    set('lk-news', newsFeatures(props.news));
  }, [props.news]);
  useEffect(() => {
    lookup.current.ships = new Map(props.ships.map((x) => [x.id, x]));
    set('lk-ships', shipFeatures(props.ships));
  }, [props.ships]);
  useEffect(() => {
    set('lk-aurora', fc(props.aurora.map((a) => pt(a.lon, a.lat, { p: a.p }))));
  }, [props.aurora]);
  useEffect(() => {
    set('lk-areas', fc(props.areas.map((a) => ({ type: 'Feature', properties: { id: a.id }, geometry: { type: 'Polygon', coordinates: boxPolygon(a.box) } }))));
  }, [props.areas]);

  // Satellites move every second; orbits are redrawn every half minute.
  useEffect(() => {
    lookup.current.sats = new Map(props.satellites.map((s) => [s.id, s]));
    pushSats();
    pushOrbits();
    pushSelected();
    if (!props.satellites.length) return;
    const a = setInterval(() => {
      pushSats();
      if (latest.current.selected?.kind === 'satellite') pushSelected();
    }, 1000);
    const b = setInterval(pushOrbits, 30_000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.satellites]);

  useEffect(() => {
    pushSelected();
    if (props.satellites.length) pushOrbits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selected]);

  // --- follow a satellite: keep it in the middle of the view -----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.follow) return;
    const step = () => {
      const st = satStates.current.get(props.follow!);
      if (!st) return;
      if (reducedMotion()) map.jumpTo({ center: [st.lon, st.lat] });
      else map.easeTo({ center: [st.lon, st.lat], duration: 950, easing: (t) => t });
    };
    step();
    const t = setInterval(step, 1000);
    return () => clearInterval(t);
  }, [props.follow]);

  // --- slow spin of the globe while nobody is touching it --------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !o.spin || o.projection !== 'globe' || reducedMotion()) return;
    let frame = 0;
    let last = performance.now();
    let idleSince = performance.now();
    const touch = () => {
      idleSince = performance.now();
      if (spinning.current) {
        spinning.current = false;
        map.fire('moveend');
      }
    };
    const events = ['mousedown', 'touchstart', 'wheel', 'dragstart'] as const;
    for (const ev of events) map.on(ev, touch);
    const canvas = map.getCanvas();
    canvas.addEventListener('keydown', touch);
    const tick = (t: number) => {
      const dt = Math.min(100, t - last);
      last = t;
      const busy = latest.current.drawing || latest.current.placing || latest.current.selected || latest.current.follow;
      if (!busy && t - idleSince > 6000 && map.getZoom() < 3.2 && !map.isMoving()) {
        spinning.current = true;
        const c = map.getCenter();
        map.jumpTo({ center: [c.lng + dt * 0.0035, c.lat] });
      } else if (spinning.current && busy) {
        touch();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      for (const ev of events) map.off(ev, touch);
      canvas.removeEventListener('keydown', touch);
      spinning.current = false;
    };
  }, [o.spin, o.projection, o.mapStyle]);

  // --- drawing and placing ---------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (props.drawing) {
      map.dragPan.disable();
      map.boxZoom.disable();
    } else {
      map.dragPan.enable();
      map.boxZoom.enable();
    }
    map.getCanvas().style.cursor = props.drawing || props.placing ? 'crosshair' : '';
  }, [props.drawing, props.placing]);

  useImperativeHandle(ref, () => ({
    flyTo(lon, lat, zoom) {
      const map = mapRef.current;
      if (!map) return;
      spinning.current = false;
      const z = zoom ?? Math.max(map.getZoom(), 5);
      if (reducedMotion()) map.jumpTo({ center: [lon, lat], zoom: z });
      else map.flyTo({ center: [lon, lat], zoom: z, speed: 1.4, curve: 1.3, essential: true });
    },
    fitBox(box) {
      const map = mapRef.current;
      if (!map) return;
      spinning.current = false;
      map.fitBounds([[box[0], box[1]], [box[2], box[3]]], { padding: 48, duration: reducedMotion() ? 0 : 900, maxZoom: 11 });
    },
    zoomBy(delta) {
      const map = mapRef.current;
      if (!map) return;
      map.easeTo({ zoom: map.getZoom() + delta, duration: reducedMotion() ? 0 : 250 });
    },
    center() {
      const c = mapRef.current?.getCenter();
      return c ? [c.lng, c.lat] : [0, 0];
    },
  }));

  return (
    <>
      <canvas ref={stars} className="stars" hidden aria-hidden="true" />
      <div ref={container} className="map" role="application" aria-label={t('Map. Use arrow keys to pan and plus or minus to zoom.')} />
    </>
  );
});
