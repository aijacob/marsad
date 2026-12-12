import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app';
import { SourceStore } from '../server/store';
import { _resetWindy, parseWindy, setWindyKey, validWindyImage, validWindyPage, webcamsInBox, windyCells } from '../server/sources/windy';
import { isCameraId } from '../server/sources/cameras';

const NOW = Date.parse('2026-12-10T08:00:00Z');
// Windy's current picture addresses, as the live API returned them in December 2026.
const img = (id: number, size = 'preview') => `https://imgproxy.windy.com/_/${size}/plain/current/${id}/original.jpg?v=2`;
// The older shape, with an expiring token, still accepted.
const oldImg = (id: number, size = 'preview') => `https://images-webcams.windy.com/${String(id).slice(-2)}/${id}/current/${size}/${id}.jpg?token=abc.DEF-123`;
const cam = (id: number, lat: number, lon: number, extra: Record<string, unknown> = {}) => ({
  webcamId: id,
  status: 'active',
  title: `Dubai Marina ${id}`,
  lastUpdatedOn: new Date(NOW - 600_000).toISOString(),
  images: { current: { icon: img(id, 'icon'), thumbnail: img(id, 'thumbnail'), preview: img(id) } },
  location: { latitude: lat, longitude: lon, city: 'Dubai', country: 'United Arab Emirates' },
  urls: { detail: `https://www.windy.com/webcams/${id}` },
  ...extra,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  _resetWindy();
  setWindyKey(undefined);
});

describe('Windy webcams', () => {
  it('keeps only active, recent webcams with pictures on Windy’s image host', () => {
    const r = parseWindy(
      {
        webcams: [
          cam(1700000001, 25.08, 55.14),
          cam(1700000002, 25.2, 55.27, { status: 'inactive' }),
          cam(1700000003, 25.2, 55.27, { lastUpdatedOn: new Date(NOW - 3 * 86_400_000).toISOString() }),
          cam(1700000004, 25.2, 55.27, { images: { current: { preview: 'https://evil.example/x.jpg' } } }),
          cam(1700000005, 0, 0),
        ],
      },
      NOW,
    );
    expect(r.items.map((c) => c.id)).toEqual(['wy-1700000001']);
    expect(r.items[0]).toMatchObject({ region: 'Dubai, United Arab Emirates', publisher: 'Windy.com webcams', link: 'https://www.windy.com/webcams/1700000001', imageUrl: img(1700000001) });
    expect(r.rejected).toBe(2);
  });

  it('checks picture and page addresses exactly', () => {
    expect(validWindyImage(img(1700000001))).toBe(img(1700000001));
    expect(validWindyImage(img(1700000001), 1700000001)).toBe(img(1700000001));
    expect(validWindyImage(img(1700000001), 1700000002)).toBeUndefined();
    expect(validWindyImage('https://imgproxy.windy.com/_/full/plain/current/1700000001/original.jpg?v=2')).toBeUndefined();
    expect(validWindyImage('https://imgproxy.windy.com/_/preview/plain/current/1700000001/original.jpg?v=2&next=https://evil.example/')).toBeUndefined();
    expect(validWindyImage('https://imgproxy.windy.com/_/preview/plain/current/1700000001/../../x.jpg')).toBeUndefined();
    expect(validWindyImage('https://imgproxy.windy.com.evil.example/_/preview/plain/current/1700000001/original.jpg')).toBeUndefined();
    expect(validWindyImage(oldImg(1700000001), 1700000001)).toBe(oldImg(1700000001));
    expect(validWindyImage(oldImg(1700000001), 1700000002)).toBeUndefined();
    expect(validWindyImage('https://images-webcams.windy.com.evil.example/01/1700000001/current/preview/1700000001.jpg')).toBeUndefined();
    expect(validWindyImage('https://images-webcams.windy.com/01/1700000001/current/preview/../../x.jpg')).toBeUndefined();
    expect(validWindyImage('https://images-webcams.windy.com/01/1700000001/current/preview/1700000001.jpg?next=https://evil.example/')).toBeUndefined();
    expect(validWindyPage('https://www.windy.com/webcams/1700000001', 1700000001)).toBe('https://www.windy.com/webcams/1700000001');
    expect(validWindyPage('https://www.windy.com/webcams/1700000002', 1700000001)).toBeUndefined();
    expect(validWindyPage('javascript:alert(1)', 1700000001)).toBeUndefined();
    expect(isCameraId('wy-1700000001')).toBe(true);
    expect(isCameraId('wy-17x')).toBe(false);
  });

  it('splits a view into 3° cells, nearest the middle first', () => {
    const cells = windyCells(54, 24, 57, 26);
    expect(cells[0]).toBe('24,54');
    expect(cells).toEqual(['24,54']);
    expect(windyCells(50, 20, 62, 29).length).toBe(20);
  });

  it('asks Windy once per cell with the key in a header, and serves the pictures by id', async () => {
    // The sample webcams are stamped relative to NOW, so the clock is held there.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    setWindyKey('test-key-0123456789abcdef');
    const calls: { url: string; key?: string }[] = [];
    vi.stubGlobal('fetch', async (u: URL | string, init?: RequestInit) => {
      const url = String(u);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, key: headers['x-windy-api-key'] });
      if (url.startsWith('https://api.windy.com/')) {
        return new Response(JSON.stringify({ total: 1, webcams: [cam(1700000001, 25.08, 55.14)] }), { headers: { 'content-type': 'application/json' } });
      }
      if (url.startsWith('https://imgproxy.windy.com/')) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('no', { status: 404 });
    });
    const first = await webcamsInBox(54.5, 24.5, 56, 25.5);
    expect(first.items.map((c) => c.id)).toEqual(['wy-1700000001']);
    expect(JSON.stringify(first.items)).not.toContain('token');
    const asked = calls.filter((c) => c.url.startsWith('https://api.windy.com/'));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((c) => c.key === 'test-key-0123456789abcdef' && !c.url.includes('test-key'))).toBe(true);
    // cached: no new requests for the same view
    await webcamsInBox(54.5, 24.5, 56, 25.5);
    expect(calls.filter((c) => c.url.startsWith('https://api.windy.com/')).length).toBe(asked.length);

    const store = new SourceStore();
    store.register({ id: 'windy', name: 'Webcams', publisher: 'Windy', every: Infinity, staleAfter: 1e9, load: async () => [], onDemand: true });
    const app = createApp({
      config: { TRUST_PROXY_HOPS: 0, HSTS: false, RATE_LIMIT_API: 1000, RATE_LIMIT_IMAGES: 1000, RATE_LIMIT_AIRCRAFT: 1000, RATE_LIMIT_LIVE: 1000, LOG_REQUESTS: false, ALLOWED_HOSTS: [], PERSONAL_CAMERA_ORIGINS: [] },
      store,
    });
    const list = await app.request('/api/webcams?w=54.5&s=24.5&e=56&n=25.5');
    expect(list.status).toBe(200);
    const pic = await app.request('/api/cameras/wy-1700000001.jpg');
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/jpeg');
    expect((await app.request('/api/webcams?w=40&s=20&e=60&n=30')).status).toBe(400);
  });

  it('is switched off without a key', async () => {
    const store = new SourceStore();
    const app = createApp({
      config: { TRUST_PROXY_HOPS: 0, HSTS: false, RATE_LIMIT_API: 1000, RATE_LIMIT_IMAGES: 1000, RATE_LIMIT_AIRCRAFT: 1000, RATE_LIMIT_LIVE: 1000, LOG_REQUESTS: false, ALLOWED_HOSTS: [], PERSONAL_CAMERA_ORIGINS: [] },
      store,
    });
    expect((await app.request('/api/webcams?w=54&s=24&e=56&n=25')).status).toBe(404);
    expect(((await (await app.request('/api/config')).json()) as { webcams: boolean }).webcams).toBe(false);
  });
});

describe('a visitor’s own keys', () => {
  const appWith = (store = new SourceStore()) =>
    createApp({
      config: { TRUST_PROXY_HOPS: 0, HSTS: false, RATE_LIMIT_API: 1000, RATE_LIMIT_IMAGES: 1000, RATE_LIMIT_AIRCRAFT: 1000, RATE_LIMIT_LIVE: 1000, LOG_REQUESTS: false, ALLOWED_HOSTS: [], PERSONAL_CAMERA_ORIGINS: [] },
      store,
    });

  it('uses a visitor’s Windy key for their request only, with its own cache, and never the other way round', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const used: string[] = [];
    vi.stubGlobal('fetch', async (u: URL | string, init?: RequestInit) => {
      const url = String(u);
      if (url.startsWith('https://api.windy.com/')) {
        used.push(((init?.headers ?? {}) as Record<string, string>)['x-windy-api-key']);
        return new Response(JSON.stringify({ total: 1, webcams: [cam(1700000001, 25.08, 55.14)] }), { headers: { 'content-type': 'application/json' } });
      }
      return new Response('no', { status: 404 });
    });
    const app = appWith();
    const box = '/api/webcams?w=54.5&s=24.5&e=56&n=25.5';
    // No server key and no visitor key: nothing.
    expect((await app.request(box)).status).toBe(404);
    // A malformed key is refused before anything is asked.
    expect((await app.request(box, { headers: { 'x-windy-key': 'bad key' } })).status).toBe(400);
    const a = 'visitor-a-key-0123456789';
    const b = 'visitor-b-key-0123456789';
    const ra = await app.request(box, { headers: { 'x-windy-key': a } });
    expect(ra.status).toBe(200);
    expect(((await ra.json()) as { items: { id: string }[] }).items.map((x) => x.id)).toEqual(['wy-1700000001']);
    expect(used).toEqual([a]);
    // The same visitor again: served from their cache.
    await app.request(box, { headers: { 'x-windy-key': a } });
    expect(used).toEqual([a]);
    // Another visitor: their own request, with their own key.
    await app.request(box, { headers: { 'x-windy-key': b } });
    expect(used).toEqual([a, b]);
    // Someone with no key still gets nothing, even though two keys have been used.
    expect((await app.request(box)).status).toBe(404);
  });

  it('loads 511 cameras with a visitor’s keys, cached per key, and serves their public pictures', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: URL | string) => {
      const url = String(u);
      if (url.startsWith('https://511.alaska.gov/api/v2/get/cameras')) {
        asked.push(new URL(url).searchParams.get('key') ?? '');
        return new Response(JSON.stringify([{ Id: 2, Roadway: 'Seward Highway', Latitude: 60.93, Longitude: -149.35, Location: 'Seward Highway @ Bird Point MP 96.3', Views: [{ Id: 467, Status: 'Enabled', Description: 'Both direction' }] }]), { headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://511.alaska.gov/map/Cctv/467') return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]), { headers: { 'content-type': 'image/jpeg' } });
      return new Response('no', { status: 404 });
    });
    const app = appWith();
    expect(await (await app.request('/api/cameras/own')).json()).toEqual({ items: [], errors: {} });
    const key = 'alaska-key-0123456789ab';
    const r = (await (await app.request('/api/cameras/own', { headers: { 'x-camera-key-ak': key, 'x-camera-key-on': 'nope' } })).json()) as { items: { id: string }[]; errors: Record<string, string> };
    expect(r.items.map((x) => x.id)).toEqual(['ak-467']);
    expect(Object.keys(r.errors)).toEqual(['on']);
    expect(JSON.stringify(r)).not.toContain(key);
    await app.request('/api/cameras/own', { headers: { 'x-camera-key-ak': key } });
    expect(asked).toEqual([key]);
    const pic = await app.request('/api/cameras/ak-467.jpg');
    expect(pic.status).toBe(200);
  });
});

describe('keys kept in the browser', () => {
  it('accepts only known sources and well-formed keys, and shows them masked', async () => {
    const { isApiKeys, maskKey, cameraKeyHeaders } = await import('../client/lib/apikeys');
    expect(isApiKeys({ windy: 'abcd1234efgh5678ijkl', on: 'a'.repeat(20) })).toBe(true);
    expect(isApiKeys({})).toBe(true);
    expect(isApiKeys({ windy: 'short' })).toBe(false);
    expect(isApiKeys({ evil: 'a'.repeat(20) })).toBe(false);
    expect(isApiKeys({ windy: 'has spaces in the key!!' })).toBe(false);
    expect(isApiKeys(['a'])).toBe(false);
    expect(maskKey('abcdEFGH0123456789wxyz')).toBe('abcd…wxyz');
    expect(cameraKeyHeaders({ windy: 'w'.repeat(20), ak: 'k'.repeat(20) })).toEqual({ 'x-camera-key-ak': 'k'.repeat(20) });
  });
});
