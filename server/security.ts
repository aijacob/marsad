import { isIP } from 'node:net';
import type { MiddlewareHandler } from 'hono';

// Everything the page may load comes from a short, fixed list. Nothing
// inline: no inline script, no inline style, no eval. Trusted Types are
// enforced, so even a bug that tries to write HTML into the page is stopped
// by the browser.
const MAP_ORIGINS = [
  'https://tiles.openfreemap.org', // base map vectors, fonts, sprites
  'https://gibs.earthdata.nasa.gov', // NASA night lights, Blue Marble, daily imagery
  'https://tilecache.rainviewer.com', // rain radar tiles
];

/**
 * The page's policy. The one place that may compile WebAssembly is the
 * vision worker (object recognition for your own cameras), which gets its own
 * policy with 'wasm-unsafe-eval' added; the page itself never can.
 */
export function buildCsp(personalCameraOrigins: string[] = [], opts: { wasm?: boolean } = {}): string {
  const cams = personalCameraOrigins.join(' ');
  return [
    "default-src 'none'",
    opts.wasm ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
    "worker-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob: ${cams}`.trim(),
    `media-src 'self' blob: ${cams}`.trim(),
    "font-src 'self'",
    `connect-src 'self' ${MAP_ORIGINS.join(' ')} ${cams}`.trim(),
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types marsad-map',
    'upgrade-insecure-requests',
  ].join('; ');
}

export const CSP = buildCsp();
/** The two workers allowed to compile WebAssembly: image recognition and Argon2id. */
export const VISION_WORKER = /^\/assets\/(vision-worker|kdf-worker)-[A-Za-z0-9_-]{6,20}\.js$/;

export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=(self)',
  'camera=()',
  'display-capture=()',
  'geolocation=(self)',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=(self)',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'browsing-topics=()',
].join(', ');

export function securityHeaders(opts: { hsts: boolean; personalCameraOrigins?: string[] }): MiddlewareHandler {
  const csp = buildCsp(opts.personalCameraOrigins);
  const workerCsp = buildCsp(opts.personalCameraOrigins, { wasm: true });
  return async (c, next) => {
    await next();
    const h = c.res.headers;
    h.set('Content-Security-Policy', VISION_WORKER.test(c.req.path) ? workerCsp : csp);
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('X-Frame-Options', 'DENY');
    h.set('Referrer-Policy', 'no-referrer');
    h.set('Permissions-Policy', PERMISSIONS_POLICY);
    // Cross-origin isolation: our window shares no process or references
    // with other sites, and cross-origin loads arrive without credentials.
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'credentialless');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    h.set('X-Permitted-Cross-Domain-Policies', 'none');
    h.set('Origin-Agent-Cluster', '?1');
    h.set('X-DNS-Prefetch-Control', 'off');
    if (opts.hsts) h.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    h.delete('X-Powered-By');
    h.delete('Server');
  };
}

/** Read-only service: anything other than GET and HEAD is refused outright. */
export const readOnly: MiddlewareHandler = readOnlyExcept([]);

/**
 * Read-only, except for a short list of exact paths that accept a small JSON
 * POST from this site's own pages (push alert sign-up). Those must come from
 * the same origin, say so in both Origin and Fetch Metadata, and carry JSON.
 */
export function readOnlyExcept(postPaths: string[]): MiddlewareHandler {
  const allowed = new Set(postPaths);
  return async (c, next) => {
    const m = c.req.method;
    if (c.req.url.length > 2048) return c.json({ error: 'Request too long' }, 414);
    if (m === 'GET' || m === 'HEAD') return next();
    const path = new URL(c.req.url).pathname;
    if (m !== 'POST' || !allowed.has(path)) {
      return c.json({ error: 'Method not allowed' }, 405, { Allow: allowed.has(path) ? 'POST' : 'GET, HEAD' });
    }
    const origin = c.req.header('origin');
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    let sameOrigin = false;
    try {
      sameOrigin = origin !== undefined && new URL(origin).host === host;
    } catch {
      sameOrigin = false;
    }
    const site = c.req.header('sec-fetch-site');
    if (!sameOrigin || (site !== undefined && site !== 'same-origin')) {
      return c.json({ error: 'Only this site can do that' }, 403);
    }
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'Send JSON' }, 415);
    }
    const length = Number(c.req.header('content-length') ?? 'NaN');
    if (!Number.isFinite(length) || length > 4096) return c.json({ error: 'Request too large' }, 413);
    return next();
  };
}

/**
 * Only answer to the host names we were configured with. A DNS rebinding
 * attack points an attacker's domain at this server; the browser then sends
 * the attacker's name in Host, and this refuses it.
 */
export function hostGuard(allowed: string[]): MiddlewareHandler {
  const set = new Set(allowed);
  return async (c, next) => {
    if (!set.size) return next();
    const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (!set.has(host)) return c.json({ error: 'Unknown host' }, 421);
    return next();
  };
}

/**
 * Fetch metadata: the API is for this site's own page. Requests another
 * site triggers from a visitor's browser are refused before any work is done.
 */
export const sameSiteOnly: MiddlewareHandler = async (c, next) => {
  const site = c.req.header('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
    return c.json({ error: 'Cross-site requests are not allowed' }, 403);
  }
  return next();
};

/**
 * The address the rate limiter keys on. With no trusted proxies it is the
 * TCP peer and nothing a client sends can change it. With N trusted hops we
 * read the Nth address from the right of X-Forwarded-For, which is the one
 * the outermost proxy we control actually saw.
 */
export function clientAddress(
  socketAddress: string | undefined,
  forwardedFor: string | undefined,
  trustedHops: number,
): string {
  const socket = normaliseIp(socketAddress) ?? 'unknown';
  if (trustedHops <= 0 || !forwardedFor) return socket;
  const chain = forwardedFor
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-20);
  const candidate = chain[chain.length - trustedHops];
  return normaliseIp(candidate) ?? socket;
}

function normaliseIp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let v = value.trim();
  if (v.startsWith('::ffff:') && isIP(v.slice(7)) === 4) v = v.slice(7);
  if (!isIP(v)) return undefined;
  // Bucket IPv6 clients by /64 so one host cannot rotate through its prefix.
  if (isIP(v) === 6) {
    const parts = expandV6(v);
    return parts ? `${parts.slice(0, 4).join(':')}::/64` : v;
  }
  return v;
}

function expandV6(v: string): string[] | undefined {
  const [head, tail] = v.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  if (v.includes('::')) {
    const fill = 8 - h.length - t.length;
    if (fill < 0) return undefined;
    return [...h, ...Array(fill).fill('0'), ...t];
  }
  return h.length === 8 ? h : undefined;
}
