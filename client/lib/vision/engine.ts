import workerUrl from './vision-worker.ts?worker&url';
import { scriptUrl } from '../trusted';

// Talks to the vision worker. The worker (and the ~18 MB of models it loads
// from this server) starts only when someone first switches recognition on.

export type EngineState = 'off' | 'loading' | 'ready' | 'error';

export interface RawPlate {
  text: string;
  confidence: number;
  region?: string;
  box: [number, number, number, number];
  crop: string;
  cropBox: [number, number, number, number];
}

export interface RawObject {
  label: string;
  score: number;
  box: [number, number, number, number];
  emb: Int8Array;
  /** a sharp close-up, and the part of the picture it shows */
  crop: string;
  cropBox?: [number, number, number, number];
  plate?: RawPlate;
}

export type Analysis =
  | { skipped: true }
  | { skipped: false; objects: RawObject[]; view: Int8Array; thumb: string; width: number; height: number; ms: number };

export interface Described {
  base: string;
  person: boolean;
  emb: Int8Array;
  thumb: string;
}

type Listener = () => void;

class Engine {
  state: EngineState = 'off';
  error = '';
  private worker: Worker | null = null;
  private next = 1;
  private waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(state: EngineState, error = '') {
    this.state = state;
    this.error = error;
    for (const fn of this.listeners) fn();
  }

  private call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    if (!this.worker) {
      this.worker = new Worker(scriptUrl(new URL(workerUrl, window.location.href).href), { type: 'module', name: 'marsad-vision' });
      this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
        const w = this.waiting.get(ev.data.id);
        if (!w) return;
        this.waiting.delete(ev.data.id);
        if (ev.data.ok) w.resolve(ev.data.result);
        else w.reject(new Error(ev.data.error ?? 'vision failed'));
      };
      this.worker.onerror = () => {
        for (const w of this.waiting.values()) w.reject(new Error('The vision worker stopped.'));
        this.waiting.clear();
        this.worker?.terminate();
        this.worker = null;
        this.set('error', 'The vision worker stopped.');
      };
    }
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ ...msg, id }, transfer);
    });
  }

  async start(): Promise<boolean> {
    if (this.state === 'ready') return true;
    if (this.state !== 'loading') this.set('loading');
    try {
      await this.call({ type: 'init' });
      this.set('ready');
      return true;
    } catch (err) {
      this.set('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  analyze(cam: string, bitmap: ImageBitmap, opts: { minScore: number; quietFor: number; force?: boolean; plates?: boolean; crops?: boolean }): Promise<Analysis> {
    return this.call<Analysis>({ type: 'analyze', cam, bitmap, ...opts }, [bitmap]);
  }

  /** Boxes (0 to 1) around people and number plates, for blurring. */
  privacy(bitmap: ImageBitmap): Promise<{ boxes: [number, number, number, number][]; plates: boolean }> {
    return this.call({ type: 'privacy', bitmap }, [bitmap]);
  }

  describe(bitmap: ImageBitmap): Promise<Described> {
    return this.call<Described>({ type: 'describe', bitmap }, [bitmap]);
  }

  thumb(bitmap: ImageBitmap, width = 160): Promise<string> {
    return this.call<{ thumb: string }>({ type: 'thumb', bitmap, width }, [bitmap]).then((r) => r.thumb);
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const w of this.waiting.values()) w.reject(new Error('stopped'));
    this.waiting.clear();
    this.set('off');
  }
}

export const engine = new Engine();

// --- frames -----------------------------------------------------------------

/** Video elements currently playing a camera, so HLS cameras can be read while open. */
export const liveVideos = new Map<string, HTMLVideoElement>();

/**
 * One frame from a camera. Snapshot cameras are fetched; MJPEG and HLS are
 * read from what is playing. The camera's server must allow this site to
 * read its pictures (CORS), or the browser refuses, which is the browser
 * keeping other sites' pictures private.
 */
export async function grabFrame(cam: { id: string; url: string; kind: 'snapshot' | 'mjpeg' | 'hls' }): Promise<ImageBitmap> {
  if (cam.kind === 'snapshot') {
    const res = await fetch(cam.url, { mode: 'cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const blob = await res.blob();
    if (blob.size > 12 * 1024 * 1024) throw new Error('picture too large');
    return createImageBitmap(blob);
  }
  if (cam.kind === 'hls') {
    const v = liveVideos.get(cam.id);
    if (!v || v.readyState < 2 || !v.videoWidth) throw new Error('open');
    return createImageBitmap(v);
  }
  // MJPEG: a hidden image that keeps the stream open while recognition is on.
  const img = mjpeg(cam.id, cam.url);
  if (!img.complete || !img.naturalWidth) throw new Error('loading');
  return createImageBitmap(img);
}

const streams = new Map<string, HTMLImageElement>();
function mjpeg(id: string, url: string): HTMLImageElement {
  let img = streams.get(id);
  if (!img || img.dataset.url !== url) {
    img?.removeAttribute('src');
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.dataset.url = url;
    img.src = url;
    streams.set(id, img);
  }
  return img;
}

export function closeStreams(keep: Set<string>): void {
  for (const [id, img] of streams) {
    if (keep.has(id)) continue;
    img.removeAttribute('src');
    streams.delete(id);
  }
}
