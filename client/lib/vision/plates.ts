// Number plates, for your own cameras only. Two small open models (MIT
// licensed) run in the vision worker with ONNX Runtime: one finds plates in
// the picture (YOLOv9-t from open-image-models), the other reads the letters
// and digits on each (fast-plate-ocr, trained on plates from 65 countries).
// It reads Latin letters and digits; Arabic script on a plate is not read.
//
// A plate is only kept when it sits on a vehicle the main detector found, so
// shop signs and the clock stamped on many camera pictures are not mistaken
// for plates.

export const PLATE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_';
export const PLATE_REGIONS = [
  'Albania', 'Andorra', 'Argentina', 'Armenia', 'Australia', 'Austria', 'Azerbaijan', 'Bahrain', 'Belarus', 'Belgium',
  'Bosnia and Herzegovina', 'Brazil', 'Bulgaria', 'Cambodia', 'Canada', 'Croatia', 'Cyprus', 'Czech Republic', 'Denmark',
  'Estonia', 'Finland', 'France', 'Georgia', 'Germany', 'Gibraltar', 'Greece', 'Guernsey', 'Hungary', 'Iceland', 'Indonesia',
  'Ireland', 'Israel', 'Italy', 'Latvia', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Malaysia', 'Malta', 'Mexico', 'Moldova',
  'Monaco', 'Montenegro', 'Netherlands', 'New Zealand', 'North Macedonia', 'Norway', 'Poland', 'Portugal', 'Qatar', 'Romania',
  'San Marino', 'Serbia', 'Singapore', 'Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Switzerland', 'Thailand', 'Turkey',
  'United States', 'Ukraine', 'United Kingdom', 'Vietnam', 'Unknown',
];

export const VEHICLES = new Set(['car', 'truck', 'bus', 'motorcycle']);

export interface PlateBox {
  /** pixels in the original picture */
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

/** Undo the letterbox used to feed the finder: model output rows are [batch, x1, y1, x2, y2, class, score]. */
export function platesFromOutput(rows: Float32Array, n: number, scale: number, padX: number, padY: number, W: number, H: number, min = 0.4): PlateBox[] {
  const out: PlateBox[] = [];
  for (let i = 0; i < n; i += 1) {
    const r = rows.subarray(i * 7, i * 7 + 7);
    const score = r[6];
    if (!(score >= min)) continue;
    const x1 = Math.max(0, (r[1] - padX) / scale);
    const y1 = Math.max(0, (r[2] - padY) / scale);
    const x2 = Math.min(W, (r[3] - padX) / scale);
    const y2 = Math.min(H, (r[4] - padY) / scale);
    if (x2 - x1 < 6 || y2 - y1 < 3) continue;
    out.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 12);
}

/** Read the reader's output: one row of 37 scores per character slot. */
export function decodePlate(scores: Float32Array, slots = 10): { text: string; confidence: number } {
  const n = PLATE_ALPHABET.length;
  let text = '';
  let sum = 0;
  let count = 0;
  for (let s = 0; s < slots; s += 1) {
    let best = 0;
    for (let c = 1; c < n; c += 1) if (scores[s * n + c] > scores[s * n + best]) best = c;
    const ch = PLATE_ALPHABET[best];
    if (ch === '_') continue;
    text += ch;
    sum += scores[s * n + best];
    count += 1;
  }
  return { text, confidence: count ? sum / count : 0 };
}

/** Which vehicle, if any, a plate belongs to: the one whose box holds most of it. */
export function ownerOf(plate: { x: number; y: number; w: number; h: number }, vehicles: { x: number; y: number; w: number; h: number }[]): number {
  let best = -1;
  let bestShare = 0.6;
  vehicles.forEach((v, i) => {
    const ix = Math.max(0, Math.min(plate.x + plate.w, v.x + v.w) - Math.max(plate.x, v.x));
    const iy = Math.max(0, Math.min(plate.y + plate.h, v.y + v.h) - Math.max(plate.y, v.y));
    const share = (ix * iy) / (plate.w * plate.h);
    if (share >= bestShare) {
      bestShare = share;
      best = i;
    }
  });
  return best;
}

// Characters a camera often confuses on a plate.
const LOOKALIKE: Record<string, string> = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' };

/** A plate as compared in search: letters and digits only, look-alikes folded together. */
export function plateKey(s: string): string {
  return s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .split('')
    .map((c) => LOOKALIKE[c] ?? c)
    .join('');
}

/** Does a search look like a plate (some digits, nothing but letters, digits and spaces)? */
export function looksLikePlate(q: string): boolean {
  const s = q.trim();
  return /^[A-Za-z0-9 -]{3,12}$/.test(s) && /[0-9]/.test(s);
}
