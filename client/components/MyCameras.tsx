import { useEffect, useRef, useState } from 'react';
import { Crosshair, MapPin, Plus, ScanEye, Trash2 } from 'lucide-react';
import { newId } from '../lib/watch';
import { cameraUrlProblem, DEFAULT_VISION, guessKind, KIND_LABEL, redact, type MyCamera, type MyCameraKind } from '../lib/mycams';
import { liveVideos } from '../lib/vision/engine';
import type { CamVisionStatus } from '../lib/vision/useVision';
import { ago } from '../lib/format';
import { t } from '../lib/i18n';

interface Props {
  cameras: MyCamera[];
  allowedOrigins: string[];
  placing: boolean;
  placed: [number, number] | null;
  canSave: boolean;
  onPlaceStart(): void;
  onPlaceCancel(): void;
  onUseCentre(): void;
  onAdd(cam: MyCamera): void;
  onRemove(id: string): void;
  onFocus(cam: MyCamera): void;
  onUpdate(cam: MyCamera): void;
  visionStatus: Record<string, CamVisionStatus>;
  now: number;
}

export function MyCameras(p: Props) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<MyCameraKind>('snapshot');
  const [refresh, setRefresh] = useState(10);

  const problem = url ? cameraUrlProblem(url, p.allowedOrigins) : null;
  const ready = !!url && !problem && !!p.placed && name.trim().length > 0;

  const reset = () => {
    setOpen(false);
    setName('');
    setUrl('');
    setKind('snapshot');
    setRefresh(10);
    p.onPlaceCancel();
  };

  return (
    <section aria-labelledby="mycams-title">
      <header className="panel-head">
        <h2 id="mycams-title">{t('My cameras')}</h2>
        {!open && p.cameras.length < 50 && (
          <button type="button" className="btn small" onClick={() => setOpen(true)} disabled={!p.allowedOrigins.length}>
            <Plus size={15} aria-hidden="true" /> {t('Add')}
          </button>
        )}
      </header>

      {!p.allowedOrigins.length && (
        <p className="empty">
          {t('Connect your own cameras, like a doorbell or an office lobby, and see them on the map. Whoever runs this Marsad server switches this on by listing the camera addresses it may load from')}{' '}
          (<code>PERSONAL_CAMERA_ORIGINS</code>).
        </p>
      )}

      {open && (
        <form
          className="area-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready || !p.placed) return;
            p.onAdd({ id: newId(), name: name.trim().slice(0, 60), url: url.trim(), kind, refresh, lon: p.placed[0], lat: p.placed[1] });
            reset();
          }}
        >
          <label>
            <span>{t('Name')}</span>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t('Front door, office lobby')} autoFocus />
          </label>
          <label>
            <span>{t('Feed address')}</span>
            <input
              value={url}
              inputMode="url"
              spellCheck={false}
              autoComplete="off"
              maxLength={2000}
              onChange={(e) => {
                setUrl(e.target.value);
                setKind(guessKind(e.target.value));
              }}
              placeholder={p.allowedOrigins[0] ? `${p.allowedOrigins[0]}/api/front/latest.jpg` : 'https://'}
            />
          </label>
          {problem && <p className="field-error">{problem}</p>}
          <label>
            <span>{t('Type')}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as MyCameraKind)}>
              {(Object.keys(KIND_LABEL) as MyCameraKind[]).map((k) => (
                <option key={k} value={k}>
                  {t(KIND_LABEL[k])}
                </option>
              ))}
            </select>
          </label>
          {kind === 'snapshot' && (
            <label>
              <span>{t('Refresh every')}</span>
              <select value={refresh} onChange={(e) => setRefresh(Number(e.target.value))}>
                {[2, 5, 10, 30, 60].map((s) => (
                  <option key={s} value={s}>
                    {t('{n} seconds', { n: s })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="place">
            <span className="field-label">{t('Where it is')}</span>
            {p.placed ? (
              <span className="soft">
                <MapPin size={14} aria-hidden="true" /> {p.placed[1].toFixed(4)}, {p.placed[0].toFixed(4)}
              </span>
            ) : p.placing ? (
              <span className="soft">{t('Click the map where the camera is.')}</span>
            ) : null}
            <div className="form-actions">
              <button type="button" className="btn small" onClick={p.onPlaceStart}>
                <Crosshair size={15} aria-hidden="true" /> {t('Pick on map')}
              </button>
              <button type="button" className="link" onClick={p.onUseCentre}>
                {t('Use map centre')}
              </button>
            </div>
          </div>
          {!p.canSave && <p className="field-error">{t('Saving is off in this browser, so this camera will be forgotten when you close the tab.')}</p>}
          <p className="fine tight">
            {t('The address stays encrypted in this browser. Your browser loads the feed directly; the Marsad server never sees it.')}
          </p>
          <div className="form-actions">
            <button type="submit" className="btn primary small" disabled={!ready}>
              {t('Save camera')}
            </button>
            <button type="button" className="link" onClick={reset}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}

      {p.cameras.length > 0 && (
        <ul className="area-list">
          {p.cameras.map((c) => (
            <li key={c.id} className="area cam-row">
              <div className="cam-row-head">
                <button type="button" className="area-name" onClick={() => p.onFocus(c)}>
                  {c.name}
                  <span>{redact(c.url)}</span>
                </button>
                <button type="button" className="icon-btn" onClick={() => p.onRemove(c.id)} aria-label={t('Remove {name}', { name: c.name })}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
              <VisionControls cam={c} status={p.visionStatus[c.id]} now={p.now} onChange={(vision) => p.onUpdate({ ...c, vision })} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function VisionControls({ cam, status, now, onChange }: { cam: MyCamera; status?: CamVisionStatus; now: number; onChange(v: NonNullable<MyCamera['vision']>): void }) {
  const v = cam.vision ?? { ...DEFAULT_VISION, on: false };
  const [alerts, setAlerts] = useState(v.alerts.join(', '));
  return (
    <div className="cam-vision">
      <label className="check">
        <input type="checkbox" checked={v.on} onChange={(e) => onChange({ ...v, on: e.target.checked })} />
        <span>
          <ScanEye size={14} aria-hidden="true" /> {t('Recognise objects')}
        </span>
      </label>
      {v.on && (
        <>
          <p className="fine tight">
            {!status || status.state === 'waiting'
              ? t('Getting ready…')
              : status.state === 'watching'
                ? t('Watching. Last look {when}.', { when: status.at ? ago(status.at, now) : '' })
                : status.state === 'open-to-watch'
                  ? t('Video cameras are watched while their picture is open on screen.')
                  : status.state === 'blocked'
                    ? t('The camera does not let this site read its pictures. Its server needs to allow this site (CORS: Access-Control-Allow-Origin).')
                    : t('Could not look: {why}', { why: status.note ?? '' })}
          </p>
          <label className="check">
            <input type="checkbox" checked={v.plates === true} onChange={(e) => onChange({ ...v, plates: e.target.checked })} />
            <span>{t('Read number plates')}</span>
          </label>
          {v.plates && (
            <p className="fine tight">
              {t('Plates are read in this browser and kept only in its encrypted store, for 14 days. Number plates are personal data in the UAE, the EU and many other places: read them only where you are responsible for the property, and put up a sign where the law asks for one.')}
            </p>
          )}
          <div className="cam-vision-row">
            <label>
              <span>{t('Look every')}</span>
              <select value={v.every} onChange={(e) => onChange({ ...v, every: Number(e.target.value) })}>
                {[5, 10, 15, 30, 60, 120].map((n) => (
                  <option key={n} value={n}>
                    {t('{n} seconds', { n })}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('Alert me about')}</span>
              <input
                value={alerts}
                maxLength={300}
                placeholder={t('person, car, my van')}
                dir="auto"
                onChange={(e) => setAlerts(e.target.value)}
                onBlur={() =>
                  onChange({
                    ...v,
                    alerts: [...new Set(alerts.split(/[,،]/).map((a) => a.trim()).filter((a) => a && a.length <= 60))].slice(0, 20),
                  })
                }
              />
            </label>
          </div>
        </>
      )}
    </div>
  );
}

/** Plays a personal camera: refreshed stills, an MJPEG stream, or HLS video. */
export function MyCameraFeed({ cam }: { cam: MyCamera }) {
  const [bust, setBust] = useState(() => Date.now());
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    setState('loading');
    if (cam.kind !== 'snapshot') return;
    const t = setInterval(() => setBust(Date.now()), cam.refresh * 1000);
    return () => clearInterval(t);
  }, [cam]);

  useEffect(() => {
    if (cam.kind !== 'hls' || !video.current) return;
    const el = video.current;
    let destroy: (() => void) | undefined;
    let cancelled = false;
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = cam.url;
    } else {
      import('hls.js/light').then(({ default: Hls }) => {
        if (cancelled || !Hls.isSupported()) {
          if (!cancelled) setState('error');
          return;
        }
        const hls = new Hls({ enableWorker: false, lowLatencyMode: true, xhrSetup: (xhr) => {
          xhr.withCredentials = false;
        } });
        hls.on(Hls.Events.ERROR, (_e, d) => d.fatal && setState('error'));
        hls.loadSource(cam.url);
        hls.attachMedia(el);
        destroy = () => hls.destroy();
      });
    }
    // Recognition reads frames from the video that is playing.
    liveVideos.set(cam.id, el);
    return () => {
      cancelled = true;
      destroy?.();
      el.removeAttribute('src');
      if (liveVideos.get(cam.id) === el) liveVideos.delete(cam.id);
    };
  }, [cam]);

  // Stills are fetched straight into memory (no-store), so pictures from your
  // own cameras are never written to the browser's disk cache. A camera that
  // does not allow this site to read its pictures falls back to a plain image.
  const [memSrc, setMemSrc] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  useEffect(() => {
    if (cam.kind !== 'snapshot' || plain) return;
    let url: string | null = null;
    let cancelled = false;
    fetch(cam.url, { mode: 'cors', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (cancelled) return;
        url = URL.createObjectURL(b);
        setMemSrc((old) => {
          if (old) URL.revokeObjectURL(old);
          return url;
        });
      })
      .catch((err) => {
        if (!cancelled && err instanceof TypeError) setPlain(true);
        else if (!cancelled) setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [cam, bust, plain]);
  useEffect(() => () => setMemSrc((old) => (old && URL.revokeObjectURL(old), null)), [cam.id]);

  const src =
    cam.kind === 'snapshot'
      ? plain
        ? `${cam.url}${cam.url.includes('?') ? '&' : '?'}_=${bust}`
        : (memSrc ?? undefined)
      : cam.url;

  return (
    <figure className="camera">
      {cam.kind === 'hls' ? (
        <video ref={video} muted autoPlay playsInline controls crossOrigin={cam.vision?.on ? 'anonymous' : undefined} onPlaying={() => setState('ok')} onError={() => setState('error')} />
      ) : (
        <img
          src={src}
          alt={t('Live view from {name}', { name: cam.name })}
          referrerPolicy="no-referrer"
          onLoad={() => setState('ok')}
          onError={() => setState('error')}
          data-state={state}
        />
      )}
      <figcaption>
        {state === 'error'
          ? t('Could not load this camera. Check it is online and allows this site.')
          : cam.kind === 'snapshot'
            ? t('A new still every {n} seconds.', { n: cam.refresh })
            : t('Live stream.')}
      </figcaption>
    </figure>
  );
}
