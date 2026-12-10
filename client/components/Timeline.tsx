import { useEffect, useMemo, useRef } from 'react';
import { Pause, Play } from 'lucide-react';
import type { GeoEvent } from '../../shared/types';
import { clock, stamp, weekday } from '../lib/format';
import { t } from '../lib/i18n';

export type Range = '24h' | '7d';
export const RANGE_MS: Record<Range, number> = { '24h': 24 * 3600_000, '7d': 7 * 24 * 3600_000 };
const BINS: Record<Range, number> = { '24h': 48, '7d': 56 };

interface Props {
  events: GeoEvent[];
  range: Range;
  /** null means live: the playhead follows the present */
  playhead: number | null;
  playing: boolean;
  now: number;
  onRange(r: Range): void;
  onPlayhead(t: number | null): void;
  onPlaying(p: boolean): void;
}

export function Timeline(p: Props) {
  const span = RANGE_MS[p.range];
  const start = p.now - span;
  const head = p.playhead ?? p.now;
  const binCount = BINS[p.range];
  const binMs = span / binCount;

  // Count what started in each slice of the window; the darker top of each
  // bar is the share rated serious or worse.
  const bins = useMemo(() => {
    const all = new Array(binCount).fill(0);
    const serious = new Array(binCount).fill(0);
    for (const e of p.events) {
      if (e.time < start || e.time > p.now) continue;
      const i = Math.min(binCount - 1, Math.floor((e.time - start) / binMs));
      all[i] += 1;
      if (e.severity >= 2) serious[i] += 1;
    }
    const max = Math.max(1, ...all);
    return all.map((n, i) => ({ n, h: n / max, share: n ? serious[i] / n : 0 }));
  }, [p.events, start, p.now, binCount, binMs]);

  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const timeAt = (clientX: number) => {
    const el = track.current;
    if (!el) return p.now;
    const r = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return start + f * span;
  };

  const set = (t: number) => {
    // Snapping to the end returns to live.
    p.onPlayhead(p.now - t < binMs / 2 ? null : t);
  };

  useEffect(() => {
    const move = (e: PointerEvent) => dragging.current && set(timeAt(e.clientX));
    const up = () => (dragging.current = false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  });

  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? binMs * 6 : binMs;
    if (e.key === 'ArrowLeft') set(Math.max(start, head - step));
    else if (e.key === 'ArrowRight') set(Math.min(p.now, head + step));
    else if (e.key === 'Home') set(start);
    else if (e.key === 'End') p.onPlayhead(null);
    else return;
    e.preventDefault();
  };

  const pos = ((head - start) / span) * 100;
  const live = p.playhead === null;
  const label = live ? t('Live') : stamp(head, p.now);

  // Axis ticks: every 6 hours for a day, every day for a week.
  const ticks = useMemo(() => {
    const step = p.range === '24h' ? 6 * 3600_000 : 24 * 3600_000;
    const first = Math.ceil(start / step) * step;
    const out: { t: number; x: number; text: string }[] = [];
    for (let at = first; at <= p.now; at += step) {
      out.push({
        t: at,
        x: ((at - start) / span) * 100,
        text: p.range === '24h' ? clock(at).replace(' UTC', '') : weekday(at),
      });
    }
    return out;
  }, [p.range, start, span, p.now]);

  return (
    <section className="timeline" aria-label={t('Timeline')}>
      <div className="tl-controls">
        <button
          type="button"
          className="icon-btn"
          onClick={() => {
            if (!p.playing && live) p.onPlayhead(start);
            p.onPlaying(!p.playing);
          }}
          aria-label={p.playing ? t('Pause replay') : p.range === '24h' ? t('Replay the past day') : t('Replay the past week')}
        >
          {p.playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        </button>
        <div className="segmented small" role="radiogroup" aria-label={t('Time window')}>
          {(['24h', '7d'] as Range[]).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={p.range === r} onClick={() => p.onRange(r)}>
              {r === '24h' ? t('Day') : t('Week')}
            </button>
          ))}
        </div>
      </div>

      <div className="tl-body">
        <div
          ref={track}
          className="tl-track"
          role="slider"
          tabIndex={0}
          aria-label={t('Show the map as it was at')}
          aria-valuemin={start}
          aria-valuemax={p.now}
          aria-valuenow={head}
          aria-valuetext={label}
          onKeyDown={onKey}
          onPointerDown={(e) => {
            dragging.current = true;
            p.onPlaying(false);
            set(timeAt(e.clientX));
          }}
        >
          <div className="tl-bars" aria-hidden="true">
            {bins.map((b, i) => (
              <span
                key={i}
                className="tl-bar"
                data-past={(i + 1) * binMs + start <= head ? '' : undefined}
                style={{ '--h': b.h, '--share': b.share } as React.CSSProperties}
                title={b.n ? t('{n} reported', { n: b.n }) : undefined}
              />
            ))}
          </div>
          <div className="tl-head" style={{ left: `${pos}%` }} aria-hidden="true" />
        </div>
        <div className="tl-axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick.t} style={{ left: `${tick.x}%` }}>
              {tick.text}
            </span>
          ))}
        </div>
      </div>

      <div className="tl-now">
        <span className={live ? 'tl-live' : 'tl-past'}>{label}</span>
        {!live && (
          <button type="button" className="link" onClick={() => { p.onPlaying(false); p.onPlayhead(null); }}>
            {t('Back to live')}
          </button>
        )}
      </div>
    </section>
  );
}
