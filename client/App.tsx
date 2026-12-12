import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AudioLines, Bell, LayoutGrid, LocateFixed, Minus, Plus, Search, Settings2 } from 'lucide-react';
import type { Aircraft, Camera, GeoEvent, NewsItem, Satellite, Severity, Ship, SourceHealth, SourceId } from '../shared/types';
import { api } from './lib/api';
import { logEvent } from './lib/activity';
import { isRtl, resolveLang, setLang, t, tn, tTitle } from './lib/i18n';
import { ago, clock, configureFormat, int, kpLabel } from './lib/format';
import { GEO_SATS } from '../shared/geo';
import { inBox, isBox, type Box } from './lib/geo';
import { forceReducedMotion } from './lib/motion';
import { isMyCameraList, type MyCamera } from './lib/mycams';
import { sanitizeSettings, type Settings } from './lib/settings';
import { usePoll } from './lib/usePoll';
import { vault } from './lib/vault';
import { areaGeoJson, isStringList, isWatchAreaList, matchAlerts, newId, type AreaAlert, type WatchArea } from './lib/watch';
import { Logo } from './brand/Logo';
import { MapView, selectionId, type MapHandle, type Selection, type View } from './map/MapView';
import { PLACES, REGIONS } from './places';
import { Areas } from './components/Areas';
import { Detail, type CameraExtras } from './components/Detail';
import { CameraWall } from './components/CameraWall';
import { isApiKeys, setApiKeys, type ApiKeys, type KeySource } from './lib/apikeys';
import { isPinList, kmBetween, MAX_PINS, movePin, nearbyCameras, nearbyEvents, nearbyNews, pinMany, searchCameras, togglePin, type PinnedCamera } from './lib/pins';
import { Feed } from './components/Feed';
import { Fresh } from './components/Fresh';
import { LAYER_INFO, Layers, sanitizeLayers, type LayerKey, type LayerState } from './components/Layers';
import { Mark } from './components/Mark';
import { filterNews, News } from './components/News';
import { MyCameras } from './components/MyCameras';
import { Sightings } from './components/Sightings';
import { useVision, type VisionAlert } from './lib/vision/useVision';
import { labelName } from './lib/vision/labels';
import { searchSightings } from './lib/vision/sightings';
import { Palette, type Command } from './components/Palette';
import { SettingsPanel } from './components/Settings';
import { Sources } from './components/Sources';
import { RANGE_MS, Timeline, type Range } from './components/Timeline';
import { sanitizePrefs, type Saved } from './Gate';
import { Assistant, type Exchange } from './components/Assistant';
import { parse, type Intent } from './lib/assistant/intents';
import { biggest, briefing, findPlace, findSatellite, headlines, help, near, newsNear, satelliteNow } from './lib/assistant/answers';
import { canListen, hush, listen, speak } from './lib/assistant/speech';

type Tab = 'latest' | 'news' | 'sightings' | 'layers' | 'areas' | 'sources';
type Layout = 'wide' | 'medium' | 'narrow';

function useLayout(): Layout {
  const get = (): Layout =>
    window.matchMedia('(min-width: 1180px)').matches ? 'wide' : window.matchMedia('(min-width: 760px)').matches ? 'medium' : 'narrow';
  const [layout, setLayout] = useState(get);
  useEffect(() => {
    const on = () => setLayout(get());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return layout;
}

function useSystemDark(): boolean {
  const mq = '(prefers-color-scheme: dark)';
  const [dark, setDark] = useState(() => window.matchMedia(mq).matches);
  useEffect(() => {
    const m = window.matchMedia(mq);
    const on = () => setDark(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return dark;
}

function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** Map position lives in the address, so a link opens the same view. */
function readHash(): { center: [number, number]; zoom: number } | null {
  const m = window.location.hash.match(/^#@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  const zoom = Number(m[3]);
  if (Math.abs(lat) > 85 || Math.abs(lon) > 180 || zoom < 0 || zoom > 20) return null;
  return { center: [lon, lat], zoom };
}

const CONFIRMED = new Set(['reviewed', 'official', 'corroborated', 'curated']);

export function App({ saved, canSave }: { saved: Saved; canSave: boolean }) {
  const layout = useLayout();
  const now = useNow();
  const systemDark = useSystemDark();
  const mapRef = useRef<MapHandle>(null);
  const vaultState = useSyncExternalStore((fn) => vault.subscribe(fn), () => vault.state);
  const vaultMode = useSyncExternalStore((fn) => vault.subscribe(fn), () => vault.mode);

  // --- saved state (encrypted at rest) --------------------------------------
  const [settings, setSettings] = useState<Settings>(saved.settings);
  const [layers, setLayers] = useState<LayerState>(saved.layers);
  const [range, setRange] = useState<Range>(saved.range);
  const [minSeverity, setMinSeverity] = useState<Severity>(saved.minSeverity);
  const [inViewOnly, setInViewOnly] = useState(saved.inViewOnly);
  const [notifyOn, setNotifyOn] = useState(saved.notify);
  const [areas, setAreas] = useState<WatchArea[]>(saved.areas);
  const [seen, setSeen] = useState<Set<string>>(() => new Set(saved.seen));
  const [myCams, setMyCams] = useState<MyCamera[]>(saved.mycams);
  const [pins, setPins] = useState<PinnedCamera[]>(saved.pins);
  const [ownKeys, setOwnKeys] = useState<ApiKeys>(saved.apikeys);
  // The request helpers read the keys directly; set them before anything polls.
  setApiKeys(ownKeys);

  const prefs = useMemo(
    () => ({ settings, layers, range, minSeverity, inViewOnly, notify: notifyOn }),
    [settings, layers, range, minSeverity, inViewOnly, notifyOn],
  );
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current || !canSave) return;
    const t = setTimeout(() => vault.put('prefs', prefs), 400);
    return () => clearTimeout(t);
  }, [prefs, canSave]);
  useEffect(() => {
    if (mounted.current && canSave) vault.put('areas', areas);
  }, [areas, canSave]);
  useEffect(() => {
    if (mounted.current && canSave) vault.put('mycams', myCams);
  }, [myCams, canSave]);
  useEffect(() => {
    if (mounted.current && canSave) vault.put('pins', pins);
  }, [pins, canSave]);
  useEffect(() => {
    if (mounted.current && canSave) vault.put('apikeys', ownKeys);
  }, [ownKeys, canSave]);
  useEffect(() => {
    mounted.current = true;
  }, []);

  // Lock again after the chosen idle time (only matters with a passphrase).
  useEffect(() => {
    vault.setAutoLock(settings.autoLock);
  }, [settings.autoLock]);
  // Any use of the page counts as activity for the idle lock.
  useEffect(() => {
    const touch = () => vault.touch();
    const opts = { passive: true, capture: true } as const;
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(ev, touch, opts);
    return () => {
      for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.removeEventListener(ev, touch, opts);
    };
  }, []);

  // --- activity log: what changed, as it changes ------------------------------
  const prevLog = useRef({ settings, layers, myCams, areas });
  useEffect(() => {
    const prev = prevLog.current;
    prevLog.current = { settings, layers, myCams, areas };
    if (prev.settings !== settings) {
      const changed = (Object.keys(settings) as (keyof Settings)[]).filter((k) => JSON.stringify(settings[k]) !== JSON.stringify(prev.settings[k]));
      if (changed.length) logEvent('settings.change', changed.map((k) => `${k}=${String(settings[k]).slice(0, 40)}`).join(', '));
    }
    if (prev.layers !== layers) {
      for (const k of Object.keys(layers) as (keyof LayerState)[]) if (layers[k] !== prev.layers[k]) logEvent(layers[k] ? 'layer.on' : 'layer.off', k);
    }
    if (prev.myCams !== myCams) {
      const before = new Map(prev.myCams.map((c) => [c.id, c]));
      const after = new Map(myCams.map((c) => [c.id, c]));
      for (const c of myCams) {
        const o = before.get(c.id);
        if (!o) {
          logEvent('camera.add', c.name);
          continue;
        }
        if (!!o.vision?.on !== !!c.vision?.on) logEvent(c.vision?.on ? 'camera.recognition.on' : 'camera.recognition.off', c.name);
        if (!!o.vision?.plates !== !!c.vision?.plates) logEvent(c.vision?.plates ? 'camera.plates.on' : 'camera.plates.off', c.name);
        if ((o.vision?.alerts ?? []).join('|') !== (c.vision?.alerts ?? []).join('|')) logEvent('camera.alerts', `${c.name}: ${(c.vision?.alerts ?? []).join(', ')}`);
        if (o.vision?.every !== c.vision?.every && c.vision) logEvent('camera.every', `${c.name}: ${c.vision.every}s`);
      }
      for (const c of prev.myCams) if (!after.has(c.id)) logEvent('camera.remove', c.name);
    }
    if (prev.areas !== areas) {
      const before = new Set(prev.areas.map((a) => a.id));
      const after = new Set(areas.map((a) => a.id));
      for (const a of areas) if (!before.has(a.id)) logEvent('area.add', a.name);
      for (const a of prev.areas) if (!after.has(a.id)) logEvent('area.remove', a.name);
    }
  }, [settings, layers, myCams, areas]);

  const theme = settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme;
  // Formatting and motion preferences are module-level, so set them during
  // render; they must be in place before children format anything.
  const lang = resolveLang(settings.language);
  setLang(lang);
  configureFormat({ clock: settings.clock, hour24: settings.hour24, units: settings.units });
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.density = settings.density;
    root.dataset.map = settings.mapStyle;
    root.dataset.accent = settings.accent;
    root.lang = lang;
    root.dir = isRtl() ? 'rtl' : 'ltr';
    document.title = lang === 'ar' ? 'مرصد' : 'Marsad';
    forceReducedMotion(settings.motion === 'reduced');
  }, [theme, settings, lang]);

  const [playhead, setPlayhead] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [initial] = useState(
    () =>
      readHash() ?? {
        center: [40, 20] as [number, number],
        zoom: window.innerWidth >= 1180 ? 2.05 : window.innerWidth >= 760 ? 1.8 : 1.15,
      },
  );
  const [view, setView] = useState<View>({ center: initial.center, zoom: initial.zoom, bounds: [-180, -85, 180, 85] });
  const [mapStatus, setMapStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [tab, setTab] = useState<Tab>('latest');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placed, setPlaced] = useState<[number, number] | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'events' | 'news' | 'sightings'>('events');
  const [sightQuery, setSightQuery] = useState('');
  const [sightUnread, setSightUnread] = useState(0);
  const [listening, setListening] = useState(false);
  const [log, setLog] = useState<Exchange[]>([]);
  const [follow, setFollow] = useState<string | null>(null);
  const [wallOpen, setWallOpen] = useState(false);
  // The search the wall opens with; `at` lets the same words be asked for twice.
  const [wallQuery, setWallQuery] = useState<{ text: string; at: number } | undefined>(undefined);
  const [paletteQuery, setPaletteQuery] = useState('');

  // --- data -------------------------------------------------------------
  const health = usePoll(api.health, 30_000);
  const config = usePoll(api.config, 30 * 60_000);
  const quakes = usePoll(api.earthquakes, 60_000);
  const tsunami = usePoll(api.tsunami, 60_000);
  const events = usePoll(api.events, 5 * 60_000);
  const alerts = usePoll(api.alerts, 5 * 60_000);
  const weather = usePoll(api.weather, 5 * 60_000);
  const space = usePoll(api.space, 15 * 60_000);
  // The camera list is also needed to search cameras and to find ones nearby,
  // so it loads whenever any of those is in use, not only with the layer on.
  const wantCatalog = layers.cameras || paletteOpen || wallOpen || selection?.kind === 'camera';
  const cameras = usePoll(api.cameras, 5 * 60_000, wantCatalog);
  const sats = usePoll(api.satellites, 60 * 60_000, layers.satellites);
  const aurora = usePoll(api.aurora, 10 * 60_000, layers.aurora);
  const geo = usePoll(api.geo, 5 * 60_000, layers.live);
  const radar = usePoll(api.radar, 5 * 60_000, layers.radar && config.data?.radar === true);
  const shipsOn = layers.ships && config.data?.ships === true;
  const shipData = usePoll(api.ships, 60_000, shipsOn);
  const newsOn = config.data?.news === true;
  const newsData = usePoll(api.news, 5 * 60_000, newsOn);
  const newsItems = useMemo<NewsItem[]>(() => newsData.data?.items ?? [], [newsData.data]);

  const aircraftBox = useMemo<Box | null>(() => {
    if (!layers.aircraft || view.zoom < 5) return null;
    const [w, s, e, n] = view.bounds;
    const [cx, cy] = view.center;
    const box: Box = [
      Math.max(-180, Math.max(w, cx - 19.5)),
      Math.max(-90, Math.max(s, cy - 14.5)),
      Math.min(180, Math.min(e, cx + 19.5)),
      Math.min(90, Math.min(n, cy + 14.5)),
    ];
    return box.map((v) => Math.round(v * 4) / 4) as Box;
  }, [layers.aircraft, view]);
  const aircraft = usePoll((sig) => api.aircraft(aircraftBox!, sig), 15_000, aircraftBox !== null, aircraftBox?.join(','));

  // Windy webcams: loaded for the area in view once zoomed in to a region.
  const webcamsAvailable = config.data?.webcams === true || Boolean(ownKeys.windy);
  const webcamsOn = layers.webcams && webcamsAvailable;
  const webcamBox = useMemo<Box | null>(() => {
    if (!webcamsOn || view.zoom < 6) return null;
    const [w, s, e, n] = view.bounds;
    const [cx, cy] = view.center;
    const box: Box = [
      Math.max(-180, Math.max(w, cx - 5.9)),
      Math.max(-90, Math.max(s, cy - 4.4)),
      Math.min(180, Math.min(e, cx + 5.9)),
      Math.min(90, Math.min(n, cy + 4.4)),
    ];
    // Snap to whole degrees so small pans reuse the same request.
    return [Math.floor(box[0]), Math.floor(box[1]), Math.ceil(box[2]), Math.ceil(box[3])].map((v, i) =>
      i % 2 ? Math.max(-90, Math.min(90, v)) : Math.max(-180, Math.min(180, v)),
    ) as Box;
  }, [webcamsOn, view]);
  const webcams = usePoll((sig) => api.webcams(webcamBox!, sig), 5 * 60_000, webcamBox !== null, `${webcamBox?.join(',')}|${ownKeys.windy ? ownKeys.windy.slice(-6) : 'shared'}`);
  // Road cameras the person unlocked with their own 511 or QLDTraffic keys.
  const cameraKeySig = (['on', 'ab', 'ak', 'id', 'qld'] as const).map((k) => (ownKeys[k] ? `${k}:${ownKeys[k]!.slice(-6)}` : '')).join('|');
  const hasCameraKeys = cameraKeySig.replace(/\|/g, '') !== '';
  const ownCams = usePoll(api.ownCameras, 30 * 60_000, hasCameraKeys && (layers.cameras || paletteOpen || wallOpen || selection?.kind === 'camera'), cameraKeySig);
  const shownCameras = useMemo<Camera[]>(
    () => [
      ...(layers.cameras ? (cameras.data?.items ?? []) : []),
      ...(layers.cameras && hasCameraKeys ? (ownCams.data?.items ?? []) : []),
      ...(webcamBox ? (webcams.data?.items ?? []) : []),
    ],
    [layers.cameras, cameras.data, hasCameraKeys, ownCams.data, webcamBox, webcams.data],
  );

  // Every public camera this browser knows about, for search and "nearby".
  const catalog = useMemo<Camera[]>(() => {
    const road = cameras.data?.items ?? [];
    const own = hasCameraKeys ? (ownCams.data?.items ?? []) : [];
    const wy = webcams.data?.items ?? [];
    return own.length || wy.length ? [...road, ...own, ...wy] : road;
  }, [cameras.data, hasCameraKeys, ownCams.data, webcams.data]);

  const healthMap = useMemo(() => {
    const m = new Map<SourceId, SourceHealth>();
    for (const s of health.data?.sources ?? []) m.set(s.id, s);
    if (aircraft.data?.source) m.set('adsb', aircraft.data.source);
    if (webcams.data?.source) m.set('windy', webcams.data.source);
    if (shipData.data?.source) m.set('ais', shipData.data.source);
    return m;
  }, [health.data, aircraft.data, shipData.data, webcams.data]);

  const confirmedOnly = settings.reports === 'confirmed';
  const keep = useCallback(
    (e: GeoEvent) =>
      (!confirmedOnly || CONFIRMED.has(e.verification)) &&
      (e.layer !== 'earthquakes' || (e.magnitude ?? 0) >= settings.minQuake) &&
      (e.layer !== 'alerts' || settings.minorAlerts || e.severity > 0) &&
      (e.layer !== 'weather' || !e.expires || e.expires > Date.now()),
    [confirmedOnly, settings.minQuake, settings.minorAlerts],
  );

  const allHazards = useMemo<GeoEvent[]>(() => {
    const out: GeoEvent[] = [];
    if (layers.earthquakes) out.push(...(quakes.data?.items ?? []));
    if (layers.tsunami) out.push(...(tsunami.data?.items ?? []));
    if (layers.events) out.push(...(events.data?.items ?? []));
    if (layers.alerts) out.push(...(alerts.data?.items ?? []));
    if (layers.weather) out.push(...(weather.data?.items ?? []));
    return out.filter(keep);
  }, [layers, quakes.data, tsunami.data, events.data, alerts.data, weather.data, keep]);

  const held = useMemo(
    () => (confirmedOnly && layers.earthquakes ? (quakes.data?.items ?? []).filter((e) => e.verification === 'preliminary').length : 0),
    [confirmedOnly, layers.earthquakes, quakes.data],
  );

  // Earthquakes are moments, so they follow the time window. Fires, storms,
  // alerts and warnings are ongoing, so they stay up until the playhead is
  // before their latest report.
  const head = playhead ?? now;
  const windowStart = now - RANGE_MS[range];
  const mapHazards = useMemo(
    () => allHazards.filter((e) => (e.layer === 'earthquakes' ? e.time >= windowStart && e.time <= head : e.time <= head)),
    [allHazards, windowStart, head],
  );

  const feed = useMemo(
    () =>
      mapHazards
        .filter((e) => e.severity >= minSeverity)
        .filter((e) => !inViewOnly || inBox(e.lon, e.lat, view.bounds))
        .sort((a, b) => b.time - a.time),
    [mapHazards, minSeverity, inViewOnly, view.bounds],
  );

  const satellites = useMemo<Satellite[]>(
    () => (layers.satellites ? (sats.data?.items ?? []).filter((s) => settings.starlink || s.group !== 'starlink') : []),
    [layers.satellites, sats.data, settings.starlink],
  );

  const ships = useMemo<Ship[]>(
    () => (shipsOn ? (shipData.data?.items ?? []).filter((s) => settings.ships === 'all' || (s.speedKt ?? 0) >= 0.8) : []),
    [shipsOn, shipData.data, settings.ships],
  );

  const counts: Partial<Record<LayerKey, number>> = {
    news: newsOn && layers.news ? newsItems.filter((n) => n.lat !== undefined).length : undefined,
    earthquakes: mapHazards.filter((e) => e.layer === 'earthquakes').length,
    tsunami: mapHazards.filter((e) => e.layer === 'tsunami').length,
    ships: shipsOn ? ships.length : undefined,
    events: mapHazards.filter((e) => e.layer === 'events').length,
    alerts: mapHazards.filter((e) => e.layer === 'alerts').length,
    weather: mapHazards.filter((e) => e.layer === 'weather').length,
    aircraft: aircraft.data?.items.length,
    cameras: cameras.data?.items.length,
    webcams: webcamBox ? webcams.data?.items.length : undefined,
    mycams: myCams.length,
    satellites: satellites.length,
  };

  // When each weather satellite took the picture on screen, in local time.
  const liveNote = useMemo(() => {
    const items = geo.data?.items ?? [];
    if (!items.length) return undefined;
    const short: Record<string, string> = { 'goes-west': 'GOES-W', 'goes-east': 'GOES-E', meteosat: 'Meteosat', 'meteosat-io': 'Meteosat IO', himawari: 'Himawari' };
    return GEO_SATS.filter((g) => items.some((i) => i.id === g.id))
      .map((g) => `${short[g.id]} ${clock(items.find((i) => i.id === g.id)!.time)}`)
      .join(' · ');
  }, [geo.data]);

  // --- replay -----------------------------------------------------------
  useEffect(() => {
    if (!playing) return;
    const span = RANGE_MS[range];
    const step = span / 240;
    const t = setInterval(() => {
      setPlayhead((h) => {
        const next = (h ?? now - span) + step;
        if (next >= Date.now()) {
          setPlaying(false);
          return null;
        }
        return next;
      });
    }, 50);
    return () => clearInterval(t);
  }, [playing, range, now]);

  // --- watch areas and alerts ------------------------------------------------
  const [drawing, setDrawing] = useState(false);
  const [pending, setPending] = useState<Box | null>(null);
  const [areaAlerts, setAreaAlerts] = useState<AreaAlert[]>([]);
  const [unread, setUnread] = useState(0);
  const notifySupported = 'Notification' in window;
  const [notifyState, setNotifyState] = useState<NotificationPermission | 'unsupported'>(
    notifySupported ? Notification.permission : 'unsupported',
  );

  // --- what your own cameras see ------------------------------------------------
  const lastOpened = useRef<string | null>(null);
  useEffect(() => {
    const id = selectionId(selection);
    if (!selection || id === lastOpened.current) return;
    lastOpened.current = id;
    const it = selection.item as { name?: string; title?: string; callsign?: string; id: string };
    logEvent(`open.${selection.kind}`, it.name ?? it.title ?? it.callsign ?? it.id);
  }, [selection]);
  useEffect(() => {
    if (!sightQuery.trim()) return;
    const t = setTimeout(() => logEvent('search.sightings', sightQuery.trim()), 1500);
    return () => clearTimeout(t);
  }, [sightQuery]);

  const onVisionAlert = (a: VisionAlert) => {
    const what = a.labels.map((l) => labelName(l, lang)).join(', ');
    logEvent('sighting.alert', `${a.cam.name}: ${a.labels.join(', ')}`);
    setSightUnread((n) => n + 1);
    if (settings.spokenAlerts !== 'off' && settings.voiceReplies) {
      speak(t('{camera} sees: {what}.', { camera: a.cam.name, what }), { voice: settings.voice, rate: settings.voiceRate, lang });
    }
    if (notifyOn && notifySupported && Notification.permission === 'granted') {
      try {
        new Notification(t('{camera} sees: {what}.', { camera: a.cam.name, what }), { tag: `sight-${a.cam.id}`, icon: '/icons/icon-192.png', silent: false });
      } catch {
        /* notifications only from a service worker on some phones */
      }
    }
  };
  const vision = useVision({ cams: myCams, canSave, vaultOpen: vaultState === 'open', onAlert: onVisionAlert });

  const everything = useCallback(
    () => [
      ...(quakes.data?.items ?? []),
      ...(tsunami.data?.items ?? []),
      ...(events.data?.items ?? []),
      ...(alerts.data?.items ?? []),
      ...(weather.data?.items ?? []),
    ],
    [quakes.data, tsunami.data, events.data, alerts.data, weather.data],
  );

  useEffect(() => {
    // Watch the full feeds, whatever layers are on, but never raise an
    // alert for a report that has not been confirmed.
    const fresh = matchAlerts(
      areas,
      everything().filter((e) => CONFIRMED.has(e.verification)),
      seen,
    );
    if (!fresh.length) return;
    setAreaAlerts((prev) => [...fresh, ...prev].slice(0, 200));
    for (const a of fresh.slice(0, 20)) logEvent('area.alert', `${a.areaName}: ${a.event.title}`);
    setUnread((n) => n + fresh.length);
    if (settings.spokenAlerts !== 'off' && settings.voiceReplies) {
      const a = fresh[0];
      speak(
        t('In {area}: {title}.', { area: a.areaName, title: tTitle(a.event.title) }) + (fresh.length > 1 ? ` ${t('And {n} more.', { n: fresh.length - 1 })}` : ''),
        { voice: settings.voice, rate: settings.voiceRate, lang },
      );
    }
    setSeen((prev) => {
      const next = new Set(prev);
      for (const a of fresh) next.add(a.key);
      const list = [...next].slice(-5_000);
      if (canSave) vault.put('seen', list);
      return new Set(list);
    });
    if (notifyOn && notifySupported && Notification.permission === 'granted') {
      for (const a of fresh.slice(0, 3)) {
        try {
          new Notification(tTitle(a.event.title), { body: `${a.areaName}${a.event.place ? `, ${a.event.place}` : ''}`, tag: a.key, icon: '/icons/icon-192.png' });
        } catch {
          /* some mobile browsers only allow notifications from a service worker */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everything, areas]);

  const saveArea = (name: string, min: Severity) => {
    if (!pending || !isBox(pending)) return;
    setAreas((a) => [...a, { id: newId(), name, box: pending, minSeverity: min, createdAt: Date.now() }]);
    setPending(null);
  };

  const exportArea = (area: WatchArea) => {
    const url = URL.createObjectURL(new Blob([areaGeoJson(area, everything())], { type: 'application/geo+json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${area.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'area'}.geojson`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  };

  const toggleNotify = async (on: boolean) => {
    if (!notifySupported) return;
    if (on && Notification.permission === 'default') {
      const p = await Notification.requestPermission();
      setNotifyState(p);
      setNotifyOn(p === 'granted');
      return;
    }
    setNotifyOn(on);
  };

  const restore = (data: Record<string, unknown>) => {
    logEvent('backup.restore');
    if (data.prefs) {
      const p = sanitizePrefs(data.prefs);
      setSettings(p.settings);
      setLayers(p.layers);
      setRange(p.range);
      setMinSeverity(p.minSeverity);
      setInViewOnly(p.inViewOnly);
      setNotifyOn(p.notify);
    }
    if (isWatchAreaList(data.areas)) setAreas(data.areas);
    if (isMyCameraList(data.mycams)) setMyCams(data.mycams);
    if (isPinList(data.pins)) setPins(data.pins);
    if (isApiKeys(data.apikeys)) setOwnKeys(data.apikeys);
    vision.replace(data);
    if (isStringList(data.seen)) {
      setSeen(new Set(data.seen));
      if (canSave) vault.put('seen', data.seen);
    }
  };

  // --- assistant -----------------------------------------------------------
  const say = useCallback(
    (text: string) => {
      if (settings.voiceReplies) speak(text, { voice: settings.voice, rate: settings.voiceRate, lang });
    },
    [settings.voiceReplies, settings.voice, settings.voiceRate, lang],
  );

  const confirmed = useMemo(() => everything().filter((e) => CONFIRMED.has(e.verification)), [everything]);

  const knowledge = () => ({
    events: confirmed,
    satellites: sats.data?.items ?? [],
    ships: shipData.data?.items ?? [],
    news: newsItems,
    sources: health.data?.sources ?? [],
    space: space.data?.items[0],
    areaAlerts: unread,
    heldBack: held,
    now: Date.now(),
  });

  const run = (intent: Intent): string => {
    const k = knowledge();
    switch (intent.kind) {
      case 'help':
        return help();
      case 'thanks':
        return t('Any time.');
      case 'quiet':
        hush();
        setListening(false);
        setPlaying(false);
        return t('Stopped.');
      case 'briefing':
        return briefing(k);
      case 'spaceWeather': {
        const kp = k.space;
        return kp
          ? t('Geomagnetic activity is {level}, planetary K index {kp}, from NOAA {ago}.', {
              level: kpLabel(kp.kp).toLowerCase(),
              kp: kp.kp.toFixed(1),
              ago: ago(kp.time),
            })
          : t('Space weather data has not arrived yet.');
      }
      case 'sources': {
        const list = k.sources.filter((x) => x.id !== 'adsb');
        const bad = list.filter((x) => x.state !== 'live');
        return bad.length
          ? t('{live} of {all} feeds are live. Not live: {names}.', {
              live: list.length - bad.length,
              all: list.length,
              names: bad.map((x) => t(x.name).toLowerCase()).join(lang === 'ar' ? '، ' : ', '),
            })
          : t('All {n} feeds are live.', { n: list.length });
      }
      case 'settings':
        setSettingsOpen(true);
        return t('Settings are open.');
      case 'lock':
        if (vault.mode !== 'passphrase') return t('There is no passphrase set, so there is nothing to lock. You can add one in settings.');
        vault.lock();
        return t('Locked.');
      case 'world':
        setFollow(null);
        mapRef.current?.flyTo(40, 20, 2);
        return t('Whole world.');
      case 'zoom':
        mapRef.current?.zoomBy(intent.dir);
        return intent.dir > 0 ? t('Closer.') : t('Wider.');
      case 'goto': {
        const place = findPlace(intent.place);
        if (!place) return t('I do not have {place} in my list of places yet. Try a major city or a region.', { place: intent.place });
        setFollow(null);
        if (place.box) mapRef.current?.fitBox(place.box);
        else mapRef.current?.flyTo(place.lon, place.lat, place.zoom);
        return t('Going to {place}.', { place: place.label });
      }
      case 'layer': {
        if (intent.layer === 'radar' && config.data?.radar !== true) return t('Rain radar is switched off on this server.');
        if (intent.layer === 'ships' && config.data?.ships !== true) return t('Ships are switched off on this server.');
        setLayers((l) => sanitizeLayers({ ...l, [intent.layer]: intent.on }));
        const info = LAYER_INFO.find((l) => l.key === intent.layer);
        const name = t(info?.name ?? intent.layer).toLowerCase();
        let extra = '';
        if (intent.on && intent.layer === 'aircraft' && view.zoom < 5) extra = ` ${t('Zoom in to load them.')}`;
        if (intent.on && intent.layer === 'ships') extra = ` ${t('Ships are covered in Baltic and Norwegian waters.')}`;
        return (intent.on ? t('Showing {layer}.', { layer: name }) : t('Hiding {layer}.', { layer: name })) + extra;
      }
      case 'style':
        setSetting('mapStyle', intent.style);
        return t('{style} style.', { style: t(intent.style.charAt(0).toUpperCase() + intent.style.slice(1)) });
      case 'projection':
        setSetting('projection', intent.globe ? 'globe' : 'flat');
        return intent.globe ? t('Globe.') : t('Flat map.');
      case 'labels':
        setSettings((x) => sanitizeSettings({ ...x, countryLabels: intent.on, placeLabels: intent.on, otherLabels: intent.on }));
        return intent.on ? t('Labels back on.') : t('Just the map.');
      case 'biggest': {
        const r = biggest(k, intent.layer);
        if (r.event) pickEvent(r.event);
        return r.text;
      }
      case 'near': {
        if (intent.place === 'me') {
          navigator.geolocation?.getCurrentPosition(
            (pos) => {
              const r = near(knowledge(), pos.coords.latitude, pos.coords.longitude, t('you'), intent.layer);
              mapRef.current?.flyTo(pos.coords.longitude, pos.coords.latitude, 6);
              reply('', r.text);
            },
            () => reply('', t('I could not get your location. Allow location for this site, or name a place.')),
            { maximumAge: 600_000, timeout: 10_000 },
          );
          return t('Checking around you.');
        }
        const place = findPlace(intent.place);
        if (!place) return t('I do not have {place} in my list of places yet.', { place: intent.place });
        if (place.box) mapRef.current?.fitBox(place.box);
        else mapRef.current?.flyTo(place.lon, place.lat, 6);
        return near(k, place.lat, place.lon, place.label, intent.layer).text;
      }
      case 'track':
      case 'where': {
        if (!layers.satellites) setLayers((l) => ({ ...l, satellites: true }));
        const sat = findSatellite(intent.satellite, k.satellites);
        if (!sat)
          return k.satellites.length
            ? t('I am not tracking {name}.', { name: intent.satellite })
            : t('Satellite data is still loading. Ask again in a moment.');
        select({ kind: 'satellite', item: sat });
        if (intent.kind === 'track') {
          setFollow(sat.id);
          return `${t('Following {name}. Say stop following to let go.', { name: sat.name })} ${satelliteNow(sat, new Date())}`;
        }
        return satelliteNow(sat, new Date());
      }
      case 'stopFollow':
        setFollow(null);
        return t('Stopped following.');
      case 'replay':
        setRange(intent.range);
        setPlayhead(Date.now() - RANGE_MS[intent.range]);
        setPlaying(true);
        return intent.range === '24h' ? t('Replaying the last day.') : t('Replaying the last week.');
      case 'live':
        setPlaying(false);
        setPlayhead(null);
        return t('Back to live.');
      case 'wall': {
        if (!intent.query) {
          openWall();
          return pins.length
            ? tn(pins.length, 'Your camera wall has {n} camera.', 'Your camera wall has {n} cameras.', { n: pins.length })
            : t('Your camera wall is empty. Pin cameras from their card on the map, or search for them on the wall.');
        }
        if (!catalog.length) {
          openWall(intent.query);
          return t('The camera list is still loading. The search on the wall will fill in as soon as it has.');
        }
        const place = findPlace(intent.query);
        const name = place?.label ?? intent.query.replace(/(^|\s)\p{Ll}/gu, (m) => m.toUpperCase());
        const found = searchCameras(catalog, intent.query, catalog.length);
        openWall(intent.query);
        if (found.length) {
          return tn(found.length, 'I found {n} camera for {place}. Pick it to pin it.', 'I found {n} cameras for {place}. Pick the ones to pin.', { n: found.length, place: name });
        }
        // No camera is named after the place: look around it instead.
        if (place) {
          const around = catalog.filter((c) => kmBetween(place.lat, place.lon, c.lat, c.lon) <= 40);
          if (around.length) {
            setWallOpen(false);
            setLayers((l) => (l.cameras ? l : { ...l, cameras: true }));
            mapRef.current?.flyTo(place.lon, place.lat, 11);
            return tn(around.length, 'No camera is named after {place}, but there is {n} within 40 km. Here it is on the map.', 'No camera is named after {place}, but there are {n} within 40 km. Here they are on the map.', { n: around.length, place: name });
          }
        }
        return t('I found no public cameras for {place}.', { place: name });
      }
      case 'sightings': {
        if (!myCams.length) return t('You have not added any cameras of your own yet. Add one under Layers, My cameras.');
        if (!myCams.some((c) => c.vision?.on)) return t('Object recognition is off on all your cameras. Turn on “Recognise objects” for a camera first.');
        setSightQuery(intent.query);
        if (layout === 'wide') setRightTab('sightings');
        else setTab('sightings');
        setSightUnread(0);
        const found = searchSightings(vision.sightings, { text: intent.query });
        if (!found.length) return intent.query ? t('Your cameras have not seen {what}.', { what: intent.query }) : t('Your cameras have not seen anything yet.');
        const latest = found[0].s;
        return intent.query
          ? tn(found.length, 'I found {n} sighting of {what}. The latest was {when} at {camera}.', 'I found {n} sightings of {what}. The latest was {when} at {camera}.', { n: found.length, what: intent.query, when: ago(latest.last, Date.now()), camera: latest.camName })
          : tn(found.length, 'Your cameras have {n} sighting. The latest was {when} at {camera}.', 'Your cameras have {n} sightings. The latest was {when} at {camera}.', { n: found.length, when: ago(latest.last, Date.now()), camera: latest.camName });
      }
      case 'news': {
        if (!newsOn) return t('World news is switched off on this server.');
        if (!layers.news) setLayers((l) => ({ ...l, news: true }));
        if (layout === 'wide') setRightTab('news');
        else setTab('news');
        const all = k.news ?? [];
        const show = (list: NewsItem[], what?: string) => {
          if (list[0]) pickNews(list[0]);
          return headlines(list, what);
        };
        if (intent.about) return show(filterNews(all, intent.about, 'all', 'all'), intent.about);
        if (intent.place === 'me') {
          navigator.geolocation?.getCurrentPosition(
            (pos) => reply('', show(newsNear(all, pos.coords.latitude, pos.coords.longitude), t('you'))),
            () => reply('', t('I could not get your location. Allow location for this site, or name a place.')),
            { maximumAge: 600_000, timeout: 10_000 },
          );
          return t('Checking around you.');
        }
        if (intent.place) {
          const place = findPlace(intent.place);
          if (!place) return show(filterNews(all, intent.place, 'all', 'all'), intent.place);
          return show(newsNear(all, place.lat, place.lon), place.label);
        }
        return show(all);
      }
      case 'language':
        setSetting('language', intent.lang);
        setLang(intent.lang);
        return intent.lang === 'ar' ? 'حسنًا، سأتحدث العربية.' : 'Okay, English it is.';
      default:
        return `${t('I did not catch that.')} ${help()}`;
    }
  };

  const nextId = useRef(1);
  const reply = (you: string, text: string) => {
    setLog((l) => [...l.slice(-30), { id: nextId.current++, you, reply: text, at: Date.now() }]);
    say(text);
  };

  const ask = (text: string) => {
    logEvent('assistant', text);
    const q = text.trim().slice(0, 200);
    if (!q) return;
    setAssistantOpen(true);
    reply(q, run(parse(q, settings.assistantName)));
  };

  // Wake word: while switched on and the tab is visible, listen for the
  // assistant's name and act on what follows it.
  useEffect(() => {
    if (!settings.wakeWord || !settings.voiceConsent || !canListen()) return;
    let stop: (() => void) | null = null;
    let alive = true;
    const name = settings.assistantName.toLowerCase();
    // The default name also answers to its Arabic form.
    const wakes = name === 'marsad' ? [name, 'مرصد', 'المرصد'] : [name];
    const start = () => {
      if (!alive || document.visibilityState !== 'visible') return;
      stop = listen(
        {
          onInterim: () => {},
          onFinal: (heard) => {
            const low = heard.toLowerCase();
            const wake = wakes.find((w) => low.includes(w));
            if (!wake) return;
            const at = low.indexOf(wake);
            const rest = heard.slice(at + wake.length).replace(/^[\s,،]+/, '').trim();
            if (rest) ask(rest);
            else {
              setAssistantOpen(true);
              say(t('Yes?'));
            }
          },
          onError: () => {},
          onEnd: () => {
            if (alive) setTimeout(start, 400);
          },
        },
        true,
        lang,
      );
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') start();
      else stop?.();
    };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      stop?.();
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.wakeWord, settings.voiceConsent, settings.assistantName, lang]);

  // Spoken alerts: new confirmed events in watch areas, and if asked for,
  // anything severe anywhere. Only ever things that arrived after you
  // opened the page.
  const spokenSeen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (settings.spokenAlerts !== 'severe') return;
    const severe = confirmed.filter((e) => e.severity >= 3);
    if (!spokenSeen.current) {
      spokenSeen.current = new Set(severe.map((e) => e.id));
      return;
    }
    const fresh = severe.filter((e) => !spokenSeen.current!.has(e.id));
    for (const e of fresh) spokenSeen.current.add(e.id);
    if (fresh.length)
      reply(
        '',
        t('Severe report: {title}{place}.', { title: tTitle(fresh[0].title), place: fresh[0].place ? `, ${fresh[0].place}` : '' }) +
          (fresh.length > 1 ? ` ${t('And {n} more.', { n: fresh.length - 1 })}` : ''),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed, settings.spokenAlerts]);

  // --- opening an alert -----------------------------------------------------
  // A push notification opens /#e=<id>, or messages an open window. Either
  // way, show that event as soon as its feed has arrived.
  const [openId, setOpenId] = useState<string | null>(() => {
    const m = window.location.hash.match(/^#e=([A-Za-z0-9._:%-]{1,200})$/);
    return m ? decodeURIComponent(m[1]) : null;
  });
  useEffect(() => {
    if (!openId) return;
    const e = everything().find((x) => x.id === openId);
    if (!e) return;
    setOpenId(null);
    pickEvent(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, everything]);
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const on = (m: MessageEvent) => {
      if (m.origin && m.origin !== window.location.origin) return;
      const d = m.data as { type?: unknown; id?: unknown } | null;
      if (d?.type === 'open-event' && typeof d.id === 'string' && d.id.length <= 200) setOpenId(d.id);
    };
    sw.addEventListener('message', on);
    return () => sw.removeEventListener('message', on);
  }, []);
  // A link pasted into an open tab: move to that view, or open that event.
  useEffect(() => {
    const on = () => {
      const at = readHash();
      if (at) {
        mapRef.current?.flyTo(at.center[0], at.center[1], at.zoom);
        return;
      }
      const m = window.location.hash.match(/^#e=([A-Za-z0-9._:%-]{1,200})$/);
      if (m) setOpenId(decodeURIComponent(m[1]));
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // Alerts are drawn by the service worker; tell it which language to use.
  useEffect(() => {
    navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: 'lang', lang })).catch(() => {});
  }, [lang]);

  // --- interactions --------------------------------------------------------
  const select = useCallback(
    (sel: Selection | null) => {
      setSelection(sel);
      if (sel && layout === 'narrow') setSheetOpen(true);
    },
    [layout],
  );

  const pickNews = (n: NewsItem) => {
    select({ kind: 'news', item: n });
    if (n.lat !== undefined && n.lon !== undefined) mapRef.current?.flyTo(n.lon, n.lat, Math.max(view.zoom, n.precision === 'country' ? 4 : 6));
  };

  const pickEvent = (e: GeoEvent) => {
    select({ kind: 'event', item: e });
    mapRef.current?.flyTo(e.lon, e.lat, Math.max(view.zoom, e.layer === 'earthquakes' ? 6 : 5));
  };

  // --- pinned cameras and the camera wall ---------------------------------
  const pinnedIds = useMemo(() => new Set(pins.map((p) => p.id)), [pins]);
  const togglePinFor = (c: Camera) => {
    const was = pinnedIds.has(c.id);
    if (!was && pins.length >= MAX_PINS) return;
    setPins(togglePin(pins, c));
    logEvent(was ? 'camera.unpin' : 'camera.pin', c.name);
  };
  const pinAll = (cams: Camera[]) => {
    const next = pinMany(pins, cams);
    const added = next.length - pins.length;
    if (!added) return;
    setPins(next);
    logEvent('camera.pin', next.slice(-added).map((c) => c.name).join(', ').slice(0, 300));
  };
  const openWall = (query?: string) => {
    setWallQuery(query === undefined ? undefined : { text: query, at: Date.now() });
    setWallOpen(true);
    setSelection(null);
    logEvent('wall.open', query);
  };
  /** Go to a public camera and open its card. Road cameras switch their layer on. */
  const pickCamera = (c: Camera) => {
    if (!c.id.startsWith('wy-')) setLayers((l) => (l.cameras ? l : { ...l, cameras: true }));
    mapRef.current?.flyTo(c.lon, c.lat, Math.max(view.zoom, 15));
    select({ kind: 'camera', item: c });
  };
  const openSearch = (q = '') => {
    setPaletteQuery(q);
    setPaletteOpen(true);
  };

  const onView = useCallback((v: View) => {
    setView(v);
    const hash = `#@${v.center[1].toFixed(3)},${v.center[0].toFixed(3)},${v.zoom.toFixed(2)}z`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, []);

  useEffect(() => {
    if (selection?.kind === 'aircraft') {
      const next = aircraft.data?.items.find((a: Aircraft) => a.id === selection.item.id);
      if (next && next !== selection.item) setSelection({ kind: 'aircraft', item: next });
    }
    if (selection?.kind === 'ship') {
      const next = shipData.data?.items.find((x) => x.id === selection.item.id);
      if (next && next !== selection.item) setSelection({ kind: 'ship', item: next });
    }
  }, [aircraft.data, shipData.data, selection]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable]');
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setPaletteQuery('');
        setPaletteOpen(true);
      } else if (e.key.toLowerCase() === 'w' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setWallOpen((o) => {
          if (!o) logEvent('wall.open');
          return !o;
        });
      } else if (e.key.toLowerCase() === 'j' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setAssistantOpen((o) => !o);
      } else if (e.key.toLowerCase() === 'v' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        setAssistantOpen(true);
        if (settings.voiceConsent && canListen()) setListening((l) => !l);
      } else if (e.key.toLowerCase() === 'l' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // L: just the map, and back.
        setSettings((s) => {
          const bare = !s.countryLabels && !s.placeLabels && !s.otherLabels;
          return sanitizeSettings({ ...s, countryLabels: bare, placeLabels: bare, otherLabels: bare });
        });
      } else if (e.key === ',' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.key === 'Escape' && !paletteOpen) {
        if (settingsOpen) setSettingsOpen(false);
        else if (drawing) setDrawing(false);
        else if (placing) setPlacing(false);
        else if (alertsOpen) setAlertsOpen(false);
        else if (follow) setFollow(null);
        else if (assistantOpen) setAssistantOpen(false);
        else if (wallOpen) setWallOpen(false);
        else setSelection(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, settingsOpen, drawing, placing, alertsOpen, follow, assistantOpen, wallOpen, settings.voiceConsent]);

  const locate = () => {
    navigator.geolocation?.getCurrentPosition(
      (pos) => mapRef.current?.flyTo(pos.coords.longitude, pos.coords.latitude, 8),
      () => {},
      { maximumAge: 600_000, timeout: 10_000 },
    );
  };

  const setSetting = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings((s) => sanitizeSettings({ ...s, [k]: v }));

  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [];
    const worst = [...allHazards].filter((e) => e.severity >= 2).sort((a, b) => b.time - a.time)[0];
    if (worst) out.push({ id: 'worst', label: t('Latest serious: {title}', { title: tTitle(worst.title) }), group: t('Events'), hint: worst.place, run: () => pickEvent(worst) });
    for (const s of satellites.filter((s) => s.group === 'stations' || s.group === 'science' || s.group === 'weather' || s.group === 'mideast')) {
      out.push({ id: `sat-${s.id}`, label: s.name, group: t('Satellite'), hint: s.operator, run: () => select({ kind: 'satellite', item: s }) });
    }
    for (const c of myCams) {
      out.push({
        id: `mycam-${c.id}`,
        label: c.name,
        group: t('My camera'),
        run: () => {
          mapRef.current?.flyTo(c.lon, c.lat, 15);
          select({ kind: 'mycam', item: c });
        },
      });
    }
    const ar = lang === 'ar';
    for (const a of areas) out.push({ id: `area-${a.id}`, label: a.name, group: t('Watch area'), run: () => mapRef.current?.fitBox(a.box) });
    for (const p of PLACES)
      out.push({ id: `place-${p.name}`, label: ar && p.ar ? p.ar : p.name, group: t('Place'), hint: ar && p.ar ? p.name : p.hint, run: () => mapRef.current?.flyTo(p.lon, p.lat, p.zoom) });
    for (const r of REGIONS)
      out.push({ id: `region-${r.name}`, label: ar && r.ar ? r.ar : r.name, group: t('Region'), hint: ar && r.ar ? r.name : r.hint, run: () => mapRef.current?.fitBox(r.box) });
    for (const l of LAYER_INFO) {
      if (l.key === 'radar' && config.data?.radar !== true) continue;
      if (l.key === 'ships' && config.data?.ships !== true) continue;
      if (l.key === 'webcams' && !webcamsAvailable) continue;
      out.push({
        id: `layer-${l.key}`,
        label: layers[l.key] ? t('Hide {layer}', { layer: t(l.name).toLowerCase() }) : t('Show {layer}', { layer: t(l.name).toLowerCase() }),
        group: t('Layer'),
        run: () => setLayers((s) => ({ ...s, [l.key]: !s[l.key] })),
      });
    }
    for (const st of ['ops', 'holo', 'ember', 'chart', 'night'] as const) {
      out.push({ id: `style-${st}`, label: t('{style} map style', { style: t(st.charAt(0).toUpperCase() + st.slice(1)) }), group: t('Style'), run: () => setSetting('mapStyle', st) });
    }
    const bare = !settings.countryLabels && !settings.placeLabels && !settings.otherLabels;
    out.push({
      id: 'bare',
      label: bare ? t('Show map labels') : t('Just the map, no labels'),
      group: t('Style'),
      hint: 'L',
      run: () => setSettings((s) => sanitizeSettings({ ...s, countryLabels: bare, placeLabels: bare, otherLabels: bare })),
    });
    out.push({ id: 'world', label: t('Whole world'), group: t('Place'), run: () => mapRef.current?.flyTo(40, 20, 2) });
    out.push({ id: 'draw', label: t('Draw a watch area'), group: t('Action'), run: () => { setTab('areas'); setDrawing(true); } });
    out.push({
      id: 'wall',
      label: pins.length ? t('Open the camera wall ({n} pinned)', { n: pins.length }) : t('Open the camera wall'),
      group: t('Action'),
      hint: 'W',
      run: () => openWall(),
    });
    out.push({ id: 'assistant', label: t('Ask {name}', { name: settings.assistantName }), group: t('Action'), hint: 'Ctrl J', run: () => setAssistantOpen(true) });
    out.push({ id: 'settings', label: t('Open settings'), group: t('Action'), hint: 'Ctrl ,', run: () => setSettingsOpen(true) });
    out.push({
      id: 'lang',
      label: lang === 'ar' ? 'English interface' : 'الواجهة العربية',
      group: t('Style'),
      run: () => setSetting('language', lang === 'ar' ? 'en' : 'ar'),
    });
    out.push({
      id: 'flat',
      label: settings.projection === 'globe' ? t('Switch to a flat map') : t('Switch to the globe'),
      group: t('Style'),
      run: () => setSetting('projection', settings.projection === 'globe' ? 'flat' : 'globe'),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allHazards, areas, layers, satellites, myCams, pins.length, settings.projection, settings.countryLabels, settings.placeLabels, settings.otherLabels, config.data, lang]);

  // Cameras found as you type in the palette, each with a pin on its row.
  const cameraSearch = (q: string): Command[] =>
    searchCameras(catalog, q, 10).map((c) => {
      const on = pinnedIds.has(c.id);
      return {
        id: `cam-${c.id}`,
        label: c.name,
        group: t('Camera'),
        hint: c.live ? t('{place} · live', { place: c.region }) : c.region,
        run: () => pickCamera(c),
        secondary: {
          label: on ? t('Take off the camera wall') : t('Pin to the camera wall'),
          on,
          disabled: !on && pins.length >= MAX_PINS,
          run: () => togglePinFor(c),
        },
      };
    });

  // What the camera card shows around the selected camera.
  const cameraExtras = useMemo<CameraExtras | undefined>(() => {
    if (selection?.kind !== 'camera') return undefined;
    const c = selection.item;
    return {
      pinned: (id) => pinnedIds.has(id),
      pinCount: pins.length,
      onPin: togglePinFor,
      onPinMany: pinAll,
      nearby: nearbyCameras(catalog, c, 15, 6),
      events: nearbyEvents(allHazards, c.lat, c.lon, 250, 4),
      news: newsOn ? nearbyNews(newsItems, c.lat, c.lon, 40, 4) : [],
      loading: cameras.loading && catalog.length === 0,
      onPick: (sel) => {
        if (sel.kind === 'camera') pickCamera(sel.item);
        else if (sel.kind === 'event') pickEvent(sel.item);
        else if (sel.kind === 'news') pickNews(sel.item);
        else select(sel);
      },
      onSearch: (q) => openSearch(q),
      onWall: () => openWall(),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, pins, pinnedIds, catalog, allHazards, newsItems, newsOn, cameras.loading, view.zoom]);

  const sources = health.data?.sources ?? [];
  const healthy = sources.filter((s) => s.state === 'live').length;
  const kp = space.data?.items[0];
  const overall: SourceHealth['state'] = health.error
    ? 'down'
    : !health.data
      ? 'waiting'
      : health.data.status === 'ok'
        ? 'live'
        : health.data.status === 'down'
          ? 'down'
          : 'stale';

  const emptyHint =
    quakes.loading && !quakes.data
      ? t('Loading the latest reports.')
      : inViewOnly
        ? t('Nothing on screen matches. Zoom out, or turn off “Only what is on screen”.')
        : t('Nothing matches these filters in this time window.');

  const radarFrame = radar.data?.items.at(-1) ?? null;
  const personalOrigins = config.data?.personalCameraOrigins ?? [];
  const radarEnabled = config.data?.radar === true;

  // --- panels ----------------------------------------------------------------
  const newsPanel = (
    <News
      items={newsItems}
      loading={newsData.loading}
      error={newsData.error}
      now={now}
      bounds={view.bounds}
      selectedId={selection?.kind === 'news' ? selection.item.id : null}
      onPick={(n) => {
        pickNews(n);
        if (layout === 'narrow') setSheetOpen(false);
      }}
    />
  );

  const feedPanel = (
    <Feed
      events={feed}
      minSeverity={minSeverity}
      inViewOnly={inViewOnly}
      selectedId={selection?.kind === 'event' ? selection.item.id : null}
      now={now}
      held={held}
      onMinSeverity={setMinSeverity}
      onInViewOnly={setInViewOnly}
      onShowAll={() => setSetting('reports', 'all')}
      onPick={(e) => {
        pickEvent(e);
        if (layout === 'narrow') setSheetOpen(false);
      }}
      emptyHint={emptyHint}
    />
  );
  const layersPanel = (
    <section aria-labelledby="layers-title">
      <header className="panel-head">
        <h2 id="layers-title">{t('Layers')}</h2>
      </header>
      <Layers
        hidden={[
          ...(radarEnabled ? [] : (['radar'] as const)),
          ...(config.data?.ships ? [] : (['ships'] as const)),
          ...(newsOn ? [] : (['news'] as const)),
        ]}
        layers={layers}
        counts={counts}
        notes={{
          ...(liveNote ? { live: liveNote } : {}),
          ...(!webcamsAvailable ? { webcams: t('Add your own Windy key in Settings to see webcams') } : webcams.error && layers.webcams ? { webcams: webcams.error } : {}),
        }}
        health={healthMap}
        zoom={view.zoom}
        onToggle={(k) => setLayers((s) => sanitizeLayers({ ...s, [k]: !s[k] }))}
      />
    </section>
  );
  const areasPanel = (
    <Areas
      areas={areas}
      drawing={drawing}
      pendingBox={pending !== null}
      notifyState={notifyState}
      notifyOn={notifyOn}
      onDraw={() => {
        setDrawing(true);
        setSelection(null);
        if (layout === 'narrow') setSheetOpen(false);
      }}
      onCancelDraw={() => setDrawing(false)}
      onSavePending={saveArea}
      onDiscardPending={() => setPending(null)}
      onRemove={(id) => setAreas((a) => a.filter((x) => x.id !== id))}
      onFocus={(a) => mapRef.current?.fitBox(a.box)}
      onExport={exportArea}
      onNotify={toggleNotify}
    />
  );
  const camsPanel = (
    <MyCameras
      cameras={myCams}
      allowedOrigins={personalOrigins}
      placing={placing}
      placed={placed}
      canSave={canSave}
      onPlaceStart={() => {
        setPlacing(true);
        setSelection(null);
        if (layout === 'narrow') setSheetOpen(false);
      }}
      onPlaceCancel={() => {
        setPlacing(false);
        setPlaced(null);
      }}
      onUseCentre={() => {
        const c = mapRef.current?.center();
        if (c) setPlaced(c);
        setPlacing(false);
      }}
      onAdd={(c) => {
        setMyCams((list) => [...list, c]);
        setLayers((l) => ({ ...l, mycams: true }));
        setPlaced(null);
      }}
      onRemove={(id) => {
        setMyCams((list) => list.filter((c) => c.id !== id));
        if (selection?.kind === 'mycam' && selection.item.id === id) setSelection(null);
      }}
      onFocus={(c) => {
        mapRef.current?.flyTo(c.lon, c.lat, 15);
        select({ kind: 'mycam', item: c });
      }}
      onUpdate={(c) => setMyCams((list) => list.map((x) => (x.id === c.id ? c : x)))}
      visionStatus={vision.status}
      now={now}
    />
  );
  const sightingsPanel = (
    <Sightings vision={vision} cams={myCams} lang={lang} now={now} query={sightQuery} onQuery={setSightQuery} />
  );
  const sourcesPanel = <Sources sources={sources} now={now} error={health.error} />;

  const tabs: { key: Tab; label: string; panel: React.ReactNode }[] = [
    { key: 'latest', label: t('Latest'), panel: feedPanel },
    ...(newsOn ? [{ key: 'news' as Tab, label: t('News'), panel: newsPanel }] : []),
    ...(myCams.length ? [{ key: 'sightings' as Tab, label: t('Sightings'), panel: sightingsPanel }] : []),
    {
      key: 'layers',
      label: t('Layers'),
      panel: (
        <>
          {layersPanel}
          {camsPanel}
        </>
      ),
    },
    { key: 'areas', label: t('Areas'), panel: areasPanel },
    { key: 'sources', label: t('Sources'), panel: sourcesPanel },
  ];

  const tabbed = (
    <>
      <div className="tabs" role="tablist" aria-label={t('Panels')}>
        {tabs.map((tb) => (
          <button
            key={tb.key}
            type="button"
            role="tab"
            id={`tab-${tb.key}`}
            aria-selected={tab === tb.key}
            aria-controls={`panel-${tb.key}`}
            onClick={() => {
              setTab(tb.key);
              if (layout === 'narrow') setSheetOpen(true);
            }}
          >
            {tb.label}
            {tb.key === 'areas' && areas.length > 0 && <span className="count">{areas.length}</span>}
            {tb.key === 'sightings' && sightUnread > 0 && <span className="count">{sightUnread}</span>}
          </button>
        ))}
      </div>
      {tabs.map((tb) => (
        <div key={tb.key} role="tabpanel" id={`panel-${tb.key}`} aria-labelledby={`tab-${tb.key}`} hidden={tab !== tb.key} className="tab-panel">
          {tb.panel}
        </div>
      ))}
    </>
  );

  useEffect(() => {
    if (pending) {
      setTab('areas');
      if (layout === 'narrow') setSheetOpen(true);
    }
  }, [pending, layout]);

  const mapOptions = useMemo(
    () => ({
      mapStyle: settings.mapStyle,
      accent: settings.accent,
      projection: settings.projection,
      grid: settings.grid,
      countryLabels: settings.countryLabels,
      placeLabels: settings.placeLabels,
      otherLabels: settings.otherLabels,
      markerSize: settings.markerSize,
      lights: settings.lights,
      coastGlow: settings.coastGlow,
      stars: settings.stars,
      orbits: settings.orbits && layers.satellites,
      tracks: settings.tracks,
      spin: settings.spin,
      radarTiles: layers.radar && radarEnabled && radarFrame ? radarFrame.tiles : null,
      imagery: layers.imagery,
      aurora: layers.aurora,
      liveSat: layers.live ? (geo.data?.items ?? null) : null,
      lang,
    }),
    [settings, layers.satellites, layers.radar, layers.imagery, layers.aurora, layers.live, geo.data, radarFrame, radarEnabled, lang],
  );

  return (
    <div className={`app layout-${layout}`} data-drawing={drawing || placing ? '' : undefined}>
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            mapRef.current?.flyTo(40, 20, 2);
          }}
        >
          <Logo className="brand-logo" title={t('Marsad, back to the whole world')} />
        </a>

        <button type="button" className="search" onClick={() => openSearch()}>
          <Search size={16} aria-hidden="true" />
          <span>{t('Go to a place, camera, satellite or layer')}</span>
          <kbd>/</kbd>
        </button>

        <div className="topbar-end">
          {kp && layout !== 'narrow' && (
            <span className="kp" title={t('Planetary K-index {kp}, NOAA', { kp: kp.kp.toFixed(1) })}>
              Kp {kp.kp.toFixed(0)} <span className="soft">{kpLabel(kp.kp)}</span>
            </span>
          )}
          <button
            type="button"
            className="status"
            onClick={() => {
              setTab('sources');
              if (layout === 'narrow') setSheetOpen(true);
            }}
            aria-label={t('Sources: {live} of {all} live', { live: healthy, all: sources.length })}
          >
            <Fresh state={overall} />
            {layout !== 'narrow' && sources.length > 0 && (
              <span>{t('{live} of {all} live', { live: healthy, all: sources.length })}</span>
            )}
          </button>
          <button
            type="button"
            className={`icon-btn ${wallOpen ? 'is-on' : ''}`}
            aria-pressed={wallOpen}
            onClick={() => (wallOpen ? setWallOpen(false) : openWall())}
            aria-label={pins.length ? t('Camera wall, {n} pinned', { n: pins.length }) : t('Camera wall')}
            title={t('Camera wall (W)')}
          >
            <LayoutGrid size={18} aria-hidden="true" />
            {pins.length > 0 && <span className="badge quiet">{pins.length}</span>}
          </button>
          <div className="pop-wrap">
            <button
              type="button"
              className="icon-btn"
              aria-label={unread ? t('{n} new in your watch areas', { n: unread }) : t('Watch area alerts')}
              aria-expanded={alertsOpen}
              onClick={() => {
                setAlertsOpen((o) => !o);
                setUnread(0);
              }}
            >
              <Bell size={18} aria-hidden="true" />
              {unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}
            </button>
            {alertsOpen && (
              <div className="popover" role="dialog" aria-label={t('Watch area alerts')}>
                <h2>{t('In your watch areas')}</h2>
                {areaAlerts.length === 0 ? (
                  <p className="empty">
                    {areas.length === 0
                      ? t('Draw a watch area and new confirmed events inside it will show up here.')
                      : t('Nothing new since you started watching.')}
                  </p>
                ) : (
                  <ol className="rows">
                    {areaAlerts.slice(0, 30).map((a) => (
                      <li key={a.key}>
                        <button
                          type="button"
                          className="row"
                          onClick={() => {
                            setAlertsOpen(false);
                            pickEvent(a.event);
                          }}
                        >
                          <Mark layer={a.event.layer} severity={a.event.severity} />
                          <span className="row-text">
                            <span className="row-title">{tTitle(a.event.title)}</span>
                            <span className="row-place">{a.areaName}</span>
                          </span>
                          <span className="row-time">{ago(a.event.time, now)}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className={`icon-btn ${listening ? 'is-listening' : ''}`}
            onClick={() => setAssistantOpen((o) => !o)}
            aria-label={t('{name} assistant', { name: settings.assistantName })}
            aria-expanded={assistantOpen}
            title={t('{name} (Ctrl J, or V to speak)', { name: settings.assistantName })}
          >
            <AudioLines size={18} aria-hidden="true" />
          </button>
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label={t('Settings')} title={t('Settings')}>
            <Settings2 size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className="body">
        {layout === 'wide' && (
          <nav className="side side-left" aria-label={t('Layers, cameras, areas and sources')}>
            {layersPanel}
            {camsPanel}
            {areasPanel}
            {sourcesPanel}
          </nav>
        )}
        {layout === 'medium' && (
          <nav className="side side-left tabbed" aria-label={t('Panels')}>
            {tabbed}
          </nav>
        )}

        <div className="stage">
          <MapView
            ref={mapRef}
            options={mapOptions}
            initial={initial}
            hazards={mapHazards}
            cameras={shownCameras}
            myCameras={layers.mycams ? myCams : []}
            aircraft={aircraftBox ? (aircraft.data?.items ?? []) : []}
            ships={ships}
            news={newsOn && layers.news ? newsItems : []}
            satellites={satellites}
            aurora={layers.aurora ? (aurora.data?.items[0]?.cells ?? []) : []}
            areas={areas}
            selected={selection}
            drawing={drawing}
            placing={placing}
            follow={follow}
            onSelect={(sel) => {
              if (!sel || sel.kind !== 'satellite' || sel.item.id !== follow) setFollow(null);
              select(sel);
            }}
            onView={onView}
            onAreaDrawn={(box) => {
              setDrawing(false);
              setPending(box);
            }}
            onPlace={(lon, lat) => {
              setPlaced([lon, lat]);
              setPlacing(false);
              setTab('layers');
              if (layout === 'narrow') setSheetOpen(true);
            }}
            onStatus={setMapStatus}
          />

          {mapStatus === 'loading' && <p className="map-note">{t('Loading the map')}</p>}
          {mapStatus === 'failed' && <p className="map-note warn">{t('The base map did not load. Data is shown on a plain background.')}</p>}
          {drawing && (
            <p className="map-note draw">
              {t('Drag to draw a watch area.')}{' '}
              <button type="button" className="link" onClick={() => setDrawing(false)}>
                {t('Cancel')}
              </button>
            </p>
          )}
          {follow && (
            <p className="map-note draw">
              {t('Following {name}.', { name: sats.data?.items.find((x) => x.id === follow)?.name ?? t('satellite') })}{' '}
              <button type="button" className="link" onClick={() => setFollow(null)}>
                {t('Stop')}
              </button>
            </p>
          )}
          {assistantOpen && (
            <Assistant
              name={settings.assistantName}
              log={log}
              listening={listening}
              wakeWord={settings.wakeWord}
              consent={settings.voiceConsent}
              telemetry={{
                events24h: confirmed.filter((e) => now - e.time < 24 * 3600_000).length,
                feedsLive: healthy,
                feedsTotal: sources.length,
                kp: kp?.kp,
                kpLabel: kp ? kpLabel(kp.kp) : undefined,
                following: follow ? (sats.data?.items.find((x) => x.id === follow)?.name ?? undefined) : undefined,
              }}
              onConsent={() => setSetting('voiceConsent', true)}
              onAsk={ask}
              onListening={setListening}
              onClose={() => {
                setAssistantOpen(false);
                setListening(false);
                hush();
              }}
            />
          )}
          {placing && (
            <p className="map-note draw">
              {t('Click where the camera is.')}{' '}
              <button type="button" className="link" onClick={() => setPlacing(false)}>
                {t('Cancel')}
              </button>
            </p>
          )}

          <div className="map-tools" role="group" aria-label={t('Map controls')}>
            <button type="button" className="icon-btn" onClick={() => mapRef.current?.zoomBy(1)} aria-label={t('Zoom in')}>
              <Plus size={18} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" onClick={() => mapRef.current?.zoomBy(-1)} aria-label={t('Zoom out')}>
              <Minus size={18} aria-hidden="true" />
            </button>
            {'geolocation' in navigator && (
              <button type="button" className="icon-btn" onClick={locate} aria-label={t('Go to my location')}>
                <LocateFixed size={18} aria-hidden="true" />
              </button>
            )}
          </div>

          {wallOpen && (
            <CameraWall
              pins={pins}
              catalog={catalog}
              catalogLoading={cameras.loading}
              size={settings.wallSize}
              now={now}
              query={wallQuery?.text}
              queryAt={wallQuery?.at}
              onSize={(s) => setSetting('wallSize', s)}
              onToggle={togglePinFor}
              onMove={(id, to) => setPins((p) => movePin(p, id, to))}
              onClear={() => {
                setPins([]);
                logEvent('camera.pins.clear', String(pins.length));
              }}
              onShow={(c) => {
                setWallOpen(false);
                pickCamera(c);
              }}
              onClose={() => setWallOpen(false)}
            />
          )}

          {selection && layout !== 'narrow' && !wallOpen && (
            <Detail key={selectionId(selection)} sel={selection} now={now} camera={cameraExtras} onClose={() => setSelection(null)} />
          )}

          <p className="credit" dir="ltr" lang="en">
            <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">
              OpenFreeMap
            </a>{' '}
            <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">
              © OpenMapTiles
            </a>{' '}
            Data from{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              OpenStreetMap
            </a>{' '}
            <a href="https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" target="_blank" rel="noopener noreferrer">
              NASA GIBS
            </a>
            {layers.live && (
              <>
                {' '}
                GOES: NOAA · Himawari: JMA ·{' '}
                <a href="https://www.eumetsat.int" target="_blank" rel="noopener noreferrer">
                  Contains modified EUMETSAT Meteosat data {new Date().getUTCFullYear()}
                </a>
              </>
            )}
            {layers.radar && radarEnabled && (
              <>
                {' '}
                <a href="https://www.rainviewer.com" target="_blank" rel="noopener noreferrer">
                  RainViewer
                </a>
              </>
            )}
            {newsOn && layers.news && (
              <>
                {' '}
                <a href="https://www.gdeltproject.org/" target="_blank" rel="noopener noreferrer">
                  GDELT
                </a>
              </>
            )}
            {shipsOn && (
              <>
                {' '}
                <a href="https://www.digitraffic.fi/en/" target="_blank" rel="noopener noreferrer">
                  Fintraffic
                </a>{' '}
                <a href="https://www.barentswatch.no/" target="_blank" rel="noopener noreferrer">
                  Kystverket
                </a>
              </>
            )}
          </p>
        </div>

        {layout === 'wide' && (
          <aside className="side side-right" aria-label={t('Latest events')}>
            {(newsOn || myCams.length > 0) && (
              <div className="side-switch segmented" role="tablist" aria-label={t('Panels')}>
                <button type="button" role="tab" aria-selected={rightTab === 'events'} onClick={() => setRightTab('events')}>
                  {t('Events')}
                </button>
                {newsOn && (
                  <button type="button" role="tab" aria-selected={rightTab === 'news'} onClick={() => setRightTab('news')}>
                    {t('News')}
                    {newsItems.length > 0 && <span className="count">{int(newsItems.length)}</span>}
                  </button>
                )}
                {myCams.length > 0 && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === 'sightings'}
                    onClick={() => {
                      setRightTab('sightings');
                      setSightUnread(0);
                    }}
                  >
                    {t('Sightings')}
                    {sightUnread > 0 && <span className="count">{sightUnread}</span>}
                  </button>
                )}
              </div>
            )}
            {rightTab === 'news' && newsOn ? newsPanel : rightTab === 'sightings' && myCams.length > 0 ? sightingsPanel : feedPanel}
          </aside>
        )}
      </main>

      {layout === 'narrow' && (
        <div className="sheet" data-open={sheetOpen || selection ? '' : undefined}>
          <button
            type="button"
            className="sheet-grip"
            aria-label={sheetOpen ? t('Collapse panel') : t('Expand panel')}
            aria-expanded={sheetOpen}
            onClick={() => {
              if (selection) setSelection(null);
              else setSheetOpen((o) => !o);
            }}
          />
          {selection ? <Detail key={selectionId(selection)} sel={selection} now={now} camera={cameraExtras} onClose={() => setSelection(null)} /> : tabbed}
        </div>
      )}

      <footer className="dock">
        <Timeline
          events={allHazards}
          range={range}
          playhead={playhead}
          playing={playing}
          now={now}
          onRange={(r) => {
            setRange(r);
            setPlayhead(null);
            setPlaying(false);
          }}
          onPlayhead={setPlayhead}
          onPlaying={setPlaying}
        />
      </footer>

      {paletteOpen && (
        <Palette
          commands={commands}
          initial={paletteQuery}
          search={cameraSearch}
          searchNote={cameras.loading && catalog.length === 0 ? t('Loading the camera list…') : undefined}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          vaultState={vaultState}
          vaultMode={vaultMode}
          vaultReason={vault.reason}
          pushKey={config.data?.push ?? null}
          shipsAvailable={config.data?.ships === true}
          apiKeys={ownKeys}
          keyErrors={{
            ...((ownCams.data?.errors ?? {}) as Partial<Record<KeySource, string>>),
            ...(ownKeys.windy && webcams.error ? { windy: webcams.error } : {}),
          }}
          onApiKeys={setOwnKeys}
          onChange={(s) => setSettings(sanitizeSettings(s))}
          onClose={() => setSettingsOpen(false)}
          onRestore={restore}
        />
      )}
      <div className="sr-only" aria-live="polite">
        {unread > 0 ? t('{n} new events in your watch areas', { n: unread }) : ''}
      </div>
    </div>
  );
}
