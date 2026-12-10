import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { RateLimiter } from '../server/ratelimit';
import { buildCsp, clientAddress } from '../server/security';
import { cleanText, safeId, safeLink } from '../server/sanitize';
import { SourceStore } from '../server/store';
import { fetchBytes, UpstreamError } from '../server/upstream';
import { _seedCameras } from '../server/sources/cameras';

const config = {
  TRUST_PROXY_HOPS: 0,
  HSTS: true,
  RATE_LIMIT_API: 1000,
  RATE_LIMIT_IMAGES: 1000,
  RATE_LIMIT_AIRCRAFT: 1000,
  LOG_REQUESTS: false,
  ALLOWED_HOSTS: [] as string[],
  PERSONAL_CAMERA_ORIGINS: [] as string[],
};

function app(overrides: Partial<typeof config> = {}) {
  const store = new SourceStore();
  store.register({ id: 'usgs', name: 'Earthquakes', publisher: 'USGS', every: 1e9, staleAfter: 1e9, load: async () => [] });
  return createApp({ config: { ...config, ...overrides }, store });
}

describe('security headers', () => {
  it('sends a strict policy on every response', async () => {
    const res = await app().request('/api/health');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-embedder-policy')).toBe('credentialless');
    expect(res.headers.get('strict-transport-security')).toContain('max-age=63072000');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('adds personal camera origins only where they are needed', () => {
    const csp = buildCsp(['https://cams.example.com']);
    expect(csp).toMatch(/img-src [^;]*https:\/\/cams\.example\.com/);
    expect(csp).toMatch(/media-src [^;]*https:\/\/cams\.example\.com/);
    expect(csp).not.toMatch(/script-src [^;]*cams/);
  });
});

describe('request handling', () => {
  it('refuses anything but GET and HEAD', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const res = await app().request('/api/health', { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
  });

  it('refuses cross-site API calls', async () => {
    const res = await app().request('/api/health', { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
    const ok = await app().request('/api/health', { headers: { 'sec-fetch-site': 'same-origin' } });
    expect(ok.status).not.toBe(403);
  });

  it('refuses unknown hosts when a host list is set', async () => {
    const a = app({ ALLOWED_HOSTS: ['marsad.example.com'] });
    expect((await a.request('http://evil.example/api/health')).status).toBe(421);
    expect((await a.request('http://marsad.example.com/api/health')).status).not.toBe(421);
  });

  it('validates aircraft boxes', async () => {
    expect((await app().request('/api/aircraft?w=0&s=0&e=90&n=60')).status).toBe(400);
    expect((await app().request('/api/aircraft?w=10&s=10&e=0&n=20')).status).toBe(400);
    expect((await app().request('/api/aircraft?w=a&s=0&e=1&n=1')).status).toBe(400);
    expect((await app().request('/api/aircraft?w=0&s=0&e=1&n=1&x=1')).status).toBe(400);
  });

  it('only serves cameras from its own catalogue', async () => {
    _seedCameras([]);
    expect((await app().request('/api/cameras/tfl-00001.00001.jpg')).status).toBe(404);
    expect((await app().request('/api/cameras/..%2f..%2fetc%2fpasswd')).status).toBe(404);
    expect((await app().request('/api/cameras/https%3A%2F%2Fexample.com.jpg')).status).toBe(404);
  });

  it('answers unknown API paths with JSON 404', async () => {
    const res = await app().request('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('rate limits per client', async () => {
    const a = app({ RATE_LIMIT_API: 10 });
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await a.request('/api/health')).status;
    expect(last).toBe(429);
  });
});

describe('client address', () => {
  it('ignores X-Forwarded-For unless proxies are trusted', () => {
    expect(clientAddress('10.0.0.5', '1.2.3.4', 0)).toBe('10.0.0.5');
    expect(clientAddress('10.0.0.5', '9.9.9.9, 1.2.3.4', 1)).toBe('1.2.3.4');
    expect(clientAddress('10.0.0.5', 'garbage', 1)).toBe('10.0.0.5');
  });
  it('groups IPv6 clients by /64', () => {
    expect(clientAddress('2001:db8:1:2:aaaa::1', undefined, 0)).toBe('2001:db8:1:2::/64');
    expect(clientAddress('::ffff:192.0.2.1', undefined, 0)).toBe('192.0.2.1');
  });
});

describe('rate limiter', () => {
  it('refills over time and stays bounded', () => {
    let t = 0;
    const rl = new RateLimiter(100, () => t);
    for (let i = 0; i < 5; i++) expect(rl.take('a', { limit: 5, windowMs: 1000 })).toBe(0);
    expect(rl.take('a', { limit: 5, windowMs: 1000 })).toBeGreaterThan(0);
    t += 1000;
    expect(rl.take('a', { limit: 5, windowMs: 1000 })).toBe(0);
    for (let i = 0; i < 500; i++) rl.take(`k${i}`, { limit: 5, windowMs: 1000 });
    expect(rl.size).toBeLessThanOrEqual(100);
  });
});

describe('sanitising upstream data', () => {
  it('strips markup and control characters', () => {
    expect(cleanText('<script>alert(1)</script>Quake')).toBe('alert(1) Quake');
    expect(cleanText('a‮b\u0000c')).toBe('a b c');
    expect(cleanText('x'.repeat(500), 10)).toHaveLength(10);
  });
  it('keeps only https links to known publishers', () => {
    expect(safeLink('http://earthquake.usgs.gov/x')).toBe('https://earthquake.usgs.gov/x');
    expect(safeLink('javascript:alert(1)')).toBeUndefined();
    expect(safeLink('https://evil.example/x')).toBeUndefined();
    expect(safeLink('https://user:pw@earthquake.usgs.gov/')).toBeUndefined();
  });
  it('accepts only plain ids', () => {
    expect(safeId('us6000abcd')).toBe('us6000abcd');
    expect(safeId('../etc')).toBeUndefined();
    expect(safeId('a b')).toBeUndefined();
  });
});

describe('upstream fetches', () => {
  it('refuses hosts that are not on the list, before any network access', async () => {
    await expect(fetchBytes('https://example.com/')).rejects.toBeInstanceOf(UpstreamError);
    await expect(fetchBytes('http://earthquake.usgs.gov/')).rejects.toBeInstanceOf(UpstreamError);
    await expect(fetchBytes('https://user:pw@earthquake.usgs.gov/')).rejects.toBeInstanceOf(UpstreamError);
  });
});
