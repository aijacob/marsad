import { useEffect, useMemo, useState } from 'react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { t } from '../lib/i18n';

export interface ZoomItem {
  /** fractions of the picture: x, y, width, height */
  box: [number, number, number, number];
  label: string;
  /** a sharp close-up and the part of the picture it covers */
  crop?: string;
  cropBox?: [number, number, number, number];
  tone?: 'person' | 'plate';
}

interface Props {
  frame: string;
  alt: string;
  items: ZoomItem[];
  /** which item to start zoomed in on, or null for the whole picture */
  focus: number | null;
  onFocus?(i: number | null): void;
}

const MAX = 10;

/** How far in to go so the item fills most of the view. */
export function fitZoom(box: [number, number, number, number]): number {
  return Math.max(1, Math.min(MAX, 0.7 / Math.max(box[2], box[3], 0.01)));
}

/** Where to put the stage so the point (cx, cy) is centred at zoom z, kept inside the picture. */
export function pan(cx: number, cy: number, z: number): [number, number] {
  const clamp = (v: number) => Math.min(0, Math.max(1 - z, v));
  return [clamp(0.5 - cx * z), clamp(0.5 - cy * z)];
}

/**
 * A picture you can zoom into and back out of. Close-ups taken from the full
 * camera picture sit exactly over their part of the overview, so zooming in
 * stays sharp, and zooming out shows where the object was.
 */
export function ZoomView({ frame, alt, items, focus, onFocus }: Props) {
  const target = focus !== null ? items[focus] : undefined;
  const [z, setZ] = useState(() => (target ? fitZoom(target.box) : 1));
  const [centre, setCentre] = useState<[number, number]>(() => (target ? [target.box[0] + target.box[2] / 2, target.box[1] + target.box[3] / 2] : [0.5, 0.5]));

  useEffect(() => {
    if (!target) {
      setZ(1);
      setCentre([0.5, 0.5]);
      return;
    }
    setZ(fitZoom(target.box));
    setCentre([target.box[0] + target.box[2] / 2, target.box[1] + target.box[3] / 2]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const [tx, ty] = useMemo(() => pan(centre[0], centre[1], z), [centre, z]);
  const step = (dir: 1 | -1) => setZ((v) => Math.max(1, Math.min(MAX, dir > 0 ? v * 1.6 : v / 1.6)));

  return (
    <div className="zoom">
      <div className="zoom-view">
        <div className="zoom-stage" style={{ transform: `translate(${tx * 100}%, ${ty * 100}%) scale(${z})` }}>
          <img src={frame} alt={alt} draggable={false} />
          {items.map((it, i) =>
            it.crop && it.cropBox ? (
              <img
                key={`c${i}`}
                className="zoom-crop"
                src={it.crop}
                alt=""
                draggable={false}
                style={{ left: `${it.cropBox[0] * 100}%`, top: `${it.cropBox[1] * 100}%`, width: `${it.cropBox[2] * 100}%`, height: `${it.cropBox[3] * 100}%` }}
              />
            ) : null,
          )}
          {items.map((it, i) => (
            <button
              key={`b${i}`}
              type="button"
              className="zoom-box"
              data-tone={it.tone}
              data-focus={focus === i ? '' : undefined}
              aria-label={t('Zoom in on {thing}', { thing: it.label })}
              onClick={() => onFocus?.(i)}
              style={{ left: `${it.box[0] * 100}%`, top: `${it.box[1] * 100}%`, width: `${it.box[2] * 100}%`, height: `${it.box[3] * 100}%`, borderWidth: `${2 / z}px` }}
            >
              {z < 3 && (
                <span className="zoom-tag" dir="auto" style={{ transform: `scale(${1 / z})` }}>
                  {it.label}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      <div className="zoom-controls">
        <button type="button" className="icon-btn" onClick={() => step(-1)} disabled={z <= 1} aria-label={t('Zoom out')}>
          <Minus size={16} aria-hidden="true" />
        </button>
        <input
          type="range"
          min={1}
          max={MAX}
          step={0.1}
          value={z}
          onChange={(e) => setZ(Number(e.target.value))}
          aria-label={t('Zoom')}
        />
        <button type="button" className="icon-btn" onClick={() => step(1)} disabled={z >= MAX} aria-label={t('Zoom in')}>
          <Plus size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            onFocus?.(null);
            setZ(1);
            setCentre([0.5, 0.5]);
          }}
          disabled={z <= 1}
        >
          <Maximize2 size={14} aria-hidden="true" /> {t('Whole picture')}
        </button>
      </div>
    </div>
  );
}

/** A row of close-ups; choosing one zooms the picture onto it. */
export function CropStrip({ items, focus, onFocus }: { items: ZoomItem[]; focus: number | null; onFocus(i: number): void }) {
  const shown = items.map((it, i) => ({ it, i })).filter(({ it }) => it.crop);
  if (!shown.length) return null;
  return (
    <div className="crop-strip" role="list" aria-label={t('Close-ups')}>
      {shown.map(({ it, i }) => (
        <button key={i} type="button" role="listitem" className="crop-chip" data-tone={it.tone} aria-pressed={focus === i} onClick={() => onFocus(i)}>
          <img src={it.crop} alt="" />
          <span dir="auto">{it.label}</span>
        </button>
      ))}
    </div>
  );
}
