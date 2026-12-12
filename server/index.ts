import { createAdaptorServer } from '@hono/node-server';
import { readFileSync, existsSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createApp, hazardCache } from './app.js';
import { checkVapid, makeDeliver, PushAlerts, PushStore } from './push.js';
import type { GeoEvent } from '../shared/types.js';
import { loadConfig } from './config.js';
import { createStore } from './sources/index.js';
import { setTflKey } from './sources/cameras.js';
import { setBarentsWatch } from './sources/ships.js';
import { setWindyKey } from './sources/windy.js';
import { setCameraKeys } from './sources/cameras-more.js';
import { setFfmpeg } from './live.js';
import { AuditLog, auditKeys, auditSecret, NO_AUDIT, type Audit } from './audit.js';

const config = loadConfig();
const store = createStore({ radar: config.ENABLE_RAINVIEWER, ships: config.ENABLE_SHIPS, news: config.ENABLE_NEWS, webcams: Boolean(config.WINDY_WEBCAMS_KEY) });
setWindyKey(config.WINDY_WEBCAMS_KEY);
setCameraKeys({ ontario: config.ONTARIO511_KEY, alberta: config.ALBERTA511_KEY, alaska: config.ALASKA511_KEY, idaho: config.IDAHO511_KEY, queensland: config.QLDTRAFFIC_KEY });
setFfmpeg(config.FFMPEG_PATH);

// The encrypted audit log, on the data volume next to the push store.
let auditLog: AuditLog | null = null;
let audit: Audit = NO_AUDIT;
if (config.AUDIT_LOG) {
  try {
    const { secret, created } = await auditSecret(config.MARSAD_SECRET, path.resolve(config.SERVER_KEY_FILE));
    auditLog = new AuditLog(path.resolve(config.AUDIT_LOG_FILE), auditKeys(secret), {
      maxBytes: config.AUDIT_LOG_MAX_MB * 1024 * 1024,
      keep: config.AUDIT_LOG_KEEP,
    });
    secret.fill(0);
    await auditLog.open();
    const log = auditLog;
    audit = { record: (k, d) => void log.record(k, d), count: (k) => log.count(k) };
    if (created) audit.record('audit.key.created', 'MARSAD_SECRET is not set, so a random key was saved on the data volume');
    console.log(`audit log on (${config.MARSAD_SECRET ? 'keyed by MARSAD_SECRET' : `keyed by ${config.SERVER_KEY_FILE}`})`);
  } catch (err) {
    console.error('audit: could not start, carrying on without it:', (err as Error).message);
  }
}
store.onChange = (id, ok, error) => audit.record(ok ? 'source.up' : 'source.down', ok ? id : `${id} · ${error ?? ''}`);
setTflKey(config.TFL_APP_KEY);
setBarentsWatch(config.BARENTSWATCH_CLIENT_ID, config.BARENTSWATCH_CLIENT_SECRET);

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '../client');
const staticRoot =
  config.NODE_ENV === 'production' && existsSync(path.join(clientDir, 'index.html'))
    ? path.relative(process.cwd(), clientDir) || '.'
    : undefined;

// Push alerts are optional and only start with a complete, matching key pair.
let push: Parameters<typeof createApp>[0]['push'] = null;
let pushTimer: NodeJS.Timeout | undefined;
if (config.PUSH_VAPID_PUBLIC_KEY && config.PUSH_VAPID_PRIVATE_KEY && config.PUSH_CONTACT) {
  const vapid = {
    publicKey: config.PUSH_VAPID_PUBLIC_KEY,
    privateKey: config.PUSH_VAPID_PRIVATE_KEY,
    contact: config.PUSH_CONTACT,
  };
  checkVapid(vapid);
  const subs = new PushStore(
    path.resolve(config.PUSH_STORE_FILE),
    vapid.privateKey,
    config.PUSH_MAX_SUBSCRIPTIONS,
    config.MARSAD_SECRET ? Buffer.from(config.MARSAD_SECRET, 'utf8') : null,
  );
  await subs.load();
  if (subs.migrated) audit.record('push.store.migrated', 'rewritten with AES-256-GCM + ChaCha20-Poly1305 + HMAC-SHA-512');
  const deliver = makeDeliver(vapid);
  push = { subs, vapid, deliver };
  const hazards = hazardCache(store);
  const alerts = new PushAlerts(subs, deliver, () => {
    const h = hazards();
    return [...h.quakes, ...h.alerts, ...h.events, ...h.tsunamis, ...store.items<GeoEvent>('nws')];
  });
  alerts.onSent = (title, ok, gone, failed) => audit.record('push.alert', `${title.slice(0, 120)} · ${ok} delivered, ${gone} gone, ${failed} failed`);
  // Wait for the first full round of feeds before priming what counts as new.
  setTimeout(() => {
    pushTimer = setInterval(() => {
      alerts.tick().catch((err: unknown) => {
        console.error('push: tick failed:', (err as Error).message);
        audit.record('push.error', (err as Error).message);
      });
    }, 30_000);
    pushTimer.unref();
  }, 90_000).unref();
  console.log(`push alerts on, ${subs.size} subscriber(s)`);
}

const tls = Boolean(config.TLS_CERT_FILE && config.TLS_KEY_FILE);
const app = createApp({ config: { ...config, HSTS: config.HSTS || tls }, store, staticRoot, push, audit });

// With a certificate configured, serve HTTPS only. TLS 1.3 by default; 1.2
// can be allowed for old clients, and then only with forward-secret AEAD
// cipher suites.
const server = tls
  ? createAdaptorServer({
      fetch: app.fetch,
      hostname: config.HOST,
      createServer: createHttpsServer,
      serverOptions: {
        cert: readFileSync(config.TLS_CERT_FILE!),
        key: readFileSync(config.TLS_KEY_FILE!),
        minVersion: config.TLS_MIN_VERSION,
        ciphers: [
          'TLS_AES_256_GCM_SHA384',
          'TLS_CHACHA20_POLY1305_SHA256',
          'TLS_AES_128_GCM_SHA256',
          'ECDHE-ECDSA-AES256-GCM-SHA384',
          'ECDHE-RSA-AES256-GCM-SHA384',
          'ECDHE-ECDSA-CHACHA20-POLY1305',
          'ECDHE-RSA-CHACHA20-POLY1305',
        ].join(':'),
        honorCipherOrder: true,
        ecdhCurve: 'X25519:P-256:P-384',
        sessionTimeout: 300,
      },
    })
  : createAdaptorServer({ fetch: app.fetch, hostname: config.HOST });

// Slow-client protection: headers must arrive quickly, whole requests too,
// and idle keep-alive sockets are closed.
const http = server as import('node:http').Server;
http.headersTimeout = 10_000;
http.requestTimeout = 20_000;
http.keepAliveTimeout = 5_000;
http.maxHeadersCount = 60;
http.maxRequestsPerSocket = 1_000;

server.listen(config.PORT, config.HOST, () => {
  console.log(`marsad listening on ${tls ? 'https' : 'http'}://${config.HOST}:${config.PORT}`);
  if (!tls) console.log('no certificate configured: put a TLS-terminating proxy in front, or set TLS_CERT_FILE and TLS_KEY_FILE');
  if (!staticRoot) console.log('serving the API only; run the client with `npm run dev`');
  audit.record(
    'server.start',
    [
      `node ${process.versions.node}`,
      tls ? `https ${config.TLS_MIN_VERSION}+` : 'http behind a proxy',
      push ? `push on (${push.subs.size} subscribed)` : 'push off',
      config.ALLOWED_HOSTS.length ? `hosts ${config.ALLOWED_HOSTS.join(' ')}` : 'any host',
      config.MARSAD_SECRET ? 'MARSAD_SECRET set' : 'no MARSAD_SECRET',
    ].join(' · '),
  );
});

if (config.POLL) store.start();

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, shutting down`);
  store.stop();
  if (pushTimer) clearInterval(pushTimer);
  const flushed = auditLog ? auditLog.close({ k: 'server.stop', d: signal }) : Promise.resolve();
  server.close(() => void flushed.finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
