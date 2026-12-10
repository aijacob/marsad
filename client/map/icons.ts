import type { Map as MlMap } from 'maplibre-gl';
import type { Palette } from './palette';

// Map icons are drawn on a canvas at device resolution rather than loaded as
// images, so they stay sharp, take their colours from the current palette
// and need nothing from the network. They are drawn on demand, the first
// time a layer asks for one.

type Painter = (c: CanvasRenderingContext2D, s: number, p: Palette) => void;

const ICONS: Record<string, { size: number; paint: Painter }> = {
  'lk-plane': {
    size: 22,
    paint: (c, s, p) => {
      const m = s / 2;
      c.beginPath();
      c.moveTo(m, 2.5);
      c.lineTo(m + 6.5, s - 4);
      c.lineTo(m, s - 7);
      c.lineTo(m - 6.5, s - 4);
      c.closePath();
      c.lineJoin = 'round';
      c.lineWidth = 2.5;
      c.strokeStyle = p.halo;
      c.stroke();
      c.fillStyle = p.aircraft;
      c.fill();
    },
  },
  'lk-plane-ground': {
    size: 22,
    paint: (c, s, p) => {
      const m = s / 2;
      c.beginPath();
      c.moveTo(m, 4);
      c.lineTo(m + 5, s - 5);
      c.lineTo(m, s - 7.5);
      c.lineTo(m - 5, s - 5);
      c.closePath();
      c.lineJoin = 'round';
      c.lineWidth = 2;
      c.strokeStyle = p.halo;
      c.stroke();
      c.fillStyle = p.inkSoft;
      c.fill();
    },
  },
  'lk-camera': {
    size: 16,
    paint: (c, s, p) => {
      c.beginPath();
      c.roundRect(2, 2, s - 4, s - 4, 3.5);
      c.fillStyle = p.camera;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = p.halo;
      c.stroke();
      c.beginPath();
      c.arc(s / 2, s / 2, 2.5, 0, Math.PI * 2);
      c.fillStyle = p.halo;
      c.fill();
    },
  },
  // A camera that also streams live video: a red light where the lens is.
  'lk-camera-live': {
    size: 18,
    paint: (c, s, p) => {
      c.beginPath();
      c.roundRect(2, 2, s - 4, s - 4, 4);
      c.fillStyle = p.camera;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = p.halo;
      c.stroke();
      c.beginPath();
      c.arc(s / 2, s / 2, 3.4, 0, Math.PI * 2);
      c.fillStyle = '#ff3d4f';
      c.fill();
      c.lineWidth = 1.2;
      c.strokeStyle = p.halo;
      c.stroke();
    },
  },
  // Your own cameras: same shape, a ring around it, a different colour.
  'lk-mycam': {
    size: 24,
    paint: (c, s, p) => {
      c.beginPath();
      c.arc(s / 2, s / 2, s / 2 - 1.5, 0, Math.PI * 2);
      c.lineWidth = 1.5;
      c.strokeStyle = p.mine;
      c.stroke();
      c.beginPath();
      c.roundRect(6, 6, s - 12, s - 12, 3);
      c.fillStyle = p.mine;
      c.fill();
      c.beginPath();
      c.arc(s / 2, s / 2, 2.5, 0, Math.PI * 2);
      c.fillStyle = p.halo;
      c.fill();
    },
  },
  // Satellites: a small body with two panels, drawn in a halo.
  'lk-sat': {
    size: 20,
    paint: (c, s, p) => {
      const m = s / 2;
      c.save();
      c.translate(m, m);
      c.rotate(-Math.PI / 4);
      c.fillStyle = p.halo;
      c.fillRect(-9, -3.5, 18, 7);
      c.fillStyle = p.satellite;
      c.fillRect(-8, -2, 5, 4);
      c.fillRect(3, -2, 5, 4);
      c.beginPath();
      c.arc(0, 0, 2.6, 0, Math.PI * 2);
      c.fill();
      c.restore();
    },
  },
  // Ships under way: a slim hull pointing along the course.
  'lk-ship': {
    size: 18,
    paint: (c, s, p) => {
      const m = s / 2;
      c.beginPath();
      c.moveTo(m, 2);
      c.quadraticCurveTo(m + 4.5, 6, m + 3.5, s - 3);
      c.lineTo(m - 3.5, s - 3);
      c.quadraticCurveTo(m - 4.5, 6, m, 2);
      c.closePath();
      c.lineJoin = 'round';
      c.lineWidth = 2;
      c.strokeStyle = p.halo;
      c.stroke();
      c.fillStyle = p.ship;
      c.fill();
    },
  },
  // Ships at anchor or moored: a small ring, so still traffic reads quieter.
  'lk-ship-still': {
    size: 12,
    paint: (c, s, p) => {
      c.beginPath();
      c.arc(s / 2, s / 2, 3.4, 0, Math.PI * 2);
      c.fillStyle = p.halo;
      c.fill();
      c.lineWidth = 1.6;
      c.strokeStyle = p.ship;
      c.stroke();
    },
  },
  // A news report: a small folded page.
  'lk-news': {
    size: 16,
    paint: (c, s, p) => {
      c.beginPath();
      c.moveTo(3, 2.5);
      c.lineTo(s - 6, 2.5);
      c.lineTo(s - 3, 5.5);
      c.lineTo(s - 3, s - 2.5);
      c.lineTo(3, s - 2.5);
      c.closePath();
      c.fillStyle = p.news;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = p.halo;
      c.stroke();
      c.fillStyle = p.halo;
      c.fillRect(5.5, 7, s - 11, 1.3);
      c.fillRect(5.5, 10, s - 13, 1.3);
    },
  },
  // Pattern tile for dotted land on the Ember globe.
  'lk-dot': {
    size: 6,
    paint: (c, _s, p) => {
      c.beginPath();
      c.arc(3, 3, 1, 0, Math.PI * 2);
      c.fillStyle = p.coast;
      c.fill();
    },
  },
};

export function isOurIcon(name: string): boolean {
  return name in ICONS;
}

export function drawIcon(map: MlMap, name: string, p: Palette): void {
  const icon = ICONS[name];
  if (!icon) return;
  const ratio = Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)));
  const px = icon.size * ratio;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  icon.paint(ctx, icon.size, p);
  const data = ctx.getImageData(0, 0, px, px);
  if (map.hasImage(name)) map.updateImage(name, data);
  else map.addImage(name, data, { pixelRatio: ratio });
}

export function redrawAll(map: MlMap, p: Palette): void {
  for (const name of Object.keys(ICONS)) if (map.hasImage(name)) drawIcon(map, name, p);
}
