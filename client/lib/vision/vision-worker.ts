/// <reference lib="webworker" />
// Runs the image models off the main thread, so the map stays smooth.
//
// Google's MediaPipe runs two small models here, entirely in this browser:
// an object detector (EfficientDet-Lite2, 80 everyday categories) and an
// image embedder (MobileNet-V3) whose output lets Marsad learn your own names
// for things and search by example. Pictures never leave the device.
//
// The model files are served by the Marsad server itself and checked against
// pinned SHA-256 hashes before use. MediaPipe's loader would normally inject
// a script; instead the loader module is bundled here and handed to it, so
// the page's Trusted Types and script policy stay as strict as before (the
// only addition is permission to compile WebAssembly).

import ModuleFactory from '@mediapipe/tasks-vision/vision_wasm_module_internal.js';
import wasmUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { ImageEmbedder, ObjectDetector } from '@mediapipe/tasks-vision';
import { quantize } from './embed';
import { MODELS } from './models';
import { decodePlate, ownerOf, platesFromOutput, PLATE_REGIONS, VEHICLES } from './plates';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { InferenceSession, Tensor } from 'onnxruntime-web';

declare const self: DedicatedWorkerGlobalScope & { ModuleFactory?: unknown };

let detector: ObjectDetector | null = null;
let embedder: ImageEmbedder | null = null;
let loading: Promise<void> | null = null;
const lastSignature = new Map<string, { sig: Float32Array; at: number }>();

async function fetchModel(m: (typeof MODELS)[keyof typeof MODELS]): Promise<Uint8Array> {
  const res = await fetch(m.path, { credentials: 'omit', cache: 'force-cache' });
  if (!res.ok) throw new Error(`The ${m.name} model is not on this server (${res.status}). Its owner needs to run "npm run models".`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== m.sha256) throw new Error(`The ${m.name} model file does not match its pinned fingerprint, so it was not used.`);
  return bytes;
}

async function load(): Promise<void> {
  const [det, emb] = await Promise.all([fetchModel(MODELS.detector), fetchModel(MODELS.embedder)]);
  const files = { wasmLoaderPath: '', wasmBinaryPath: wasmUrl };
  // MediaPipe clears the factory after each use, so set it before each task.
  self.ModuleFactory = ModuleFactory;
  detector = await ObjectDetector.createFromOptions(files, {
    baseOptions: { modelAssetBuffer: det, delegate: 'CPU' },
    runningMode: 'IMAGE',
    scoreThreshold: 0.3,
    maxResults: 20,
  });
  self.ModuleFactory = ModuleFactory;
  embedder = await ImageEmbedder.createFromOptions(files, {
    baseOptions: { modelAssetBuffer: emb, delegate: 'CPU' },
    runningMode: 'IMAGE',
    l2Normalize: true,
  });
}

// --- number plates (own cameras only, loaded the first time they are asked for) ---

let plateModels: Promise<{ ort: typeof import('onnxruntime-web'); finder: InferenceSession; reader: InferenceSession }> | null = null;

function loadPlates() {
  plateModels ??= (async () => {
    const ort = await import('onnxruntime-web/wasm');
    ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const [f, r] = await Promise.all([fetchModel(MODELS.plateFinder), fetchModel(MODELS.plateReader)]);
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' } as const;
    return { ort: ort as unknown as typeof import('onnxruntime-web'), finder: await ort.InferenceSession.create(f, opts), reader: await ort.InferenceSession.create(r, opts) };
  })().catch((err) => {
    plateModels = null;
    throw err;
  });
  return plateModels;
}

interface FoundPlate {
  text: string;
  confidence: number;
  region?: string;
  box: [number, number, number, number];
  crop: string;
  cropBox: [number, number, number, number];
}

/** Where the plates are, in pixels, without reading them. */
async function findPlates(bitmap: ImageBitmap, min = 0.4) {
  const { ort, finder } = await loadPlates();
  const W = bitmap.width;
  const H = bitmap.height;
  const S = 384;
  const scale = S / Math.max(W, H);
  const nw = Math.round(W * scale);
  const nh = Math.round(H * scale);
  const padX = Math.floor((S - nw) / 2);
  const padY = Math.floor((S - nh) / 2);
  const c = new OffscreenCanvas(S, S);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = 'rgb(114,114,114)';
  ctx.fillRect(0, 0, S, S);
  ctx.drawImage(bitmap, padX, padY, nw, nh);
  const px = ctx.getImageData(0, 0, S, S).data;
  const chw = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i += 1) {
    chw[i] = px[i * 4] / 255;
    chw[S * S + i] = px[i * 4 + 1] / 255;
    chw[2 * S * S + i] = px[i * 4 + 2] / 255;
  }
  const res = await finder.run({ [finder.inputNames[0]]: new ort.Tensor('float32', chw, [1, 3, S, S]) });
  const t = res[finder.outputNames[0]] as Tensor;
  return platesFromOutput(t.data as Float32Array, t.dims[0] as number, scale, padX, padY, W, H, min);
}

async function readPlates(bitmap: ImageBitmap, vehicles: { x: number; y: number; w: number; h: number }[]): Promise<{ owned: (FoundPlate | null)[]; loose: FoundPlate[] }> {
  const out: (FoundPlate | null)[] = vehicles.map(() => null);
  const loose: FoundPlate[] = [];
  const { ort, reader } = await loadPlates();
  const W = bitmap.width;
  const H = bitmap.height;
  const boxes = await findPlates(bitmap);

  for (const b of boxes) {
    const owner = ownerOf(b, vehicles);
    if (owner >= 0 && out[owner]) continue;
    // Close to a driveway camera, the car may fill the picture and not be
    // recognised as one. A plate on its own is kept only when it is read very
    // clearly and is away from the top and bottom edges, where cameras stamp
    // the time and their name.
    const standalone = owner < 0;
    if (standalone && (b.score < 0.45 || b.y < H * 0.08 || b.y + b.h > H * 0.9)) continue;
    // Read at the reader's own size: 128 by 64, colour, bytes.
    const rc = new OffscreenCanvas(128, 64);
    const rctx = rc.getContext('2d', { willReadFrequently: true })!;
    rctx.drawImage(bitmap, b.x, b.y, b.w, b.h, 0, 0, 128, 64);
    const rp = rctx.getImageData(0, 0, 128, 64).data;
    const hwc = new Uint8Array(64 * 128 * 3);
    for (let i = 0; i < 64 * 128; i += 1) {
      hwc[i * 3] = rp[i * 4];
      hwc[i * 3 + 1] = rp[i * 4 + 1];
      hwc[i * 3 + 2] = rp[i * 4 + 2];
    }
    const r = await reader.run({ [reader.inputNames[0]]: new ort.Tensor('uint8', hwc, [1, 64, 128, 3]) });
    const plate = decodePlate(r[reader.outputNames[0]].data as Float32Array);
    if (plate.text.length < 2 || plate.confidence < 0.55) continue;
    if (standalone && (plate.text.length < 4 || plate.confidence < 0.85 || !/[0-9]/.test(plate.text))) continue;
    let region: string | undefined;
    const regionOut = reader.outputNames[1] ? (r[reader.outputNames[1]]?.data as Float32Array | undefined) : undefined;
    if (regionOut) {
      let best = 0;
      for (let i = 1; i < regionOut.length; i += 1) if (regionOut[i] > regionOut[best]) best = i;
      if (regionOut[best] >= 0.6 && PLATE_REGIONS[best] !== 'Unknown') region = PLATE_REGIONS[best];
    }
    // A sharp copy of the plate itself, at up to 320 pixels across.
    const pad = 0.15;
    const cx = Math.max(0, b.x - b.w * pad);
    const cy = Math.max(0, b.y - b.h * pad);
    const cw = Math.min(W - cx, b.w * (1 + 2 * pad));
    const ch = Math.min(H - cy, b.h * (1 + 2 * pad));
    const crop = await createImageBitmap(bitmap, cx, cy, cw, ch);
    const found: FoundPlate = { text: plate.text, confidence: Math.round(plate.confidence * 100) / 100, region, box: [b.x / W, b.y / H, b.w / W, b.h / H], crop: await jpeg(crop, 320, 0.8), cropBox: [cx / W, cy / H, crop.width / W, crop.height / H] };
    crop.close();
    if (standalone) loose.push(found);
    else out[owner] = found;
  }
  return { owned: out, loose };
}

/** A tiny grey picture, to tell cheaply whether anything moved since last time. */
function signature(bitmap: ImageBitmap): Float32Array {
  const c = new OffscreenCanvas(32, 18);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, 32, 18);
  const px = ctx.getImageData(0, 0, 32, 18).data;
  const out = new Float32Array(32 * 18);
  for (let i = 0; i < out.length; i += 1) out[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  return out;
}

function change(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

async function jpeg(bitmap: ImageBitmap | OffscreenCanvas, width: number, quality = 0.7): Promise<string> {
  const scale = Math.min(1, width / bitmap.width);
  const c = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
  return new FileReaderSync().readAsDataURL(blob);
}

function embedOf(source: ImageBitmap | OffscreenCanvas): Int8Array {
  const r = embedder!.embed(source as ImageBitmap);
  return quantize(r.embeddings[0]?.floatEmbedding ?? []);
}

interface AnalyzeRequest {
  type: 'analyze';
  id: number;
  cam: string;
  bitmap: ImageBitmap;
  minScore: number;
  /** skip the models when nothing changed and the last full look is this recent, ms */
  quietFor: number;
  force?: boolean;
  /** read number plates on vehicles (own cameras only) */
  plates?: boolean;
  /** keep a close-up of each object */
  crops?: boolean;
}

async function analyze(req: AnalyzeRequest) {
  const { bitmap } = req;
  const sig = signature(bitmap);
  const prev = lastSignature.get(req.cam);
  const now = Date.now();
  if (!req.force && prev && change(prev.sig, sig) < 2.2 && now - prev.at < req.quietFor) {
    bitmap.close();
    return { skipped: true };
  }
  lastSignature.set(req.cam, { sig, at: now });
  const started = performance.now();
  const W = bitmap.width;
  const H = bitmap.height;
  const found = detector!.detect(bitmap).detections;
  const objects: {
    label: string;
    score: number;
    box: [number, number, number, number];
    emb: Int8Array;
    px: { x: number; y: number; w: number; h: number };
    crop: string;
    cropBox?: [number, number, number, number];
    plate?: FoundPlate;
  }[] = [];
  for (const d of found) {
    const cat = d.categories[0];
    const b = d.boundingBox;
    if (!cat || !b || cat.score < req.minScore || cat.categoryName === '???') continue;
    const x = Math.max(0, b.originX);
    const y = Math.max(0, b.originY);
    const w = Math.min(W - x, b.width);
    const h = Math.min(H - y, b.height);
    if (w < 8 || h < 8) continue;
    let embedding: Int8Array = new Int8Array(0);
    // People are found but never described: Marsad does not compare or learn faces or figures.
    if (cat.categoryName !== 'person') {
      const pad = 0.08;
      const cx = Math.max(0, x - w * pad);
      const cy = Math.max(0, y - h * pad);
      const crop = await createImageBitmap(bitmap, cx, cy, Math.min(W - cx, w * (1 + 2 * pad)), Math.min(H - cy, h * (1 + 2 * pad)));
      embedding = embedOf(crop);
      crop.close();
    }
    objects.push({ label: cat.categoryName, score: cat.score, box: [x / W, y / H, w / W, h / H] as [number, number, number, number], emb: embedding, px: { x, y, w, h }, crop: '' });
  }
  // The biggest few objects get a sharp close-up from the full picture, so you
  // can zoom in on them later; the stored overview picture is much smaller.
  if (req.crops !== false) {
    const order = objects.map((o, i) => [o.px.w * o.px.h, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 6);
    for (const [, i] of order) {
      const o = objects[i];
      const pad = 0.06;
      const cx = Math.max(0, o.px.x - o.px.w * pad);
      const cy = Math.max(0, o.px.y - o.px.h * pad);
      const crop = await createImageBitmap(bitmap, cx, cy, Math.min(W - cx, o.px.w * (1 + 2 * pad)), Math.min(H - cy, o.px.h * (1 + 2 * pad)));
      o.crop = await jpeg(crop, 240, 0.72);
      // the crop covers a slightly padded box: remember exactly what it shows
      o.cropBox = [cx / W, cy / H, crop.width / W, crop.height / H];
      crop.close();
    }
  }
  if (req.plates) {
    const vehicleIdx = objects.map((o, i) => (VEHICLES.has(o.label) ? i : -1)).filter((i) => i >= 0);
    const { owned, loose } = await readPlates(bitmap, vehicleIdx.map((i) => objects[i].px));
    owned.forEach((p, k) => {
      if (p) objects[vehicleIdx[k]].plate = p;
    });
    for (const p of loose) {
      objects.push({ label: 'number plate', score: p.confidence, box: p.cropBox, emb: new Int8Array(0), px: { x: 0, y: 0, w: 0, h: 0 }, crop: p.crop, cropBox: p.cropBox, plate: p });
    }
  }
  const view = embedOf(bitmap);
  const thumb = objects.length || req.force ? await jpeg(bitmap, 560, 0.6) : '';
  bitmap.close();
  return {
    skipped: false,
    objects: objects.map(({ px: _px, ...o }) => o),
    view,
    thumb,
    width: W,
    height: H,
    ms: Math.round(performance.now() - started),
  };
}

async function describe(bitmap: ImageBitmap) {
  // A photo someone chose to teach with: find the main object in it, or use the whole picture.
  const found = detector!.detect(bitmap).detections.filter((d) => d.categories[0] && d.categories[0].categoryName !== '???');
  const W = bitmap.width;
  const H = bitmap.height;
  const main = found.sort((a, b) => b.boundingBox!.width * b.boundingBox!.height - a.boundingBox!.width * a.boundingBox!.height)[0];
  const label = main?.categories[0].categoryName;
  let source: ImageBitmap = bitmap;
  let crop: ImageBitmap | null = null;
  if (main && label !== 'person') {
    const b = main.boundingBox!;
    crop = await createImageBitmap(bitmap, Math.max(0, b.originX), Math.max(0, b.originY), Math.min(W, b.width), Math.min(H, b.height));
    source = crop;
  }
  const out = { base: label ?? '', person: label === 'person', emb: embedOf(source), thumb: await jpeg(source, 160) };
  crop?.close();
  bitmap.close();
  return out;
}

/**
 * Privacy for public cameras: where the people and the number plates are,
 * so the page can blur them. Nothing is described, read or kept. The
 * thresholds are low on purpose: blurring a bush is fine, missing a face is not.
 */
async function privacy(bitmap: ImageBitmap) {
  const W = bitmap.width;
  const H = bitmap.height;
  const boxes: [number, number, number, number][] = [];
  const grow = (x: number, y: number, w: number, h: number, pad: number) => {
    const nx = Math.max(0, x - w * pad);
    const ny = Math.max(0, y - h * pad);
    boxes.push([nx / W, ny / H, Math.min(W - nx, w * (1 + 2 * pad)) / W, Math.min(H - ny, h * (1 + 2 * pad)) / H]);
  };
  for (const d of detector!.detect(bitmap).detections) {
    const cat = d.categories[0];
    const b = d.boundingBox;
    if (cat?.categoryName === 'person' && b && cat.score >= 0.2) grow(Math.max(0, b.originX), Math.max(0, b.originY), b.width, b.height, 0.12);
  }
  let plates = true;
  try {
    for (const p of await findPlates(bitmap, 0.25)) grow(p.x, p.y, p.w, p.h, 0.3);
  } catch {
    plates = false; // the plate model could not load: the page blurs more broadly
  }
  bitmap.close();
  return { boxes: boxes.slice(0, 60), plates };
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type: string; id: number } & Record<string, unknown>;
  try {
    loading ??= load().catch((err) => {
      loading = null; // let a later request try again
      throw err;
    });
    await loading;
    let result: unknown;
    if (msg.type === 'init') result = { ready: true };
    else if (msg.type === 'analyze') result = await analyze(msg as unknown as AnalyzeRequest);
    else if (msg.type === 'privacy') result = await privacy(msg.bitmap as ImageBitmap);
    else if (msg.type === 'describe') result = await describe(msg.bitmap as ImageBitmap);
    else if (msg.type === 'thumb') result = { thumb: await jpeg(msg.bitmap as ImageBitmap, Number(msg.width) || 160) };
    else throw new Error('unknown request');
    self.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    (msg.bitmap as ImageBitmap | undefined)?.close?.();
    self.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
