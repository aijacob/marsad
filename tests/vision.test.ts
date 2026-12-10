import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { buildCsp, VISION_WORKER } from '../server/security';
import { SourceStore } from '../server/store';
import { fromB64, quantize, similarity, toB64 } from '../client/lib/vision/embed';
import { cleanLabel, corrected, EMPTY_KNOWLEDGE, isKnowledge, learn, namesForObject, namesForView, taughtLabels, type Example } from '../client/lib/vision/knowledge';
import { cocoFor, labelName, normalise } from '../client/lib/vision/labels';
import { addSighting, applyKnowledge, isSightingList, searchSightings, similarSightings, type Sighting } from '../client/lib/vision/sightings';
import { isMyCameraList } from '../client/lib/mycams';
import models from '../client/lib/vision/models.json';
import { decodePlate, looksLikePlate, ownerOf, plateKey, platesFromOutput, PLATE_ALPHABET } from '../client/lib/vision/plates';
import { fitZoom, pan } from '../client/components/ZoomView';

// Deterministic "embeddings": a random direction per seed, plus a little noise.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };
}
let noiseSeed = 1000;
function vec(seed: number, noise = 0, n = 64): Int8Array {
  const base = rng(seed);
  const jitter = rng(noiseSeed++);
  return quantize(Array.from({ length: n }, () => base() + noise * jitter() * 2));
}
const b64 = (seed: number, noise = 0) => toB64(vec(seed, noise));
const THUMB = 'data:image/jpeg;base64,AAAA';

function sighting(over: Partial<Sighting> = {}): Sighting {
  return {
    id: Math.random().toString(36).slice(2),
    cam: 'c1',
    camName: 'Front gate',
    time: Date.parse('2026-12-10T06:00:00Z'),
    last: Date.parse('2026-12-10T06:00:00Z'),
    thumb: THUMB,
    view: b64(50),
    objects: [{ label: 'car', score: 0.8, box: [0.1, 0.2, 0.3, 0.3], emb: b64(1) }],
    ...over,
  };
}

function ex(over: Partial<Example>): Example {
  return { id: Math.random().toString(36).slice(2), label: 'my van', kind: 'pos', scope: 'object', base: 'truck', emb: b64(1), at: 0, ...over };
}

describe('embeddings', () => {
  it('round-trips and compares', () => {
    const a = vec(1);
    expect([...fromB64(toB64(a))]).toEqual([...a]);
    expect(similarity(a, a)).toBeCloseTo(1, 5);
    expect(similarity(vec(1), vec(1, 0.3))).toBeGreaterThan(0.85);
    expect(Math.abs(similarity(vec(1), vec(7)))).toBeLessThan(0.6);
    expect(fromB64('%%%').length).toBe(0);
  });
});

describe('search words', () => {
  it('understands plurals, groups and Arabic', () => {
    expect(cocoFor('cars')).toEqual(['car']);
    expect(cocoFor('the car')).toEqual(['car']);
    expect(cocoFor('vehicles')).toContain('truck');
    expect(cocoFor('سيارة')).toEqual(['car']);
    expect(cocoFor('السيارة')).toEqual(['car']);
    expect(cocoFor('قطط')).toEqual(['cat']);
    expect(cocoFor('TV')).toEqual(['tv']);
    expect(cocoFor('zeppelin')).toEqual([]);
    expect(labelName('car', 'ar')).toBe('سيارة');
    expect(labelName('my van', 'ar')).toBe('my van');
    expect(normalise('  إشارةُ  ')).toBe('اشاره');
  });
});

describe('teaching', () => {
  it('learns a name from examples and applies it to similar objects only', () => {
    const k = learn(EMPTY_KNOWLEDGE, ex({ emb: b64(1) }));
    expect(namesForObject(k, vec(1, 0.2), 'truck')).toEqual(['my van']);
    expect(namesForObject(k, vec(9), 'truck')).toEqual([]);
  });

  it('gets better when told it was wrong', () => {
    let k = learn(EMPTY_KNOWLEDGE, ex({ emb: b64(1) }));
    const lookalike = vec(1, 0.35);
    expect(namesForObject(k, lookalike, 'truck')).toEqual(['my van']);
    k = learn(k, ex({ kind: 'neg', emb: toB64(lookalike) }));
    expect(namesForObject(k, lookalike, 'truck')).toEqual([]);
    expect(namesForObject(k, vec(1, 0.05), 'truck')).toEqual(['my van']);
  });

  it('remembers corrections to the detector', () => {
    const k = learn(EMPTY_KNOWLEDGE, ex({ label: 'not:dog', kind: 'neg', base: 'dog', emb: b64(3) }));
    expect(corrected(k, vec(3, 0.1), 'dog')).toBe(true);
    expect(corrected(k, vec(3, 0.1), 'cat')).toBe(false);
    const s = applyKnowledge(sighting({ objects: [{ label: 'dog', score: 0.6, box: [0, 0, 0.2, 0.2], emb: toB64(vec(3, 0.1)) }] }), k);
    expect(s.objects).toEqual([]);
  });

  it('never learns from people or gives people names', () => {
    const k = learn(EMPTY_KNOWLEDGE, ex({ label: 'my neighbour', base: 'person', emb: b64(4) }));
    expect(k.examples).toEqual([]);
    const k2 = learn(EMPTY_KNOWLEDGE, ex({ label: 'thing', emb: b64(4) }));
    expect(namesForObject(k2, vec(4), 'person')).toEqual([]);
  });

  it('names a whole view only once it has something to compare with', () => {
    let k = learn(EMPTY_KNOWLEDGE, ex({ label: 'gate open', scope: 'view', cam: 'c1', base: undefined, emb: b64(10) }));
    expect(namesForView(k, vec(10, 0.1), 'c1')).toEqual([]);
    k = learn(k, ex({ label: 'gate open', kind: 'neg', scope: 'view', cam: 'c1', base: undefined, emb: b64(11) }));
    expect(namesForView(k, vec(10, 0.1), 'c1')).toEqual(['gate open']);
    expect(namesForView(k, vec(11, 0.1), 'c1')).toEqual([]);
    expect(namesForView(k, vec(10, 0.1), 'other-camera')).toEqual([]);
  });

  it('lists what it knows and refuses odd names', () => {
    let k = learn(EMPTY_KNOWLEDGE, ex({}));
    k = learn(k, ex({ kind: 'neg' }));
    expect(taughtLabels(k)).toEqual([{ label: 'my van', scope: 'object', pos: 1, neg: 1 }]);
    expect(cleanLabel('  my   van ')).toBe('my van');
    expect(cleanLabel('not:car')).toBeNull();
    expect(cleanLabel('   ')).toBeNull();
    expect(isKnowledge(k)).toBe(true);
    expect(isKnowledge({ examples: [{ ...ex({}), thumb: 'javascript:alert(1)' }] })).toBe(false);
  });
});

describe('sightings', () => {
  it('merges a scene that has not changed instead of storing it again', () => {
    const a = sighting();
    const b = sighting({ time: a.time + 60_000, last: a.time + 60_000, objects: [{ ...a.objects[0], box: [0.11, 0.2, 0.3, 0.3], emb: toB64(vec(1, 0.05)) }] });
    const r1 = addSighting([], a, 14, a.time);
    const r2 = addSighting(r1.list, b, 14, b.time);
    expect(r2.fresh).toBe(false);
    expect(r2.list).toHaveLength(1);
    expect(r2.list[0].last).toBe(b.time);
    const c = sighting({ time: a.time + 120_000, last: a.time + 120_000, objects: [{ label: 'truck', score: 0.7, box: [0.5, 0.5, 0.2, 0.2], emb: b64(2) }] });
    expect(addSighting(r2.list, c, 14, c.time).fresh).toBe(true);
  });

  it('forgets sightings older than the keep period', () => {
    const old = sighting({ time: 0, last: 0 });
    const now = Date.parse('2026-12-10T06:00:00Z');
    expect(addSighting([old], sighting({ time: now, last: now, cam: 'c2' }), 14, now).list).toHaveLength(1);
  });

  it('finds things by category, taught name, view name and camera', () => {
    const k = learn(learn(EMPTY_KNOWLEDGE, ex({ emb: b64(1) })), ex({ label: 'gate open', scope: 'view', cam: 'c1', base: undefined, emb: b64(50) }));
    const k2 = learn(k, ex({ label: 'gate open', kind: 'neg', scope: 'view', cam: 'c1', base: undefined, emb: b64(51) }));
    const list = [
      applyKnowledge(sighting({ objects: [{ label: 'truck', score: 0.8, box: [0, 0, 0.2, 0.2], emb: b64(1) }] }), k2),
      applyKnowledge(sighting({ cam: 'c2', camName: 'Side road', view: b64(60), objects: [{ label: 'dog', score: 0.7, box: [0, 0, 0.2, 0.2], emb: b64(5) }] }), k2),
    ];
    expect(searchSightings(list, { text: 'my van' }).map((r) => r.hits)).toEqual([['my van']]);
    expect(searchSightings(list, { text: 'trucks' })).toHaveLength(1);
    expect(searchSightings([...list, sighting({ objects: [{ label: 'truck', score: 0.8, box: [0, 0, 0.2, 0.2], emb: b64(8) }] })], { text: 'my van' })).toHaveLength(1);
    expect(searchSightings(list, { text: 'كلب' })).toHaveLength(1);
    expect(searchSightings(list, { text: 'gate open' })).toHaveLength(1);
    expect(searchSightings(list, { text: 'side road' })).toHaveLength(1);
    expect(searchSightings(list, { text: 'zeppelin' })).toHaveLength(0);
    expect(searchSightings(list, { text: '' })).toHaveLength(2);
    expect(searchSightings(list, { text: '', cam: 'c2' })).toHaveLength(1);
    expect(similarSightings(list, vec(5, 0.1)).map((r) => r.s.cam)).toEqual(['c2']);
  });

  it('checks stored sightings strictly', () => {
    expect(isSightingList([sighting()])).toBe(true);
    expect(isSightingList([{ ...sighting(), thumb: 'https://evil.example/x.jpg' }])).toBe(false);
    expect(isSightingList([{ ...sighting(), objects: [{ label: 'car', score: 1, box: [0, 0, 5, 1], emb: '' }] }])).toBe(false);
  });
});

describe('camera settings', () => {
  const cam = { id: 'a', name: 'Gate', lat: 1, lon: 2, url: 'https://cams.example/a.jpg', kind: 'snapshot', refresh: 10 };
  it('accepts recognition settings and refuses bad ones', () => {
    expect(isMyCameraList([cam])).toBe(true);
    expect(isMyCameraList([{ ...cam, vision: { on: true, every: 15, alerts: ['person', 'my van'] } }])).toBe(true);
    expect(isMyCameraList([{ ...cam, vision: { on: true, every: 1, alerts: [] } }])).toBe(false);
    expect(isMyCameraList([{ ...cam, vision: { on: 'yes', every: 15, alerts: [] } }])).toBe(false);
  });
});

describe('vision worker policy', () => {
  it('lets only the vision worker compile WebAssembly', async () => {
    expect(buildCsp()).not.toContain('wasm-unsafe-eval');
    expect(buildCsp([], { wasm: true })).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(VISION_WORKER.test('/assets/vision-worker-Oows7pqX.js')).toBe(true);
    expect(VISION_WORKER.test('/assets/index-Oows7pqX.js')).toBe(false);
    expect(VISION_WORKER.test('/assets/vision-worker-x.js/../index.js')).toBe(false);
    const app = createApp({
      config: { TRUST_PROXY_HOPS: 0, HSTS: false, RATE_LIMIT_API: 1000, RATE_LIMIT_IMAGES: 1000, RATE_LIMIT_AIRCRAFT: 1000, LOG_REQUESTS: false, ALLOWED_HOSTS: [], PERSONAL_CAMERA_ORIGINS: [] },
      store: new SourceStore(),
    });
    const page = await app.request('/api/health');
    expect(page.headers.get('content-security-policy')).not.toContain('wasm');
  });

  it('pins the model files by hash', () => {
    for (const m of Object.values(models)) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(/^https:\/\/(storage\.googleapis\.com\/mediapipe-models|github\.com\/ankandrew)\//.test(m.source)).toBe(true);
      expect(m.path.startsWith('/models/')).toBe(true);
    }
  });
});

describe('number plates', () => {
  it('undoes the letterbox and drops weak or tiny finds', () => {
    // a 1280x960 picture letterboxed into 384x384: scale 0.3, 48 px bars top and bottom
    const rows = new Float32Array([0, 168, 240, 227.4, 257.4, 0, 0.54, 0, 10, 10, 11, 11, 0, 0.9, 0, 100, 100, 200, 150, 0, 0.2]);
    const boxes = platesFromOutput(rows, 3, 0.3, 0, 48, 1280, 960);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].x).toBeCloseTo(560, 0);
    expect(boxes[0].y).toBeCloseTo(640, 0);
    expect(boxes[0].w).toBeCloseTo(198, 0);
  });

  it('reads the reader output, skipping padding', () => {
    const n = PLATE_ALPHABET.length;
    const scores = new Float32Array(10 * n);
    'K48271____'.split('').forEach((ch, slot) => (scores[slot * n + PLATE_ALPHABET.indexOf(ch)] = 0.97));
    expect(decodePlate(scores)).toEqual({ text: 'K48271', confidence: expect.closeTo(0.97, 5) });
  });

  it('keeps a plate only when it sits on a vehicle', () => {
    const car = { x: 400, y: 400, w: 500, h: 400 };
    expect(ownerOf({ x: 560, y: 640, w: 200, h: 52 }, [car])).toBe(0);
    expect(ownerOf({ x: 1100, y: 900, w: 150, h: 40 }, [car])).toBe(-1); // the clock in the corner
  });

  it('searches plates forgivingly', () => {
    expect(plateKey('k 48271')).toBe('K48271');
    expect(plateKey('DXB-O1')).toBe('0X801');
    expect(plateKey('B8')).toBe(plateKey('88'));
    expect(looksLikePlate('K 48271')).toBe(true);
    expect(looksLikePlate('4827')).toBe(true);
    expect(looksLikePlate('my van')).toBe(false);
    const s = sighting({ objects: [{ label: 'car', score: 0.8, box: [0.3, 0.4, 0.4, 0.4], emb: b64(1), plate: { text: 'K48271', confidence: 0.97, box: [0.44, 0.67, 0.15, 0.05], crop: THUMB } }] });
    expect(searchSightings([s], { text: '4827' }).map((r) => r.hits)).toEqual([['K48271']]);
    expect(searchSightings([s], { text: 'k 48271' })).toHaveLength(1);
    expect(searchSightings([s], { text: '99999' })).toHaveLength(0);
    expect(searchSightings([s], { text: 'plates' })).toHaveLength(1);
    expect(searchSightings([s], { text: 'لوحات' })).toHaveLength(1);
    expect(isSightingList([s])).toBe(true);
    expect(isSightingList([{ ...s, objects: [{ ...s.objects[0], plate: { ...s.objects[0].plate!, text: '<script>' } }] }])).toBe(false);
  });

  it('treats a car with a different plate as a new sighting', () => {
    const plate = (text: string) => ({ text, confidence: 0.9, box: [0.4, 0.6, 0.1, 0.04] as [number, number, number, number], crop: THUMB });
    const a = sighting({ objects: [{ label: 'car', score: 0.8, box: [0.3, 0.4, 0.4, 0.4], emb: b64(1), plate: plate('K48271') }] });
    const b = sighting({ time: a.time + 30_000, last: a.time + 30_000, objects: [{ label: 'car', score: 0.8, box: [0.3, 0.4, 0.4, 0.4], emb: b64(1), plate: plate('L11111') }] });
    expect(addSighting(addSighting([], a, 14, a.time).list, b, 14, b.time).fresh).toBe(true);
  });
});

describe('zoom', () => {
  it('zooms to fill the view with the object, and never past the picture edge', () => {
    expect(fitZoom([0.4, 0.4, 0.2, 0.1])).toBeCloseTo(3.5);
    expect(fitZoom([0, 0, 1, 1])).toBe(1);
    expect(fitZoom([0.5, 0.5, 0.001, 0.001])).toBe(10);
    expect(pan(0.5, 0.5, 1)).toEqual([0, 0]);
    const [tx, ty] = pan(0.5, 0.5, 4);
    expect(tx).toBeCloseTo(-1.5);
    expect(ty).toBeCloseTo(-1.5);
    expect(pan(0.99, 0.01, 4)).toEqual([-3, 0]); // clamped to the corner
  });
});
