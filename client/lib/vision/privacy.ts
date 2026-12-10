import { useSyncExternalStore } from 'react';
import { engine } from './engine';

// Blurring people and number plates on public cameras.
//
// Public cameras show streets, and streets have people in them. Marsad never
// reads plates or recognises anyone on a public camera, and with this on (the
// default) it also blurs them in what it shows: a person is blurred head to
// toe, a plate with a margin. Until a picture has been checked it is shown
// blurred all over; if it cannot be checked, it stays that way. The check
// runs in this browser, and nothing about it is kept or sent anywhere.

export type Box = [number, number, number, number];

let on = true;
const listeners = new Set<() => void>();

export function setBlurPublic(v: boolean): void {
  if (v === on) return;
  on = v;
  for (const fn of listeners) fn();
}

export function useBlurPublic(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => on,
  );
}

/** Boxes around people and plates in a picture, or null when it cannot be checked. */
export async function privacyBoxes(src: ImageBitmapSource): Promise<Box[] | null> {
  try {
    if (!(await engine.start())) return null;
    const r = await engine.privacy(await createImageBitmap(src));
    // Without the plate model, plates cannot be found: do not pretend they were.
    return r.plates ? r.boxes : null;
  } catch {
    return null;
  }
}

/** How coarse the mosaic is: a cell this many pixels wide, so detail is gone at any size. */
export function cellSize(width: number, boxWidth = width): number {
  return Math.max(6, Math.round(width / 48), Math.round(boxWidth / 5));
}

let scratch: HTMLCanvasElement | null = null;

/** Replace a region with a coarse mosaic of itself. Works in every browser. */
function mosaic(ctx: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, x: number, y: number, w: number, h: number, cell: number): void {
  const tw = Math.max(1, Math.round(w / cell));
  const th = Math.max(1, Math.round(h / cell));
  scratch ??= document.createElement('canvas');
  scratch.width = tw;
  scratch.height = th;
  const s = scratch.getContext('2d')!;
  s.imageSmoothingEnabled = true;
  // map the region of the destination back to the source picture
  const kx = (src as HTMLVideoElement).videoWidth || (src as HTMLImageElement).naturalWidth || sw;
  const ky = (src as HTMLVideoElement).videoHeight || (src as HTMLImageElement).naturalHeight || sh;
  s.drawImage(src, (x / sw) * kx, (y / sh) * ky, (w / sw) * kx, (h / sh) * ky, 0, 0, tw, th);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch, 0, 0, tw, th, x, y, w, h);
  ctx.restore();
}

/**
 * Draw a picture with the boxes hidden under a mosaic. With no boxes (not
 * checked yet, or could not be checked), the whole picture is.
 */
export function drawPrivate(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number, boxes: Box[] | null): void {
  if (!boxes) {
    mosaic(ctx, src, w, h, 0, 0, w, h, Math.max(12, Math.round(w / 24)));
    return;
  }
  ctx.drawImage(src, 0, 0, w, h);
  for (const [bx, by, bw, bh] of boxes) {
    const x = Math.max(0, Math.floor(bx * w));
    const y = Math.max(0, Math.floor(by * h));
    const pw = Math.min(w - x, Math.ceil(bw * w));
    const ph = Math.min(h - y, Math.ceil(bh * h));
    if (pw < 1 || ph < 1) continue;
    mosaic(ctx, src, w, h, x, y, pw, ph, cellSize(w, Math.max(pw, ph)));
  }
}

/** A JPEG data URL with people and plates blurred, for close-ups and overviews. */
export async function privateDataUrl(url: string, boxes: Box[] | null): Promise<string> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  drawPrivate(c.getContext('2d')!, img, c.width, c.height, boxes);
  return c.toDataURL('image/jpeg', 0.75);
}
