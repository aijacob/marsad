import { useEffect, useRef, useState } from 'react';
import { BadgeCheck, CircleAlert, ExternalLink, Pin, PinOff, Search, X } from 'lucide-react';
import type { Camera, GeoEvent, NewsItem, Satellite, Ship } from '../../shared/types';
import type { Selection } from '../map/MapView';
import { MAX_PINS, regionQuery, type Near } from '../lib/pins';
import { cameraImageUrl, cameraLiveUrl } from '../lib/api';
import { ago, altitude, coords, distance, int, nearDistance, SEVERITY_LABEL, speedFromKmh, speedFromKnots, stamp, utc } from '../lib/format';
import { currentLang, locale, t, tNote, tTitle } from '../lib/i18n';
import { positionAt } from '../lib/orbits';
import { redact } from '../lib/mycams';
import { logEvent } from '../lib/activity';
import { Mark } from './Mark';
import { MyCameraFeed } from './MyCameras';
import { CropStrip, ZoomView, type ZoomItem } from './ZoomView';
import { engine, liveVideos } from '../lib/vision/engine';
import { labelName } from '../lib/vision/labels';


const KIND: Record<string, string> = {
  earthquake: 'Earthquake',
  wildfire: 'Wildfire',
  storm: 'Storm',
  cyclone: 'Tropical cyclone',
  volcano: 'Volcano',
  flood: 'Flood',
  drought: 'Drought',
  ice: 'Sea and lake ice',
  dust: 'Dust and haze',
  landslide: 'Landslide',
  snow: 'Snow',
  heat: 'Temperature extreme',
  tsunami: 'Tsunami',
  weather: 'Weather warning',
  other: 'Event',
};

const PUBLISHER: Record<string, string> = {
  usgs: 'US Geological Survey',
  eonet: 'NASA EONET',
  gdacs: 'GDACS',
  nws: 'US National Weather Service',
  tsunami: 'NOAA Tsunami Warning Centers',
};

const VERIFIED: Record<GeoEvent['verification'], string> = {
  reviewed: 'Reviewed',
  official: 'Official',
  corroborated: 'Corroborated',
  curated: 'Curated',
  preliminary: 'Preliminary',
};

const GROUP: Record<Satellite['group'], string> = {
  stations: 'Crewed space station',
  science: 'Earth and space science',
  weather: 'Weather satellite',
  navigation: 'Navigation (GPS, Galileo)',
  starlink: 'Starlink',
  mideast: 'Middle East satellite',
};

export const SHIP_KIND: Record<Ship['kind'], string> = {
  cargo: 'Cargo ship',
  tanker: 'Tanker',
  passenger: 'Passenger ship or ferry',
  fishing: 'Fishing vessel',
  tug: 'Tug or towing',
  highspeed: 'High-speed craft',
  service: 'Pilot, rescue or service vessel',
  military: 'Military or law enforcement',
  other: 'Vessel',
};

const ALERT_COLOUR = ['green', 'green', 'orange', 'red'];

/** The attribution each camera publisher's licence asks for, word for word where they give it. */
export function cameraCredit(id: string, now: number): string {
  if (id.startsWith('tfl-'))
    return 'Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database rights 2019.';
  if (id.startsWith('sg-'))
    return `Contains information from Traffic Images accessed on ${new Date(now).toISOString().slice(0, 10)} from data.gov.sg, made available under the terms of the Singapore Open Data Licence.`;
  if (id.startsWith('hk-')) return 'Source: Transport Department, The Government of the Hong Kong SAR, via DATA.GOV.HK.';
  if (id.startsWith('ca-')) return 'Source: California Department of Transportation (Caltrans).';
  if (id.startsWith('fi-')) return 'Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY.';
  if (id.startsWith('bc-')) return 'Source: DriveBC. Contains information licensed under the Open Government Licence – British Columbia.';
  if (id.startsWith('es-')) return 'Source: Dirección General de Tráfico (DGT), through the Spanish National Access Point, nap.dgt.es.';
  if (id.startsWith('nyc-')) return 'Source: New York City Department of Transportation (NYC DOT).';
  if (id.startsWith('wa-')) return 'Source: Washington State Department of Transportation (WSDOT).';
  if (id.startsWith('ia-')) return 'Source: Iowa Department of Transportation, Iowa DOT Open Data.';
  if (id.startsWith('is-')) return 'Source: Vegagerðin, the Icelandic Road and Coastal Administration.';
  if (id.startsWith('to-')) return 'Contains information licensed under the Open Government Licence – Toronto.';
  if (id.startsWith('nz-')) return 'Source: NZ Transport Agency Waka Kotahi, licensed under CC BY 4.0.';
  if (id.startsWith('de-')) return 'Source: Delaware Department of Transportation (DelDOT).';
  if (id.startsWith('lt-')) return 'Source: Via Lietuva, eismoinfo.lt.';
  if (id.startsWith('atx-')) return 'Source: City of Austin Transportation and Public Works, Austin open data (public domain).';
  if (id.startsWith('yyc-')) return 'Contains information licensed under the Open Government Licence – City of Calgary.';
  if (id.startsWith('sea-')) return 'Source: Seattle Department of Transportation (SDOT), City of Seattle open data.';
  if (id.startsWith('or-')) return 'Source: Oregon Department of Transportation, TripCheck.com.';
  if (id.startsWith('md-')) return 'Source: Maryland Department of Transportation State Highway Administration, CHART.';
  if (id.startsWith('on-')) return 'Source: Ontario 511, Ministry of Transportation Ontario.';
  if (id.startsWith('ab-')) return 'Source: 511 Alberta, Government of Alberta.';
  if (id.startsWith('ak-')) return 'Source: Alaska 511, Alaska Department of Transportation and Public Facilities.';
  if (id.startsWith('id-')) return 'Source: Idaho 511, Idaho Transportation Department.';
  if (id.startsWith('qld-')) return 'State of Queensland (Department of Transport and Main Roads) QLDtraffic API, licensed under CC BY 4.0 AU.';
  return '';
}

function shipCredit(s: Ship): string {
  return s.network === 'digitraffic'
    ? 'Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY.'
    : 'Contains data under the Norwegian licence for Open Government data (NLOD) distributed by the Norwegian Coastal Administration via BarentsWatch.';
}

export const NEWS_TOPIC: Record<NewsItem['topic'], string> = {
  disaster: 'Disaster',
  conflict: 'Conflict and security',
  protest: 'Protest',
  crime: 'Crime and justice',
  health: 'Health',
  politics: 'Politics',
  economy: 'Economy',
  other: 'General news',
};

/** "ara" → "Arabic", in the interface language, from the browser's own data. */
export function languageName(code: string): string {
  const iso1: Record<string, string> = { eng: 'en', ara: 'ar', spa: 'es', zho: 'zh', fra: 'fr', deu: 'de', rus: 'ru', por: 'pt', jpn: 'ja', kor: 'ko', hin: 'hi', urd: 'ur', fas: 'fa', tur: 'tr', ita: 'it', vie: 'vi', ind: 'id', heb: 'he', ukr: 'uk', pol: 'pl', nld: 'nl', ell: 'el', tha: 'th', ben: 'bn', msa: 'ms', sqi: 'sq', ron: 'ro', swe: 'sv' };
  try {
    return new Intl.DisplayNames(locale() ?? 'en', { type: 'language' }).of(iso1[code] ?? code) ?? code;
  } catch {
    return code;
  }
}

function NewsBody({ item, now }: { item: NewsItem; now: number }) {
  return (
    <>
      <p className="detail-sub">
        <span className="news-dot" aria-hidden="true" /> {t(NEWS_TOPIC[item.topic])}
      </p>
      <p className="verify is-prelim">
        <CircleAlert size={15} aria-hidden="true" />
        <span>{t('A news report as its publisher wrote it. Marsad has not checked it, and has not changed or filtered it.')}</span>
      </p>
      <dl>
        <Row label={t('Source')}>{item.domain}</Row>
        <Row label={t('Language')}>{languageName(item.lang)}</Row>
        <Row label={t('Seen')}>
          {stamp(item.time, now)} <span className="soft">({ago(item.time, now)})</span>
        </Row>
        {item.place && (
          <Row label={t('Place mentioned')}>
            {item.place}
            {item.precision === 'country' && <span className="soft"> ({t('country only')})</span>}
          </Row>
        )}
      </dl>
      <a className="out" href={item.url} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer">
        {t('Read it at {site}', { site: item.domain })} <ExternalLink size={14} aria-hidden="true" />
      </a>
      <p className="fine">{t('Found and placed on the map by the GDELT Project from the places the article mentions.')}</p>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="kv">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function CameraImage({ cam }: { cam: Camera }) {
  const [bust, setBust] = useState(() => Date.now());
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  useEffect(() => {
    setState('loading');
    setBust(Date.now());
    const timer = setInterval(() => setBust(Date.now()), Math.max(20, Math.min(cam.every ?? 20, 120)) * 1000);
    return () => clearInterval(timer);
  }, [cam.id, cam.every]);

  const every = cam.every ?? 20;
  const label = t('Latest still from the {name} camera', { name: cam.name });
  const img = <img src={cameraImageUrl(cam.id, bust)} alt={label} onLoad={() => setState('ok')} onError={() => setState('error')} data-state={state} />;
  return (
    <figure className="camera">
      {cam.link ? (
        <a href={cam.link} target="_blank" rel="noopener noreferrer" title={t('Open this webcam on its own page')}>
          {img}
        </a>
      ) : (
        img
      )}
      <figcaption>
        {state === 'error'
          ? t('This camera is not sending pictures right now.')
          : every >= 90
            ? t('The camera takes a new still about every {n} minutes.', { n: Math.round(every / 60) })
            : t('A new still every 20 seconds or so.')}
      </figcaption>
    </figure>
  );
}

/** Live video relayed by the Marsad server: the browser never contacts the publisher. */
export function CameraLive({ cam, onFail, compact = false }: { cam: Camera; onFail(): void; compact?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const fail = useRef(onFail);
  fail.current = onFail;

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    setState('loading');
    const url = cameraLiveUrl(cam.id);
    liveVideos.set(`pub:${cam.id}`, el);
    let destroy: (() => void) | undefined;
    let cancelled = false;
    const broke = () => {
      if (cancelled) return;
      setState('error');
      fail.current();
    };
    import('hls.js/light')
      .then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: false, liveSyncDurationCount: 2, xhrSetup: (xhr) => {
            xhr.withCredentials = false;
          } });
          // Some cameras send the odd frame the browser cannot decode. Reset
          // the decoder and carry on a few times before giving up, and retry
          // the network once, so one bad frame does not end the video.
          let mediaTries = 0;
          let totalTries = 0;
          let netTries = 0;
          const recoverMedia = () => {
            if (cancelled) return;
            if (mediaTries >= 4 || totalTries >= 20) return broke();
            mediaTries += 1;
            totalTries += 1;
            setTimeout(() => !cancelled && hls.recoverMediaError(), 300 * mediaTries);
          };
          hls.on(Hls.Events.ERROR, (_e, d) => {
            if (d.type === Hls.ErrorTypes.MEDIA_ERROR && (d.fatal || d.details === 'bufferAppendingError')) recoverMedia();
            else if (d.fatal && d.type === Hls.ErrorTypes.NETWORK_ERROR && netTries < 1) {
              netTries += 1;
              hls.startLoad();
            } else if (d.fatal) broke();
          });
          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            mediaTries = 0;
          });
          el.addEventListener('error', recoverMedia);
          hls.loadSource(url);
          hls.attachMedia(el);
          destroy = () => {
            el.removeEventListener('error', recoverMedia);
            hls.destroy();
          };
        } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
          el.addEventListener('error', broke, { once: true });
          el.src = url;
        } else {
          broke();
        }
      })
      .catch(broke);
    return () => {
      cancelled = true;
      destroy?.();
      el.removeAttribute('src');
      el.load();
      if (liveVideos.get(`pub:${cam.id}`) === el) liveVideos.delete(`pub:${cam.id}`);
    };
  }, [cam.id]);

  return (
    <figure className="camera">
      <video
        ref={video}
        muted
        autoPlay
        playsInline
        controls={!compact}
        aria-label={t('Live video from the {name} camera', { name: cam.name })}
        onPlaying={() => setState('ok')}
        data-state={state}
      />
      {(!compact || state === 'error') && (
        <figcaption>
          {state === 'error' ? (
            cam.videoOnly ? t('The live video is not available right now.') : t('The live video is not available right now, showing stills instead.')
          ) : (
            <>
              <span className="live-dot" aria-hidden="true" /> {state === 'ok' ? t('Live video, about half a minute behind.') : t('Connecting to the live video…')}
            </>
          )}
        </figcaption>
      )}
    </figure>
  );
}

function CameraView({ cam }: { cam: Camera }) {
  const [mode, setMode] = useState<'live' | 'still'>(cam.live ? 'live' : 'still');
  if (cam.videoOnly) {
    // No stills from this publisher: live video or nothing.
    return (
      <>
        <CameraLive cam={cam} onFail={() => {}} />
        <PublicLook cam={cam} live />
      </>
    );
  }
  return (
    <>
      {cam.live && (
        <div className="segmented small cam-mode" role="radiogroup" aria-label={t('Camera view')}>
          <button type="button" role="radio" aria-checked={mode === 'live'} onClick={() => setMode('live')}>
            <span className="live-dot" aria-hidden="true" /> {t('Live video')}
          </button>
          <button type="button" role="radio" aria-checked={mode === 'still'} onClick={() => setMode('still')}>
            {t('Stills')}
          </button>
        </div>
      )}
      {mode === 'live' && cam.live ? <CameraLive cam={cam} onFail={() => setMode('still')} /> : <CameraImage cam={cam} />}
      <PublicLook cam={cam} live={mode === 'live' && !!cam.live} />
    </>
  );
}

/**
 * "What is in this picture?" for a public camera: the objects in the current
 * picture, with close-ups and zoom. It looks once, when asked, keeps nothing,
 * and never reads number plates: plates are only read on your own cameras.
 */
function PublicLook({ cam, live }: { cam: Camera; live: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [result, setResult] = useState<{ frame: string; items: ZoomItem[]; summary: string } | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [error, setError] = useState('');
  const lang = currentLang();

  const look = async () => {
    setState('busy');
    setFocus(null);
    try {
      if (!(await engine.start())) throw new Error(engine.error);
      let bitmap: ImageBitmap;
      const v = liveVideos.get(`pub:${cam.id}`);
      if (live && v && v.readyState >= 2 && v.videoWidth) bitmap = await createImageBitmap(v);
      else if (cam.videoOnly) throw new Error(t('Wait for the live video to start, then try again.'));
      else {
        const res = await fetch(cameraImageUrl(cam.id, Date.now()), { cache: 'no-store', credentials: 'omit' });
        if (!res.ok) throw new Error(t('This camera is not sending pictures right now.'));
        bitmap = await createImageBitmap(await res.blob());
      }
      const r = await engine.analyze(`pub:${cam.id}`, bitmap, { minScore: 0.35, quietFor: 0, force: true, plates: false });
      if (r.skipped) return;
      logEvent('look.public', `${cam.name} · ${r.objects.length}`);
      const counts = new Map<string, number>();
      for (const o of r.objects) counts.set(o.label, (counts.get(o.label) ?? 0) + 1);
      const summary = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${n} × ${labelName(l, lang)}`).join(lang === 'ar' ? '، ' : ', ');
      const items: ZoomItem[] = [];
      for (const o of r.objects) {
        const crop = o.crop || undefined;
        items.push({ box: o.box, label: labelName(o.label, lang), crop, cropBox: crop ? o.cropBox : undefined, tone: o.label === 'person' ? 'person' : undefined });
      }
      setResult({ frame: r.thumb, items, summary });
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState('error');
    }
  };

  return (
    <div className="public-look">
      <button type="button" className="btn small" onClick={look} disabled={state === 'busy'}>
        {state === 'busy' ? t('Looking…') : state === 'done' ? t('Look again') : t('What is in this picture?')}
      </button>
      {state === 'error' && <p className="field-error">{t('Could not look: {why}', { why: error })}</p>}
      {state === 'done' && result && (
        <>
          <p className="soft">{result.items.length ? result.summary : t('Nothing recognised in this picture.')}</p>
          {result.items.length > 0 && (
            <>
              <ZoomView frame={result.frame} alt={t('Objects found in this picture')} items={result.items} focus={focus} onFocus={setFocus} />
              <CropStrip items={result.items} focus={focus} onFocus={setFocus} />
            </>
          )}
          <p className="fine tight">{t('Recognised in your browser. Nothing is kept, and number plates are never read on public cameras.')}</p>
        </>
      )}
    </div>
  );
}

function SatelliteBody({ sat, now }: { sat: Satellite; now: number }) {
  const [tick, setTick] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const st = positionAt(sat, new Date(tick));
  const age = now - sat.epoch;
  return (
    <>
      <p className="detail-sub">{t(GROUP[sat.group])}{sat.operator ? ` · ${sat.operator}` : ''}</p>
      {st ? (
        <dl>
          <Row label={t('Over')}>{coords(st.lat, st.lon)}</Row>
          <Row label={t('Altitude')}>{distance(st.altKm)}</Row>
          <Row label={t('Speed')}>{speedFromKmh(st.speedKmh)}</Row>
          <Row label={t('Catalogue no.')}>{sat.id}</Row>
          <Row label={t('Elements from')}>{ago(sat.epoch, now)}</Row>
        </dl>
      ) : (
        <p className="empty">{t('The position could not be worked out from these orbital elements.')}</p>
      )}
      <p className="verify">
        <BadgeCheck size={15} aria-hidden="true" />
        <span>
          {age > 3 * 86_400_000
            ? t('Position worked out in your browser every second from validated orbital elements, which are a few days old, so it may be off by some kilometres.')
            : t('Position worked out in your browser every second from validated orbital elements.')}
        </span>
      </p>
      {sat.id === '25544' && (
        <a className="out iss-live" href="https://www.youtube.com/playlist?list=PL2aBZuCeDwlQMf6xMgQAUAY_nbHAgW5jz" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          <span className="live-dot" aria-hidden="true" /> {t("Watch NASA's live video from the station")} <ExternalLink size={14} aria-hidden="true" />
        </a>
      )}
    </>
  );
}

function ShipBody({ ship, now }: { ship: Ship; now: number }) {
  const moving = (ship.speedKt ?? 0) >= 0.8;
  return (
    <>
      <p className="detail-sub">{t(SHIP_KIND[ship.kind])}</p>
      <dl>
        {ship.status && <Row label={t('Status')}>{t(ship.status)}</Row>}
        {ship.speedKt !== undefined && <Row label={t('Speed')}>{moving ? speedFromKnots(ship.speedKt) : t('Stopped')}</Row>}
        {moving && ship.course !== undefined && <Row label={t('Course')}>{int(ship.course)}°</Row>}
        {ship.destination && <Row label={t('Heading for')}>{ship.destination}</Row>}
        <Row label={t('Position')}>{coords(ship.lat, ship.lon)}</Row>
        <Row label={t('Reported')}>{ago(ship.time, now)}</Row>
        <Row label={t('MMSI')}>{ship.id}</Row>
      </dl>
      <p className="verify">
        <BadgeCheck size={15} aria-hidden="true" />
        <span>{t('Broadcast by the ship itself over AIS, received by a coastal authority, and checked for impossible jumps.')}</span>
      </p>
      <p className="fine">{shipCredit(ship)}</p>
    </>
  );
}

/** What the camera card needs from the rest of the app: pins and what is nearby. */
export interface CameraExtras {
  pinned(id: string): boolean;
  pinCount: number;
  onPin(c: Camera): void;
  onPinMany(cams: Camera[]): void;
  nearby: Near<Camera>[];
  events: Near<GeoEvent>[];
  news: Near<NewsItem>[];
  /** the camera list is still loading, so nearby cameras are not known yet */
  loading: boolean;
  onPick(sel: Selection): void;
  onSearch(query: string): void;
  onWall(): void;
}

function PinButton({ cam, x }: { cam: Camera; x: CameraExtras }) {
  const on = x.pinned(cam.id);
  const full = !on && x.pinCount >= MAX_PINS;
  const label = on ? t('Take off the camera wall') : full ? t('The camera wall is full ({n} cameras)', { n: MAX_PINS }) : t('Pin to the camera wall');
  return (
    <button type="button" className={`icon-btn ${on ? 'is-on' : ''}`} aria-pressed={on} disabled={full} onClick={() => x.onPin(cam)} aria-label={label} title={label}>
      {on ? <PinOff size={18} aria-hidden="true" /> : <Pin size={18} aria-hidden="true" />}
    </button>
  );
}

function CameraAround({ cam, x, now }: { cam: Camera; x: CameraExtras; now: number }) {
  const unpinned = x.nearby.filter((n) => !x.pinned(n.item.id)).map((n) => n.item);
  const room = Math.max(0, MAX_PINS - x.pinCount);
  const willAdd = [...(x.pinned(cam.id) ? [] : [cam]), ...unpinned].slice(0, room);
  const nNearby = willAdd.filter((c) => c.id !== cam.id).length;
  const place = regionQuery(cam);
  return (
    <section className="around" aria-labelledby="around-title">
      <h3 id="around-title">{t('Around this camera')}</h3>
      <div className="around-actions">
        <button type="button" className="btn small" onClick={x.onWall}>
          {x.pinned(cam.id) ? t('Open the camera wall') : t('Camera wall')}
          {x.pinCount > 0 && <span className="count">{x.pinCount}</span>}
        </button>
        <button type="button" className="btn small" onClick={() => x.onSearch(place)}>
          <Search size={14} aria-hidden="true" /> {t('More cameras in {place}', { place })}
        </button>
      </div>

      <h4>{t('Nearby cameras')}</h4>
      {x.nearby.length === 0 ? (
        <p className="empty">{x.loading ? t('Loading the camera list…') : t('No other public cameras within 15 km.')}</p>
      ) : (
        <>
          <ul className="rows around-list">
            {x.nearby.map(({ item: c, km }) => {
              const on = x.pinned(c.id);
              const full = !on && x.pinCount >= MAX_PINS;
              return (
                <li key={c.id} className="around-row">
                  <button type="button" className="row" onClick={() => x.onPick({ kind: 'camera', item: c })}>
                    <span className={`cam-dot ${c.live ? 'is-live' : ''}`} aria-hidden="true" />
                    <span className="row-text">
                      <span className="row-title" dir="auto">{c.name}</span>
                      <span className="row-place">{c.live ? t('Live video') : c.region}</span>
                    </span>
                    <span className="row-time">{nearDistance(km)}</span>
                  </button>
                  <button
                    type="button"
                    className={`icon-btn tiny ${on ? 'is-on' : ''}`}
                    aria-pressed={on}
                    disabled={full}
                    onClick={() => x.onPin(c)}
                    aria-label={on ? t('Take {name} off the camera wall', { name: c.name }) : t('Pin {name} to the camera wall', { name: c.name })}
                    title={on ? t('Take off the camera wall') : t('Pin to the camera wall')}
                  >
                    {on ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
          {nNearby >= 2 && (
            <button type="button" className="link" onClick={() => x.onPinMany(willAdd)}>
              {x.pinned(cam.id) ? t('Pin the {n} nearby cameras to the wall', { n: nNearby }) : t('Pin this camera and the {n} nearby to the wall', { n: nNearby })}
            </button>
          )}
        </>
      )}

      <h4>{t('Happening nearby')}</h4>
      {x.events.length === 0 && x.news.length === 0 ? (
        <p className="empty">{t('No events within 250 km and no news placed near here right now.')}</p>
      ) : (
        <ul className="rows around-list">
          {x.events.map(({ item: e, km }) => (
            <li key={e.id}>
              <button type="button" className="row" onClick={() => x.onPick({ kind: 'event', item: e })}>
                <Mark layer={e.layer} severity={e.severity} />
                <span className="row-text">
                  <span className="row-title">{tTitle(e.title)}</span>
                  <span className="row-place">{t('{d} away', { d: nearDistance(km) })}</span>
                </span>
                <span className="row-time">{ago(e.time, now)}</span>
              </button>
            </li>
          ))}
          {x.news.map(({ item: n, km }) => (
            <li key={n.id}>
              <button type="button" className="row" onClick={() => x.onPick({ kind: 'news', item: n })}>
                <span className="news-dot" aria-hidden="true" />
                <span className="row-text">
                  <span className="row-title" dir="auto">{n.title}</span>
                  <span className="row-place">{t('{source}, {d} away', { source: n.domain, d: nearDistance(km) })}</span>
                </span>
                <span className="row-time">{ago(n.time, now)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Detail({ sel, onClose, now, camera }: { sel: Selection; onClose(): void; now: number; camera?: CameraExtras }) {
  let body: React.ReactNode;
  let title: string;

  if (sel.kind === 'event') {
    const e = sel.item;
    title = tTitle(e.title);
    const prelim = e.verification === 'preliminary';
    const kind = t(KIND[e.kind] ?? 'Event');
    body = (
      <>
        <p className="detail-sub">
          <Mark layer={e.layer} severity={e.severity} />
          {e.layer === 'alerts' ? t('{kind}, {colour} alert', { kind, colour: t(ALERT_COLOUR[e.severity]) }) : kind}
        </p>
        <p className={`verify ${prelim ? 'is-prelim' : ''}`}>
          {prelim ? <CircleAlert size={15} aria-hidden="true" /> : <BadgeCheck size={15} aria-hidden="true" />}
          <span>
            <strong>{t(VERIFIED[e.verification])}.</strong> {tNote(e.verificationNote)}.
          </span>
        </p>
        <dl>
          {e.place && <Row label={t('Where')}>{e.place}</Row>}
          <Row label={t('When')}>
            {stamp(e.time, now)} <span className="soft">({ago(e.time, now)})</span>
          </Row>
          {e.expires && <Row label={t('Until')}>{stamp(e.expires, now)}</Row>}
          {e.layer !== 'alerts' && e.layer !== 'tsunami' && <Row label={t('Severity')}>{t(SEVERITY_LABEL[e.severity])}</Row>}
          {e.magnitude !== undefined && (e.layer === 'earthquakes' || e.layer === 'tsunami') && (
            <Row label={e.layer === 'tsunami' ? t('Earthquake magnitude') : t('Magnitude')}>{e.magnitude.toFixed(1)}</Row>
          )}
          {e.magnitude !== undefined && e.layer === 'events' && e.unit && (
            <Row label={e.kind === 'storm' ? t('Wind') : t('Size')}>
              {e.unit === 'kts' ? speedFromKnots(e.magnitude) : `${int(e.magnitude)} ${e.unit.replace('NM^2', t('sq nautical miles'))}`}
            </Row>
          )}
          {e.depthKm !== undefined && <Row label={t('Depth')}>{distance(e.depthKm)}</Row>}
          {e.detail && (
            <Row label={e.layer === 'weather' || e.layer === 'tsunami' ? t('Notice') : t('People')}>{e.detail}</Row>
          )}
          <Row label={t('Position')}>{coords(e.lat, e.lon)}</Row>
          <Row label={t('Reported by')}>{t(PUBLISHER[e.source] ?? e.source)}</Row>
        </dl>
        {e.layer === 'tsunami' && e.severity >= 2 && (
          <p className="callout warn">
            {t('If you are on a coast named in this bulletin, follow your local emergency authority. Do not wait for this map.')}
          </p>
        )}
        {e.link && (
          <a className="out" href={e.link} target="_blank" rel="noopener noreferrer">
            {e.layer === 'tsunami' ? t('Read the full bulletin') : t("Read the publisher's report")} <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
        <p className="fine">{utc(e.time)}</p>
      </>
    );
  } else if (sel.kind === 'camera') {
    const c = sel.item;
    title = c.name;
    body = (
      <>
        <p className="detail-sub">
          {c.id.startsWith('wy-')
            ? t('Webcam, {region}', { region: c.region })
            : c.id.startsWith('fi-')
            ? t('Road weather camera, {region}', { region: c.region })
            : c.id.startsWith('bc-')
              ? t('Highway camera, {region}', { region: c.region })
            : c.view
              ? t('Traffic camera, {region}, facing {view}', { region: c.region, view: c.view.toLowerCase() })
              : t('Traffic camera, {region}', { region: c.region })}
        </p>
        <CameraView cam={c} />
        {c.id.startsWith('wy-') ? (
          // Windy's terms: this credit, and every picture linked to the webcam's page.
          <p className="fine">
            Webcams provided by{' '}
            <a href="https://www.windy.com/" target="_blank" rel="noopener noreferrer">
              windy.com
            </a>{' '}
            &middot;{' '}
            <a href="https://www.windy.com/webcams/add" target="_blank" rel="noopener noreferrer">
              add a webcam
            </a>
          </p>
        ) : (
          <p className="fine">{cameraCredit(c.id, now)}</p>
        )}
        {camera && <CameraAround cam={c} x={camera} now={now} />}
      </>
    );
  } else if (sel.kind === 'mycam') {
    const c = sel.item;
    title = c.name;
    body = (
      <>
        <p className="detail-sub">{t('Your camera')}</p>
        <MyCameraFeed cam={c} />
        <p className="fine">{t('{address}. Loaded directly by your browser, never through Marsad.', { address: redact(c.url) })}</p>
      </>
    );
  } else if (sel.kind === 'aircraft') {
    const a = sel.item;
    title = a.callsign || t('Aircraft {id}', { id: a.id.toUpperCase() });
    body = (
      <>
        <p className="detail-sub">{a.onGround ? t('On the ground') : t('In flight')}</p>
        <dl>
          {a.type && <Row label={t('Type')}>{a.type}</Row>}
          {!a.onGround && a.altFt !== undefined && <Row label={t('Altitude')}>{altitude(a.altFt)}</Row>}
          {a.speedKt !== undefined && <Row label={t('Ground speed')}>{speedFromKnots(a.speedKt)}</Row>}
          {a.track !== undefined && <Row label={t('Heading')}>{int(a.track)}°</Row>}
          <Row label={t('Transponder')}>{a.id.toUpperCase()}</Row>
          <Row label={t('Position')}>{coords(a.lat, a.lon)}</Row>
        </dl>
        <a className="out" href={`https://globe.adsb.lol/?icao=${encodeURIComponent(a.id)}`} target="_blank" rel="noopener noreferrer">
          {t('Follow on adsb.lol')} <ExternalLink size={14} aria-hidden="true" />
        </a>
        <p className="fine">{t('Data from adsb.lol, available under the Open Database License (ODbL).')}</p>
      </>
    );
  } else if (sel.kind === 'ship') {
    title = sel.item.name || t('Vessel {id}', { id: sel.item.id });
    body = <ShipBody ship={sel.item} now={now} />;
  } else if (sel.kind === 'news') {
    title = sel.item.title;
    body = <NewsBody item={sel.item} now={now} />;
  } else {
    title = sel.item.name;
    body = <SatelliteBody sat={sel.item} now={now} />;
  }

  return (
    <aside className="detail" aria-labelledby="detail-title">
      <header>
        <h2 id="detail-title" dir="auto">{title}</h2>
        <span className="detail-actions">
          {sel.kind === 'camera' && camera && <PinButton cam={sel.item} x={camera} />}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('Close details')}>
            <X size={18} aria-hidden="true" />
          </button>
        </span>
      </header>
      {body}
    </aside>
  );
}
