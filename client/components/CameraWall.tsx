import { useEffect, useMemo, useRef, useState } from 'react';
import { GripVertical, MapPin, Maximize2, Minimize2, Pin, PinOff, Play, Search, Square, X } from 'lucide-react';
import type { Camera } from '../../shared/types';
import { cameraImageUrl } from '../lib/api';
import { clock } from '../lib/format';
import { t } from '../lib/i18n';
import { logEvent } from '../lib/activity';
import { MAX_LIVE_TILES, MAX_PINS, WALL_REFRESH_S, searchCameras, type PinnedCamera } from '../lib/pins';
import { CameraLive, cameraCredit } from './Detail';

export type WallSize = 'small' | 'medium' | 'large';

interface Props {
  pins: PinnedCamera[];
  /** every public camera this browser knows about, for search */
  catalog: Camera[];
  catalogLoading: boolean;
  size: WallSize;
  now: number;
  /** text to search for as the wall opens, e.g. from a camera card */
  query?: string;
  /** when that search was asked for, so asking again for the same words still applies it */
  queryAt?: number;
  onSize(size: WallSize): void;
  onToggle(c: Camera): void;
  onMove(id: string, toId: string): void;
  onClear(): void;
  onShow(c: Camera): void;
  onClose(): void;
}

const SUGGEST = ['London', 'Manhattan', 'Madrid', 'Singapore', 'Toronto', 'Reykjavík', 'Seattle'];

/**
 * Several public cameras side by side. Stills refresh no more than every
 * 30 seconds each, and at most two tiles play live video at once, so a full
 * wall stays inside the server's per-visitor limits.
 */
export function CameraWall(p: Props) {
  const [q, setQ] = useState(p.query ?? '');
  const [active, setActive] = useState(0);
  const [live, setLive] = useState<string[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const pinned = useMemo(() => new Set(p.pins.map((x) => x.id)), [p.pins]);
  const full = p.pins.length >= MAX_PINS;

  useEffect(() => {
    if (p.query !== undefined) setQ(p.query);
  }, [p.query, p.queryAt]);

  const results = useMemo(() => (q.trim().length >= 2 ? searchCameras(p.catalog, q, 8) : []), [q, p.catalog]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const timer = setTimeout(() => logEvent('search.cameras', term.slice(0, 80)), 1500);
    return () => clearTimeout(timer);
  }, [q]);

  // Pins that went away stop playing; a focused tile that went away closes.
  useEffect(() => {
    setLive((l) => l.filter((id) => pinned.has(id)));
    setFocus((f) => (f && pinned.has(f) ? f : null));
  }, [pinned]);

  // Escape leaves the enlarged tile first, before it closes the wall.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if ((e.target as HTMLElement)?.closest('.wall-search')) {
        if (q) {
          e.stopImmediatePropagation();
          setQ('');
        }
        return;
      }
      if (focus) {
        e.stopImmediatePropagation();
        setFocus(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [focus, q]);

  const toggleLive = (id: string) =>
    setLive((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id].slice(-MAX_LIVE_TILES)));

  const credits = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of p.pins) {
      if (c.id.startsWith('wy-')) continue;
      const prefix = c.id.split('-')[0];
      if (!seen.has(prefix)) seen.set(prefix, cameraCredit(c.id, p.now));
    }
    return [...seen.values()].filter(Boolean);
  }, [p.pins, p.now]);
  const publishers = useMemo(() => {
    const names = new Set<string>();
    for (const c of p.pins) if (!c.id.startsWith('wy-')) names.add(c.id.startsWith('tfl-') ? 'Powered by TfL Open Data' : c.publisher);
    return [...names];
  }, [p.pins]);
  const windy = p.pins.some((c) => c.id.startsWith('wy-'));

  const pick = (c?: Camera) => {
    if (!c) return;
    if (!pinned.has(c.id) && full) return;
    p.onToggle(c);
  };

  return (
    <section className={`wall wall-${p.size}`} role="dialog" aria-modal="false" aria-labelledby="wall-title">
      <header className="wall-head">
        <div className="wall-title">
          <h2 id="wall-title">{t('Camera wall')}</h2>
          <span className="count">{t('{n} of {max}', { n: p.pins.length, max: MAX_PINS })}</span>
        </div>

        <div className="wall-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="wall-results"
            aria-activedescendant={results[active] ? `wall-r-${results[active].id}` : undefined}
            aria-label={t('Search cameras to pin')}
            placeholder={t('Search cameras by name, road or city')}
            value={q}
            maxLength={80}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pick(results[active]);
              }
            }}
          />
          {q.trim().length >= 2 && (
            <div className="wall-results">
              {results.length === 0 ? (
                <p className="empty">
                  {p.catalogLoading && p.catalog.length === 0 ? t('Loading the camera list…') : t('No cameras match “{q}”.', { q: q.trim() })}
                </p>
              ) : (
                <ul id="wall-results" role="listbox" aria-label={t('Cameras')}>
                  {results.map((c, i) => {
                    const on = pinned.has(c.id);
                    return (
                      <li
                        key={c.id}
                        id={`wall-r-${c.id}`}
                        role="option"
                        aria-selected={i === active}
                        aria-disabled={!on && full}
                        onPointerMove={() => setActive(i)}
                        onClick={() => pick(c)}
                      >
                        {on ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
                        <span className="wall-r-text">
                          <span className="wall-r-name" dir="auto">{c.name}</span>
                          <span className="soft">
                            {c.region}
                            {c.live ? ` · ${t('Live video')}` : ''}
                            {on ? ` · ${t('On the wall')}` : full ? ` · ${t('Wall is full')}` : ''}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="wall-tools">
          <div className="segmented small" role="radiogroup" aria-label={t('Tile size')}>
            {(['small', 'medium', 'large'] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={p.size === s} onClick={() => p.onSize(s)}>
                {t(s === 'small' ? 'Small' : s === 'medium' ? 'Medium' : 'Large')}
              </button>
            ))}
          </div>
          {p.pins.length > 0 &&
            (confirmClear ? (
              <span className="wall-confirm">
                <button
                  type="button"
                  className="btn small danger"
                  onClick={() => {
                    setConfirmClear(false);
                    p.onClear();
                  }}
                >
                  {t('Clear all {n}', { n: p.pins.length })}
                </button>
                <button type="button" className="btn small" onClick={() => setConfirmClear(false)}>
                  {t('Keep')}
                </button>
              </span>
            ) : (
              <button type="button" className="btn small" onClick={() => setConfirmClear(true)}>
                {t('Clear wall')}
              </button>
            ))}
          <button type="button" className="icon-btn" onClick={p.onClose} aria-label={t('Close the camera wall')} title={t('Close (Esc)')}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      {p.pins.length === 0 ? (
        <div className="wall-empty">
          <Pin size={22} aria-hidden="true" />
          <p>{t('Pin cameras from their card on the map, or search above. Up to {n} at once, side by side.', { n: MAX_PINS })}</p>
          <div className="chips">
            {SUGGEST.map((s) => (
              <button
                key={s}
                type="button"
                className="chip"
                onClick={() => {
                  setQ(s);
                  input.current?.focus();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ol className="wall-grid" aria-label={t('Pinned cameras')}>
          {p.pins.map((c, i) => (
            <Tile
              key={c.id}
              cam={c}
              index={i}
              live={live.includes(c.id)}
              focused={focus === c.id}
              dragging={dragging === c.id}
              onLive={() => toggleLive(c.id)}
              onFocus={() => setFocus((f) => (f === c.id ? null : c.id))}
              onShow={() => p.onShow(c)}
              onUnpin={() => p.onToggle(c)}
              onDragStart={() => setDragging(c.id)}
              onDragEnd={() => setDragging(null)}
              onDrop={() => {
                if (dragging && dragging !== c.id) p.onMove(dragging, c.id);
                setDragging(null);
              }}
            />
          ))}
        </ol>
      )}

      {(credits.length > 0 || windy) && (
        // Every publisher is named on the wall; the full wording each licence
        // asks for is one click away so it does not crowd out the pictures.
        <details className="wall-credits fine">
          <summary>
            {t('Sources: {list}', { list: [...publishers, ...(windy ? ['Webcams provided by windy.com'] : [])].join(' · ') })}
          </summary>
          {credits.map((c) => (
            <p key={c}>{c}</p>
          ))}
          {windy && (
            <p>
              Webcams provided by{' '}
              <a href="https://www.windy.com/" target="_blank" rel="noopener noreferrer">
                windy.com
              </a>
              .
            </p>
          )}
        </details>
      )}
    </section>
  );
}

interface TileProps {
  cam: PinnedCamera;
  index: number;
  live: boolean;
  focused: boolean;
  dragging: boolean;
  onLive(): void;
  onFocus(): void;
  onShow(): void;
  onUnpin(): void;
  onDragStart(): void;
  onDragEnd(): void;
  onDrop(): void;
}

function Tile({ cam, index, live, focused, dragging, onLive, onFocus, onShow, onUnpin, onDragStart, onDragEnd, onDrop }: TileProps) {
  const [bust, setBust] = useState<number | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [at, setAt] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const stills = !live && !cam.videoOnly;

  // Stills: the first one staggered so a full wall does not ask for every
  // picture in the same second, then one every 30 seconds or the camera's
  // own interval if that is slower. Nothing is fetched while the tab is hidden.
  useEffect(() => {
    if (!stills) return;
    const every = Math.max(WALL_REFRESH_S, Math.min(cam.every ?? 0, 600)) * 1000;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (document.visibilityState === 'visible') setBust(Date.now());
      timer = setTimeout(tick, every);
    };
    timer = setTimeout(tick, index * 350);
    const onVisible = () => {
      if (document.visibilityState === 'visible') setBust(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [stills, cam.id, cam.every, index]);

  const label = t('Latest still from the {name} camera', { name: cam.name });
  const img =
    bust === null ? (
      <span className="wall-wait" />
    ) : (
      <img
        src={cameraImageUrl(cam.id, bust)}
        alt={label}
        data-state={state}
        onLoad={() => {
          setState('ok');
          setAt(Date.now());
        }}
        onError={() => setState('error')}
      />
    );

  return (
    <li
      className={`wall-tile ${focused ? 'is-focus' : ''} ${dragging ? 'is-dragging' : ''} ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onDrop();
      }}
    >
      <div className="wall-media">
        {live ? (
          <CameraLive cam={cam} onFail={onLive} compact />
        ) : cam.videoOnly ? (
          <button type="button" className="wall-play" onClick={onLive}>
            <Play size={22} aria-hidden="true" />
            <span>{t('Live video only. Play')}</span>
          </button>
        ) : cam.link ? (
          // Windy's terms: every webcam picture links to the webcam's own page.
          <a href={cam.link} target="_blank" rel="noopener noreferrer" title={t('Open this webcam on its own page')}>
            {img}
          </a>
        ) : (
          img
        )}
        {stills && state === 'error' && <p className="wall-down">{t('Not sending pictures right now.')}</p>}
        {live && (
          <span className="wall-badge">
            <span className="live-dot" aria-hidden="true" /> {t('Live')}
          </span>
        )}
      </div>
      <div className="wall-bar">
        <span
          className="wall-grip"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', cam.id);
            onDragStart();
          }}
          onDragEnd={onDragEnd}
          title={t('Drag to reorder')}
          aria-hidden="true"
        >
          <GripVertical size={14} />
        </span>
        <span className="wall-name">
          <span className="wall-cam" dir="auto" title={cam.name}>
            {cam.name}
          </span>
          <span className="wall-meta">
            {cam.region}
            {stills && at && state === 'ok' ? ` · ${clock(at)}` : ''}
          </span>
        </span>
        <span className="wall-actions">
          {cam.live && (
            <button
              type="button"
              className={`icon-btn tiny ${live ? 'is-on' : ''}`}
              aria-pressed={live}
              onClick={onLive}
              aria-label={live ? t('Stop live video for {name}', { name: cam.name }) : t('Play live video for {name}', { name: cam.name })}
              title={live ? t('Back to stills') : t('Live video (two at a time)')}
            >
              {live ? <Square size={12} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            className="icon-btn tiny"
            aria-pressed={focused}
            onClick={onFocus}
            aria-label={focused ? t('Make {name} smaller', { name: cam.name }) : t('Enlarge {name}', { name: cam.name })}
            title={focused ? t('Smaller') : t('Enlarge')}
          >
            {focused ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
          </button>
          <button type="button" className="icon-btn tiny" onClick={onShow} aria-label={t('Show {name} on the map', { name: cam.name })} title={t('Show on the map')}>
            <MapPin size={13} aria-hidden="true" />
          </button>
          <button type="button" className="icon-btn tiny" onClick={onUnpin} aria-label={t('Take {name} off the camera wall', { name: cam.name })} title={t('Take off the camera wall')}>
            <X size={13} aria-hidden="true" />
          </button>
        </span>
      </div>
    </li>
  );
}
