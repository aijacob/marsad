import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GeoEvent } from '../shared/types';
import { createApp } from '../server/app';
import {
  allowedEndpoint,
  b64u,
  checkVapid,
  decryptPayload,
  encryptPayload,
  generateVapidKeys,
  PushAlerts,
  PushStore,
  vapidAuthorization,
  worthPushing,
  type Deliver,
} from '../server/push';
import { SourceStore } from '../server/store';
import { parseTsunami } from '../server/sources/tsunami';
import {
  _forgetShips,
  aisText,
  barentsWatchCandidates,
  checkShip,
  digitrafficCandidates,
  mergeShips,
  shipKind,
  shipMmsi,
} from '../server/sources/ships';
import { corroborate } from '../server/validate';

const require = createRequire(import.meta.url);
const ece = require('http_ece') as {
  decrypt(buf: Buffer, opts: { version: string; privateKey: unknown; authSecret: Buffer }): Buffer;
};

// --- tsunami -------------------------------------------------------------------

const NOW = Date.parse('2026-12-09T00:00:00Z');

function atom(category: string, note: string, updated = '2026-12-08T22:21:59Z', extra = '') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#">
  <title>Tsunami Information Statement Number 1</title>
  <entry>
    <title>60 miles SE of Buldir I., Alaska</title><updated>${updated}</updated>
    <geo:lat>51.500</geo:lat>
    <geo:long>176.400</geo:long>
    <summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">
      <strong>Category:</strong> ${category}<br/><strong>Preliminary Magnitude: </strong>5.5(Mwp)<br/>
      <b>Note:</b> ${note}<br/><strong>Definition: </strong>Words.</div></summary>
    <link rel="related" title="CapXML document" href="https://www.tsunami.gov/events/PAAQ/2026/12/08/tpqz38/1/WEAK53/PAAQCAP.xml" type="application/cap+xml" />
    <link rel="alternate" title="Bulletin" href="https://www.tsunami.gov/events/PAAQ/2026/12/08/tpqz38/1/WEAK53/WEAK53.txt" type="application/xml" />
  </entry>${extra}
</feed>`;
}

describe('tsunami bulletins', () => {
  it('reads a no-threat statement as reassurance, not an alarm', () => {
    const { items, rejected } = parseTsunami(atom('Information', '* There is NO tsunami danger from this earthquake.'), 'NTWC', NOW);
    expect(rejected).toBe(0);
    expect(items).toHaveLength(1);
    const t = items[0];
    expect(t.title).toBe('No tsunami threat, M5.5');
    expect(t.severity).toBe(0);
    expect(t.layer).toBe('tsunami');
    expect(t.id).toBe('tsunami:PAAQ-20261208-tpqz38');
    expect(t.place).toBe('60 miles SE of Buldir I., Alaska');
    expect(t.link).toMatch(/^https:\/\/www\.tsunami\.gov\/.*\.txt$/);
    expect(t.verification).toBe('official');
  });

  it('rates warnings as severe and advisories as serious', () => {
    expect(parseTsunami(atom('Warning', 'Hazardous waves'), 'PTWC', NOW).items[0]).toMatchObject({ severity: 3, title: 'Tsunami warning, M5.5' });
    expect(parseTsunami(atom('Advisory', 'Strong currents'), 'PTWC', NOW).items[0].severity).toBe(2);
  });

  it('drops cancellations and lets old bulletins age out quietly', () => {
    expect(parseTsunami(atom('Cancellation', ''), 'NTWC', NOW).items).toHaveLength(0);
    const old = parseTsunami(atom('Warning', 'x', '2026-12-01T00:00:00Z'), 'NTWC', NOW);
    expect(old.items).toHaveLength(0);
    expect(old.rejected).toBe(0);
  });

  it('rejects bulletins from the future or with no position', () => {
    expect(parseTsunami(atom('Warning', 'x', '2026-12-10T00:00:00Z'), 'NTWC', NOW).rejected).toBe(1);
    const noPos = atom('Warning', 'x').replace('<geo:lat>51.500</geo:lat>', '<geo:lat>951</geo:lat>');
    expect(parseTsunami(noPos, 'NTWC', NOW).rejected).toBe(1);
  });

  it('refuses entity tricks', () => {
    expect(() => parseTsunami('<!DOCTYPE x [<!ENTITY a "b">]><feed/>', 'NTWC', NOW)).toThrow();
  });

  it('corroborates against a matching USGS solution', () => {
    const t = parseTsunami(atom('Warning', 'x'), 'NTWC', NOW).items[0];
    const quake: GeoEvent = {
      id: 'usgs:1',
      layer: 'earthquakes',
      kind: 'earthquake',
      title: 'M5.6',
      lat: 51.4,
      lon: 176.5,
      time: t.time - 10 * 60_000,
      severity: 1,
      magnitude: 5.6,
      source: 'usgs',
      verification: 'preliminary',
      verificationNote: 'Automatic',
    };
    const out = corroborate([quake], [], [], [t]);
    expect(out.tsunamis[0].verification).toBe('corroborated');
    expect(out.quakes[0].verification).toBe('corroborated');
  });
});

// --- ships ------------------------------------------------------------------------

describe('ships', () => {
  beforeEach(() => _forgetShips());
  const now = Date.parse('2026-12-09T12:00:00Z');
  const base = { mmsi: 230051080, lat: 59.92, lon: 22.41, sog: 12, cog: 90, heading: 91, nav: 0, type: 70, time: now - 60_000, network: 'digitraffic' as const };

  it('accepts only real ship identities', () => {
    expect(shipMmsi(230051080)).toBe('230051080');
    expect(shipMmsi(2300510)).toBeUndefined(); // too short
    expect(shipMmsi(111232511)).toBeUndefined(); // SAR aircraft
    expect(shipMmsi(992351000)).toBeUndefined(); // aid to navigation
    expect(shipMmsi(972000001)).toBeUndefined(); // man overboard beacon
  });

  it('maps AIS ship types and leaves private boats out', () => {
    expect(shipKind(70)).toBe('cargo');
    expect(shipKind(84)).toBe('tanker');
    expect(shipKind(60)).toBe('passenger');
    expect(shipKind(37)).toBe('pleasure');
    expect(checkShip({ ...base, type: 37 }, now)).toBe('skip');
    expect(checkShip({ ...base, type: 36 }, now)).toBe('skip');
  });

  it('cleans AIS text', () => {
    expect(aisText('OTELLO@@@@', 20)).toBe('OTELLO');
    expect(aisText('<b>X</b>', 20)).toBe('X');
  });

  it('rejects impossible reports', () => {
    expect(checkShip({ ...base, lat: 91 }, now)).toBe('reject'); // "not available"
    expect(checkShip({ ...base, lat: 0, lon: 0 }, now)).toBe('reject');
    expect(checkShip({ ...base, sog: 70 }, now)).toBe('reject');
    expect(checkShip({ ...base, time: now + 3600_000 }, now)).toBe('reject');
    expect(checkShip({ ...base, time: now - 2 * 3600_000 }, now)).toBe('skip');
    const s = checkShip({ ...base, sog: 102.3, heading: 511, cog: 360 }, now);
    expect(s).toMatchObject({ speedKt: undefined, heading: undefined, course: undefined });
  });

  it('rejects a fix that jumps further than a ship can move', () => {
    mergeShips([base], now);
    const jumped = { ...base, lat: 61.5, time: base.time + 60_000 };
    const r = mergeShips([jumped], now + 60_000);
    expect(r.items).toHaveLength(0);
    expect(r.rejected).toBe(1);
    const fine = { ...base, lat: 59.925, time: base.time + 60_000 };
    expect(mergeShips([fine], now + 60_000).items).toHaveLength(1);
  });

  it('keeps the newest report when two networks see the same ship', () => {
    const a = { ...base, time: now - 120_000, lat: 59.9 };
    const b = { ...base, time: now - 30_000, lat: 59.901, network: 'barentswatch' as const };
    const r = mergeShips([b, a], now);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].network).toBe('barentswatch');
  });

  it('reads both network formats', () => {
    const dt = digitrafficCandidates(
      {
        features: [
          {
            geometry: { coordinates: [22.41, 59.92] },
            properties: { mmsi: 230051080, sog: 0, cog: 275.9, navStat: 5, heading: 170, timestampExternal: now - 1000 },
          },
        ],
      },
      new Map([[230051080, { name: 'VIKING@@', type: 60, destination: 'HELSINKI' }]]),
    );
    expect(checkShip(dt[0], now)).toMatchObject({ name: 'VIKING', kind: 'passenger', status: 'Moored', destination: 'HELSINKI' });
    const bw = barentsWatchCandidates([
      { mmsi: 257111020, name: 'NORNE', latitude: 63.4, longitude: 10.4, speedOverGround: 9, shipType: 80, msgtime: new Date(now - 5000).toISOString() },
    ]);
    expect(checkShip(bw[0], now)).toMatchObject({ id: '257111020', kind: 'tanker', network: 'barentswatch' });
    expect(() => barentsWatchCandidates({})).toThrow();
  });
});

// --- push ---------------------------------------------------------------------------

function browserKeys() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return { ua, p256dh: b64u(ua.getPublicKey()), auth: b64u(randomBytes(16)) };
}

describe('push encryption', () => {
  it('round-trips through our own decoder', () => {
    const { ua, p256dh, auth } = browserKeys();
    const msg = encryptPayload(Buffer.from('{"title":"Tsunami warning"}'), p256dh, auth);
    expect(decryptPayload(msg, ua.getPrivateKey(), auth).toString()).toBe('{"title":"Tsunami warning"}');
  });

  it('is readable by an independent implementation (http_ece)', () => {
    const { ua, p256dh, auth } = browserKeys();
    const msg = encryptPayload(Buffer.from('hello from marsad'), p256dh, auth);
    const plain = ece.decrypt(msg, { version: 'aes128gcm', privateKey: ua, authSecret: Buffer.from(auth, 'base64url') });
    expect(plain.toString()).toBe('hello from marsad');
  });

  it('cannot be read with the wrong secret', () => {
    const { ua, p256dh, auth } = browserKeys();
    const msg = encryptPayload(Buffer.from('secret'), p256dh, auth);
    expect(() => decryptPayload(msg, ua.getPrivateKey(), b64u(randomBytes(16)))).toThrow();
  });

  it('signs VAPID tokens that verify', async () => {
    const keys = generateVapidKeys();
    const v = { ...keys, contact: 'mailto:ops@example.com' };
    expect(() => checkVapid(v)).not.toThrow();
    expect(() => checkVapid({ ...v, publicKey: generateVapidKeys().publicKey })).toThrow();
    const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', v);
    const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
    expect(m).toBeTruthy();
    const claims = JSON.parse(Buffer.from(m[2], 'base64url').toString());
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.sub).toBe('mailto:ops@example.com');
    const pub = Buffer.from(keys.publicKey, 'base64url');
    const key = await crypto.subtle.importKey('raw', pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Buffer.from(m[3], 'base64url'),
      Buffer.from(`${m[1]}.${m[2]}`),
    );
    expect(ok).toBe(true);
  });

  it('only delivers to known push services', () => {
    expect(allowedEndpoint('https://fcm.googleapis.com/fcm/send/x')).toBeTruthy();
    expect(allowedEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBeTruthy();
    expect(allowedEndpoint('https://web.push.apple.com/abc')).toBeTruthy();
    expect(allowedEndpoint('http://fcm.googleapis.com/x')).toBeNull();
    expect(allowedEndpoint('https://169.254.169.254/latest')).toBeNull();
    expect(allowedEndpoint('https://notify.windows.com.evil.example/x')).toBeNull();
    expect(allowedEndpoint('https://fcm.googleapis.com:8443/x')).toBeNull();
    expect(allowedEndpoint('https://user@fcm.googleapis.com/x')).toBeNull();
  });
});

describe('push store', () => {
  it('keeps subscriptions encrypted on disk and reloads them', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'marsad-'));
    const file = path.join(dir, 'subs.bin');
    const secret = generateVapidKeys().privateKey;
    const { p256dh, auth } = browserKeys();
    const endpoint = 'https://fcm.googleapis.com/fcm/send/secret-endpoint-123';
    const a = new PushStore(file, secret, 10);
    expect(await a.upsert({ endpoint, p256dh, auth, level: 'severe' })).toBe(true);
    expect(readFileSync(file).toString('latin1')).not.toContain('secret-endpoint-123');
    const b = new PushStore(file, secret, 10);
    await b.load();
    expect(b.size).toBe(1);
    // the wrong server secret cannot read it
    await expect(new PushStore(file, generateVapidKeys().privateKey, 10).load()).rejects.toThrow();
    // removal needs the subscription's own secret
    expect(await b.remove(endpoint, b64u(randomBytes(16)))).toBe(false);
    expect(await b.remove(endpoint, auth)).toBe(true);
    expect(b.size).toBe(0);
  });

  it('refuses new subscribers when full', async () => {
    const s = new PushStore(null, generateVapidKeys().privateKey, 1);
    const k = browserKeys();
    expect(await s.upsert({ endpoint: 'https://fcm.googleapis.com/a', p256dh: k.p256dh, auth: k.auth, level: 'severe' })).toBe(true);
    expect(await s.upsert({ endpoint: 'https://fcm.googleapis.com/b', p256dh: k.p256dh, auth: k.auth, level: 'severe' })).toBe(false);
  });
});

describe('push alerts', () => {
  const ev = (over: Partial<GeoEvent>): GeoEvent => ({
    id: 'gdacs:EQ1',
    layer: 'alerts',
    kind: 'earthquake',
    title: 'M7.4 earthquake',
    lat: 10,
    lon: 120,
    time: Date.now(),
    severity: 3,
    source: 'gdacs',
    verification: 'official',
    verificationNote: 'GDACS',
    ...over,
  });

  it('picks only confirmed, severe and recent events', () => {
    expect(worthPushing(ev({}))).toBe('severe');
    expect(worthPushing(ev({ verification: 'preliminary' }))).toBeNull();
    expect(worthPushing(ev({ severity: 2 }))).toBeNull();
    expect(worthPushing(ev({ time: Date.now() - 7 * 3600_000 }))).toBeNull();
    expect(worthPushing(ev({ layer: 'tsunami', severity: 2 }))).toBe('tsunami');
    expect(worthPushing(ev({ layer: 'tsunami', severity: 0 }))).toBeNull();
    expect(worthPushing(ev({ layer: 'weather' }))).toBeNull();
  });

  it('sends each event once, never replays the backlog, and drops dead subscriptions', async () => {
    const subs = new PushStore(null, generateVapidKeys().privateKey, 10);
    const a = browserKeys();
    const b = browserKeys();
    await subs.upsert({ endpoint: 'https://fcm.googleapis.com/severe', p256dh: a.p256dh, auth: a.auth, level: 'severe' });
    await subs.upsert({ endpoint: 'https://fcm.googleapis.com/tsunami', p256dh: b.p256dh, auth: b.auth, level: 'tsunami' });
    const sent: string[] = [];
    const deliver: Deliver = async (s, alert) => {
      sent.push(`${s.level}:${alert.id}`);
      return s.level === 'tsunami' && alert.id === 'gone-test' ? 'gone' : 'ok';
    };
    let list = [ev({ id: 'old', time: Date.now() - 60_000 })];
    const p = new PushAlerts(subs, deliver, () => list, Date.now() - 120_000);
    await p.tick();
    expect(sent).toEqual([]); // first pass only primes
    list = [...list, ev({ id: 'new' }), ev({ id: 'wave', layer: 'tsunami', severity: 3 })];
    await p.tick();
    expect(sent.sort()).toEqual(['severe:new', 'severe:wave', 'tsunami:wave']);
    await p.tick();
    expect(sent).toHaveLength(3);
    list = [...list, ev({ id: 'gone-test', layer: 'tsunami', severity: 3 })];
    await p.tick();
    expect(subs.size).toBe(1);
  });
});

describe('push routes', () => {
  const config = {
    TRUST_PROXY_HOPS: 0,
    HSTS: true,
    RATE_LIMIT_API: 1000,
    RATE_LIMIT_IMAGES: 1000,
    RATE_LIMIT_AIRCRAFT: 1000,
    RATE_LIMIT_PUSH: 1000,
    LOG_REQUESTS: false,
    ALLOWED_HOSTS: [] as string[],
    PERSONAL_CAMERA_ORIGINS: [] as string[],
  };
  function withPush() {
    const keys = generateVapidKeys();
    const subs = new PushStore(null, keys.privateKey, 10);
    const delivered: string[] = [];
    const app = createApp({
      config,
      store: new SourceStore(),
      push: { subs, vapid: { ...keys, contact: 'mailto:a@b.c' }, deliver: async (s) => (delivered.push(s.id), 'ok') },
    });
    return { app, subs, delivered };
  }
  const k = browserKeys();
  const body = JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/x1', keys: { p256dh: k.p256dh, auth: k.auth }, level: 'severe' });
  const post = (p: string, b: string, headers: Record<string, string> = {}) =>
    new Request(`http://marsad.test${p}`, {
      method: 'POST',
      body: b,
      headers: {
        host: 'marsad.test',
        origin: 'http://marsad.test',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(b)),
        ...headers,
      },
    });

  it('subscribes, tests and unsubscribes from the same origin', async () => {
    const { app, subs, delivered } = withPush();
    expect((await app.request(post('/api/push/subscribe', body))).status).toBe(201);
    expect(subs.size).toBe(1);
    expect((await app.request(post('/api/push/test', body))).status).toBe(200);
    expect(delivered).toHaveLength(1);
    expect((await app.request(post('/api/push/unsubscribe', body))).status).toBe(204);
    expect(subs.size).toBe(0);
    const cfg = await (await app.request('/api/config')).json();
    expect(typeof cfg.push).toBe('string');
  });

  it('refuses other sites, other content and bad keys', async () => {
    const { app, subs } = withPush();
    expect((await app.request(post('/api/push/subscribe', body, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await app.request(post('/api/push/subscribe', body, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await app.request(post('/api/push/subscribe', body, { 'content-type': 'text/plain' }))).status).toBe(415);
    const ssrf = body.replace('https://fcm.googleapis.com/fcm/send/x1', 'https://10.0.0.1/x');
    expect((await app.request(post('/api/push/subscribe', ssrf))).status).toBe(400);
    const badKey = JSON.stringify({ endpoint: 'https://fcm.googleapis.com/a', keys: { p256dh: b64u(Buffer.alloc(65, 4)), auth: k.auth }, level: 'severe' });
    expect((await app.request(post('/api/push/subscribe', badKey))).status).toBe(400);
    const extra = JSON.stringify({ ...JSON.parse(body), admin: true });
    expect((await app.request(post('/api/push/subscribe', extra))).status).toBe(400);
    expect((await app.request(post('/api/layers/earthquakes', body))).status).toBe(405);
    expect(subs.size).toBe(0);
  });

  it('stays fully read-only when push is not configured', async () => {
    const app = createApp({ config, store: new SourceStore() });
    expect((await app.request(post('/api/push/subscribe', body))).status).toBe(405);
    expect((await (await app.request('/api/config')).json()).push).toBeNull();
  });
});

// --- news -------------------------------------------------------------------------

import { deflateRawSync } from 'node:zlib';
import { articleUrl, decodeEntities, latestFile, parseGkg, primaryLocation, topicOf } from '../server/sources/news';
import { unzipSingle } from '../server/unzip';

function gkgLine(over: Partial<Record<number, string>> = {}): string {
  const f = Array.from({ length: 27 }, () => '');
  f[0] = '20261210044500-1';
  f[1] = '20261210044500';
  f[2] = '1';
  f[3] = 'example-news.com';
  f[4] = 'https://example-news.com/world/flood-in-dhaka';
  f[7] = 'NATURAL_DISASTER;NATURAL_DISASTER_FLOODS;';
  f[10] = '1#Bangladesh#BG#BG##24#90#BG#10;4#Dhaka, Dhaka, Bangladesh#BG#BG81#12345#23.7231#90.4086#-2353519#40';
  f[26] = '<PAGE_TITLE>Floods hit Dhaka &amp; nearby districts</PAGE_TITLE>';
  for (const [k, v] of Object.entries(over)) f[Number(k)] = v!;
  return f.join('\t');
}

describe('world news', () => {
  const now = Date.parse('2026-12-10T05:00:00Z');

  it('reads a GDELT record into a located, labelled headline', () => {
    const { items, rejected } = parseGkg(gkgLine(), now);
    expect(rejected).toBe(0);
    expect(items[0]).toMatchObject({
      title: 'Floods hit Dhaka & nearby districts',
      domain: 'example-news.com',
      lang: 'eng',
      topic: 'disaster',
      precision: 'city',
      lat: 23.7231,
      lon: 90.4086,
    });
  });

  it('prefers the first city over a country centroid', () => {
    expect(primaryLocation('1#Bangladesh#BG#BG##24#90#BG#5;4#Dhaka#BG#BG81#1#23.7#90.4#-1#40;4#Chittagong#BG#BG84#1#22.3#91.8#-2#20')?.name).toBe('Chittagong');
    expect(primaryLocation('1#Bangladesh#BG#BG##24#90#BG#5')?.type).toBe(1);
    expect(primaryLocation('4#Nowhere#XX#XX#1#0#0#-1#5')).toBeNull();
  });

  it('keeps the original language for translated outlets', () => {
    const line = gkgLine({ 25: 'srclc:ara;eng:GT-ARA 1.0', 26: '<PAGE_TITLE>فيضانات في دكا</PAGE_TITLE>' });
    const { items } = parseGkg(line, now, true);
    expect(items[0]).toMatchObject({ lang: 'ara', title: 'فيضانات في دكا' });
  });

  it('drops broken records and unsafe links, never edits a headline', () => {
    expect(parseGkg(gkgLine({ 4: 'javascript:alert(1)' }), now).items).toHaveLength(0);
    expect(parseGkg(gkgLine({ 4: 'http://127.0.0.1/admin' }), now).items).toHaveLength(0);
    expect(parseGkg(gkgLine({ 1: '20261212000000' }), now).items).toHaveLength(0);
    expect(parseGkg(gkgLine({ 26: '' }), now).items).toHaveLength(0);
    expect(parseGkg('too\tfew\tfields', now).rejected).toBe(1);
    const tagged = parseGkg(gkgLine({ 26: '<PAGE_TITLE>&lt;script&gt;alert(1)&lt;/script&gt; Minister resigns over budget</PAGE_TITLE>' }), now).items[0];
    expect(tagged.title).not.toContain('<');
    expect(tagged.title).toContain('Minister resigns over budget');
  });

  it('sorts stories into topics from GDELT themes', () => {
    expect(topicOf('ARMEDCONFLICT;KILL')).toBe('conflict');
    expect(topicOf('PROTEST;')).toBe('protest');
    expect(topicOf('ECON_INFLATION')).toBe('economy');
    expect(topicOf('MANMADE_DISASTER_IMPLIED')).toBe('other');
    expect(topicOf('')).toBe('other');
  });

  it('decodes entities and checks links', () => {
    expect(decodeEntities('A &amp; B &#8211; C &#x27;d&#x27;')).toBe("A & B – C 'd'");
    expect(articleUrl('https://news.example.org/a')).toBeTruthy();
    expect(articleUrl('https://user:pw@news.example.org/a')).toBeNull();
    expect(articleUrl('file:///etc/passwd')).toBeNull();
    expect(articleUrl('http://news.example.org:80/a?b=1')?.href).toBe('https://news.example.org/a?b=1');
  });

  it('reads the update listing and only GDELT file names', () => {
    const listing = '2696656 e8047a6b3544935112da37d715530666 http://data.gdeltproject.org/gdeltv2/20261210044500.gkg.csv.zip\n1 aa http://evil.example/x.zip';
    expect(latestFile(listing, 'gkg')).toMatchObject({ stamp: '20261210044500', url: 'https://data.gdeltproject.org/gdeltv2/20261210044500.gkg.csv.zip' });
    expect(latestFile('1 e8047a6b3544935112da37d715530666 http://evil.example/gdeltv2/20261210044500.gkg.csv.zip', 'gkg')).toBeNull();
  });

  it('unzips one file and refuses oversized archives', () => {
    const body = Buffer.from('hello gdelt');
    const data = deflateRawSync(body);
    const name = Buffer.from('a.csv');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(body.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(0, 42);
    const cdOffset = 30 + name.length + data.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cd.length + name.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    const zip = Buffer.concat([local, name, data, cd, name, eocd]);
    expect(unzipSingle(zip, 1000).toString()).toBe('hello gdelt');
    expect(() => unzipSingle(zip, 5)).toThrow();
    expect(() => unzipSingle(Buffer.from('not a zip at all, just text....'), 1000)).toThrow();
  });
});
