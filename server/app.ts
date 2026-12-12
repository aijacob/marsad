import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { compress } from 'hono/compress';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import type { GeoEvent, Health, SourceId } from '../shared/types.js';
import type { Config } from './config.js';
import { RateLimiter, type Limit } from './ratelimit.js';
import { clientAddress, hostGuard, readOnlyExcept, sameSiteOnly, securityHeaders } from './security.js';
import { NO_AUDIT, type Audit } from './audit.js';
import { allowedEndpoint, alertFor, subscriptionId, validAuth, validClientKey, type Deliver, type PushStore, type Vapid } from './push.js';
import type { SourceStore } from './store.js';
import { aircraftInBox } from './sources/aircraft.js';
import { cameraImage, cameraRecord, camerasWithKeys, hasCamera, isCameraId, stillType, visitorSourceIds } from './sources/cameras.js';
import { WINDY_KEY, webcamsInBox } from './sources/windy.js';
import { LiveBusy, livePlaylist, liveSegment, isSegmentName } from './live.js';
import { currentImage, GeoBusy, geoTile, tileInBand } from './geotiles.js';
import { UpstreamError } from './upstream.js';
import { corroborate } from './validate.js';

const LAYERS: Record<string, SourceId> = {
  earthquakes: 'usgs',
  tsunami: 'tsunami',
  events: 'eonet',
  alerts: 'gdacs',
  weather: 'nws',
  cameras: 'cams',
  satellites: 'sats',
  aurora: 'aurora',
  radar: 'radar',
  space: 'swpc',
  ships: 'ais',
  news: 'news',
  live: 'geo',
};

const BoxQuery = z
  .object({
    w: z.coerce.number().min(-180).max(180),
    s: z.coerce.number().min(-90).max(90),
    e: z.coerce.number().min(-180).max(180),
    n: z.coerce.number().min(-90).max(90),
  })
  .strict()
  .refine((b) => b.e > b.w && b.n > b.s, 'box is inverted')
  .refine((b) => b.e - b.w <= 40 && b.n - b.s <= 30, 'box is too large, zoom in');

export interface AppOptions {
  config: Pick<
    Config,
    | 'TRUST_PROXY_HOPS'
    | 'HSTS'
    | 'RATE_LIMIT_API'
    | 'RATE_LIMIT_IMAGES'
    | 'RATE_LIMIT_AIRCRAFT'
    | 'RATE_LIMIT_LIVE'
    | 'LOG_REQUESTS'
    | 'ALLOWED_HOSTS'
    | 'PERSONAL_CAMERA_ORIGINS'
  > &
    Partial<Pick<Config, 'RATE_LIMIT_PUSH'>>;
  store: SourceStore;
  /** folder with the built client; omit to serve the API only */
  staticRoot?: string;
  /** push alerts, when the operator configured VAPID keys */
  push?: { subs: PushStore; vapid: Vapid; deliver: Deliver } | null;
  /** the encrypted audit log; nothing is recorded without it */
  audit?: Audit;
}

const PUSH_PATHS = ['/api/push/subscribe', '/api/push/unsubscribe', '/api/push/test'];

const PushBody = z
  .object({
    endpoint: z.string().min(12).max(1024),
    keys: z.object({ p256dh: z.string().max(100), auth: z.string().max(32) }).strict(),
    level: z.enum(['severe', 'tsunami']).optional(),
  })
  .strict();

type Checked = { quakes: GeoEvent[]; alerts: GeoEvent[]; events: GeoEvent[]; tsunamis: GeoEvent[] };

/** Cross-checked hazard lists, rebuilt only when one of the inputs changes. */
export function hazardCache(store: SourceStore): () => Checked {
  let checked: (Checked & { key: string }) | null = null;
  return () => {
    const key = ['usgs', 'gdacs', 'eonet', 'tsunami'].map((id) => store.health(id as SourceId).updatedAt).join('|');
    if (!checked || checked.key !== key) {
      checked = {
        key,
        ...corroborate(store.items('usgs'), store.items('gdacs'), store.items('eonet'), store.items('tsunami')),
      };
    }
    return checked;
  };
}

export function createApp({ config, store, staticRoot, push = null, audit = NO_AUDIT }: AppOptions) {
  const app = new Hono();
  const limiter = new RateLimiter();

  const who = (c: Context): string => {
    let socket: string | undefined;
    try {
      socket = getConnInfo(c).remote.address;
    } catch {
      socket = undefined;
    }
    return clientAddress(socket, c.req.header('x-forwarded-for'), config.TRUST_PROXY_HOPS);
  };

  const limit = (name: string, perMinute: number): MiddlewareHandler => {
    const rule: Limit = { limit: perMinute, windowMs: 60_000 };
    return async (c, next) => {
      const wait = limiter.take(`${name}|${who(c)}`, rule);
      if (wait > 0) {
        audit.count(`ratelimit.${name}`);
        return c.json({ error: 'Too many requests, slow down a little' }, 429, {
          'Retry-After': String(wait),
          'Cache-Control': 'no-store',
        });
      }
      return next();
    };
  };

  const hazards = hazardCache(store);

  if (config.LOG_REQUESTS) {
    // Path, status and timing only. No addresses, no query strings, no headers.
    app.use('*', async (c, next) => {
      const start = performance.now();
      await next();
      if (c.req.path.startsWith('/assets/')) return;
      const ms = (performance.now() - start).toFixed(0);
      console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${ms}ms`);
    });
  }

  // Refusals, counted for the audit log. Never who, only how many.
  app.use('*', async (c, next) => {
    await next();
    const st = c.res.status;
    if (st === 421) audit.count('refused.host');
    else if (st === 403) audit.count('refused.cross-site');
    else if (st === 405) audit.count('refused.method');
    else if (st === 413) audit.count('refused.too-large');
  });

  app.use('*', securityHeaders({ hsts: config.HSTS, personalCameraOrigins: config.PERSONAL_CAMERA_ORIGINS }));
  app.use('*', hostGuard(config.ALLOWED_HOSTS));
  app.use('*', readOnlyExcept(push ? PUSH_PATHS : []));
  // Responses hold only public data, so compression leaks nothing (no
  // BREACH-style secret to recover). Images are already compressed.
  app.use('*', compress({ threshold: 1024 }));

  // --- API ------------------------------------------------------------------

  app.use('/api/*', sameSiteOnly);
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  app.get('/api/health', limit('api', config.RATE_LIMIT_API), (c) => {
    const sources = store.allHealth();
    const polled = sources.filter((s) => s.id !== 'adsb');
    const down = polled.filter((s) => s.state === 'down' || s.state === 'waiting').length;
    const healthy = polled.filter((s) => s.state === 'live').length;
    const status: Health['status'] =
      healthy === polled.length ? 'ok' : down === polled.length ? 'down' : 'degraded';
    const body: Health = { status, time: Date.now(), sources };
    return c.json(body, status === 'down' ? 503 : 200);
  });

  app.get('/api/config', limit('api', config.RATE_LIMIT_API), (c) =>
    c.json(
      {
        personalCameraOrigins: config.PERSONAL_CAMERA_ORIGINS,
        radar: store.has('radar'),
        ships: store.has('ais'),
        news: store.has('news'),
        webcams: store.has('windy'),
        // Sources a visitor can unlock with their own API keys, kept in their browser.
        ownKeys: ['windy', ...visitorSourceIds],
        push: push ? push.vapid.publicKey : null,
      },
      200,
      { 'Cache-Control': 'public, max-age=300' },
    ),
  );

  app.get('/api/layers/:layer', limit('api', config.RATE_LIMIT_API), (c) => {
    const id = LAYERS[c.req.param('layer')];
    if (!id || !store.has(id)) return c.json({ error: 'Unknown layer' }, 404);
    let items: unknown[] = store.items(id);
    if (id === 'usgs') items = hazards().quakes;
    if (id === 'gdacs') items = hazards().alerts;
    if (id === 'eonet') items = hazards().events;
    if (id === 'tsunami') items = hazards().tsunamis;
    return c.json({ source: store.health(id), items }, 200, { 'Cache-Control': 'public, max-age=15' });
  });

  app.get('/api/aircraft', limit('aircraft', config.RATE_LIMIT_AIRCRAFT), async (c) => {
    const q = BoxQuery.safeParse(c.req.query());
    if (!q.success) {
      return c.json({ error: q.error.issues[0]?.message ?? 'Invalid box' }, 400);
    }
    const { w, s, e, n } = q.data;
    try {
      const { items, partial } = await aircraftInBox(w, s, e, n);
      store.report('adsb', true, items.length);
      return c.json({ source: store.health('adsb'), items, partial }, 200, { 'Cache-Control': 'private, no-store' });
    } catch (err) {
      const message = err instanceof UpstreamError ? err.message : 'refresh failed';
      store.report('adsb', false, 0, message);
      return c.json({ error: 'Aircraft data is unavailable right now', source: store.health('adsb') }, 502);
    }
  });

  // Windy webcams in a map area: small boxes only, so a few requests cover it.
  // A visitor's own Windy key comes in a header, is used only for their own
  // request, and is never stored or logged.
  app.get('/api/webcams', limit('aircraft', config.RATE_LIMIT_AIRCRAFT), async (c) => {
    const own = c.req.header('x-windy-key');
    if (own !== undefined && !WINDY_KEY.test(own)) return c.json({ error: 'That Windy key does not look right' }, 400);
    const shared = store.has('windy');
    if (!own && !shared) return c.json({ error: 'Add your own Windy key in Settings to see webcams' }, 404);
    const q = BoxQuery.safeParse(c.req.query());
    if (!q.success) return c.json({ error: q.error.issues[0]?.message ?? 'Invalid box' }, 400);
    const { w, s, e, n } = q.data;
    if (e - w > 12 || n - s > 9) return c.json({ error: 'box is too large, zoom in' }, 400);
    try {
      const { items, partial } = await webcamsInBox(w, s, e, n, own);
      // Only the shared key's results count towards this server's health.
      if (!own && shared) store.report('windy', true, items.length);
      return c.json({ source: shared && !own ? store.health('windy') : undefined, items, partial }, 200, { 'Cache-Control': 'private, no-store' });
    } catch (err) {
      const message = err instanceof UpstreamError ? err.message : 'refresh failed';
      if (!own && shared) store.report('windy', false, 0, message);
      return c.json({ error: own ? 'Windy refused your key or is not answering' : 'Webcams are unavailable right now' }, 502);
    }
  });

  // Road cameras a visitor unlocks with their own keys (511 services,
  // QLDTraffic). Keys come in x-camera-key-<source> headers and are used only
  // for this request; the answer is private to this visitor.
  app.get('/api/cameras/own', limit('aircraft', config.RATE_LIMIT_AIRCRAFT), async (c) => {
    const keys: Record<string, string> = {};
    for (const source of visitorSourceIds) {
      const v = c.req.header(`x-camera-key-${source}`);
      if (v !== undefined) keys[source] = v.slice(0, 200);
    }
    if (!Object.keys(keys).length) return c.json({ items: [], errors: {} }, 200, { 'Cache-Control': 'private, no-store' });
    const r = await camerasWithKeys(keys);
    return c.json(r, 200, { 'Cache-Control': 'private, no-store' });
  });

  app.get('/api/cameras/:file', limit('images', config.RATE_LIMIT_IMAGES), async (c) => {
    const file = c.req.param('file');
    const id = file.endsWith('.jpg') ? file.slice(0, -4) : '';
    if (!isCameraId(id) || !hasCamera(id)) return c.json({ error: 'Unknown camera' }, 404);
    try {
      const bytes = await cameraImage(id);
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': stillType(bytes) ?? 'image/jpeg',
        'Content-Disposition': 'inline',
        // What you looked at stays out of disk caches.
        'Cache-Control': 'private, no-store',
      });
    } catch {
      return c.json({ error: 'This camera is not answering right now' }, 502);
    }
  });

  // Live video: a playlist this server rewrote, and segments named in it.
  const liveLimit = limit('live', config.RATE_LIMIT_LIVE ?? 150);
  app.get('/api/cameras/:id/live.m3u8', liveLimit, async (c) => {
    const id = c.req.param('id');
    if (!isCameraId(id) || !cameraRecord(id)?.streamUrl) return c.json({ error: 'This camera has no live video' }, 404);
    try {
      const text = await livePlaylist(id);
      return c.body(text, 200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'private, no-store' });
    } catch (err) {
      if (err instanceof LiveBusy) return c.json({ error: 'Too many live cameras are playing right now, try again shortly' }, 503, { 'Retry-After': '30' });
      return c.json({ error: 'The live video is not answering right now' }, 502);
    }
  });

  app.get('/api/cameras/:id/seg/:file', liveLimit, async (c) => {
    const id = c.req.param('id');
    const file = c.req.param('file');
    if (!isCameraId(id) || !isSegmentName(file)) return c.json({ error: 'Not found' }, 404);
    try {
      const bytes = await liveSegment(id, file);
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'private, no-store' });
    } catch (err) {
      if (err instanceof UpstreamError && err.kind === 'blocked') return c.json({ error: 'Not found' }, 404);
      return c.json({ error: 'The live video is not answering right now' }, 502);
    }
  });

  // Meteosat tiles for the live satellite layer, cached here (see geotiles.ts).
  app.get('/api/geo/:sat/:time/:z/:x/:file', limit('geo', Math.max(300, config.RATE_LIMIT_IMAGES * 3)), async (c) => {
    const { sat, time, z, x, file } = c.req.param();
    const ints = [z, x, file.endsWith('.png') ? file.slice(0, -4) : ''];
    if (!/^[a-z-]{3,12}$/.test(sat) || !/^[0-9]{8}T[0-9]{4}Z$/.test(time) || !ints.every((v) => /^[0-9]{1,3}$/.test(v))) {
      return c.json({ error: 'Not found' }, 404);
    }
    const [zi, xi, yi] = ints.map(Number);
    const img = currentImage(sat, time);
    if (!img || !tileInBand(img, zi, xi, yi)) return c.json({ error: 'Not found' }, 404);
    try {
      const bytes = await geoTile(img, zi, xi, yi);
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600, immutable' });
    } catch (err) {
      if (err instanceof GeoBusy) return c.json({ error: 'Busy, try again shortly' }, 503, { 'Retry-After': '5' });
      return c.json({ error: 'The satellite picture is not answering right now' }, 502);
    }
  });

  if (push) {
    const pushLimit = limit('push', config.RATE_LIMIT_PUSH ?? 12);
    const readBody = async (c: Context) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return null;
      }
      const parsed = PushBody.safeParse(raw);
      if (!parsed.success) return null;
      const b = parsed.data;
      if (!allowedEndpoint(b.endpoint) || !validAuth(b.keys.auth) || !validClientKey(b.keys.p256dh)) return null;
      return b;
    };

    app.post('/api/push/subscribe', pushLimit, async (c) => {
      const b = await readBody(c);
      if (!b || !b.level) return c.json({ error: 'That is not a push subscription this server accepts' }, 400);
      const ok = await push.subs.upsert({ endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, level: b.level });
      if (!ok) {
        audit.record('push.full', `${push.subs.size}`);
        return c.json({ error: 'This server has reached its limit of alert subscribers' }, 507);
      }
      audit.record('push.subscribe', `${b.level} · ${push.subs.size} subscribed`);
      return c.json({ ok: true }, 201);
    });

    app.post('/api/push/unsubscribe', pushLimit, async (c) => {
      const b = await readBody(c);
      if (!b) return c.json({ error: 'That is not a push subscription this server accepts' }, 400);
      if (await push.subs.remove(b.endpoint, b.keys.auth)) audit.record('push.unsubscribe', `${push.subs.size} subscribed`);
      // Same answer either way, so nobody can probe who is subscribed.
      return c.body(null, 204);
    });

    app.post('/api/push/test', pushLimit, async (c) => {
      const b = await readBody(c);
      if (!b) return c.json({ error: 'That is not a push subscription this server accepts' }, 400);
      const s = push.subs.get(subscriptionId(b.endpoint));
      if (!s || s.auth !== b.keys.auth) return c.json({ error: 'Turn alerts on first' }, 404);
      const result = await push.deliver(s, {
        ...alertFor({
          id: `test:${Date.now()}`,
          layer: 'alerts',
          kind: 'other',
          title: 'Test alert from Marsad',
          lat: 0,
          lon: 0,
          time: Date.now(),
          severity: 0,
          source: 'gdacs',
          verification: 'official',
          verificationNote: 'Alerts are working on this device',
        }),
        body: 'Alerts are working on this device.',
      });
      if (result === 'gone') await push.subs.drop(s.id);
      audit.record('push.test', result);
      return result === 'ok' ? c.json({ ok: true }) : c.json({ error: 'The push service did not accept it' }, 502);
    });
  }

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  // --- client -----------------------------------------------------------------

  if (staticRoot) {
    app.use(
      '/assets/*',
      serveStatic({
        root: staticRoot,
        onFound: (_path, c) => {
          c.header('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.use(
      '*',
      serveStatic({
        root: staticRoot,
        onFound: (path, c) => {
          c.header('Cache-Control', path.includes('/geo/') || path.includes('/models/') ? 'public, max-age=86400' : 'no-cache');
        },
      }),
    );
    // Single-page app: unknown paths get the shell, which reads state from the URL.
    app.get(
      '*',
      serveStatic({
        root: staticRoot,
        path: 'index.html',
        onFound: (_path, c) => {
          c.header('Cache-Control', 'no-cache');
        },
      }),
    );
  }

  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  app.onError((err, c) => {
    console.error('unhandled error', err);
    audit.record('server.error', `${c.req.method} ${c.req.path.slice(0, 80)} · ${err.message.slice(0, 200)}`);
    return c.json({ error: 'Something went wrong on our side' }, 500);
  });

  return app;
}
