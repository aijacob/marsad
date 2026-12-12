import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openBuffer, sealBuffer, serverKeys } from '../server/seal';
import { AuditLog, auditKeys, auditSecret, readAudit, readAuditText } from '../server/audit';
import { b64u, generateVapidKeys, PushStore, unb64u } from '../server/push';
import { loadConfig } from '../server/config';
import { SourceStore } from '../server/store';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'marsad-fk-'));

function browserKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(randomBytes(16)) };
}

describe('server layered encryption', () => {
  const keys = serverKeys('test', Buffer.from('a secret that is long enough for this'));
  const aad = Buffer.from('TEST');

  it('round-trips, and every layer has its own key', () => {
    const sealed = sealBuffer(keys, aad, Buffer.from('hello'));
    expect(openBuffer(keys, aad, sealed).toString()).toBe('hello');
    expect(keys.gcm.equals(keys.cc)).toBe(false);
    expect(keys.mac.length).toBe(64);
    expect(sealed.toString('latin1')).not.toContain('hello');
  });

  it('refuses any changed byte, a different label, or a wrong layer key', () => {
    const sealed = sealBuffer(keys, aad, Buffer.from('hello'));
    for (const i of [0, 13, 30, sealed.length - 1]) {
      const bad = Buffer.from(sealed);
      bad[i] ^= 1;
      expect(() => openBuffer(keys, aad, bad)).toThrow();
    }
    expect(() => openBuffer(keys, Buffer.from('OTHER'), sealed)).toThrow();
    const other = serverKeys('test', Buffer.from('another secret that is long enough'));
    expect(() => openBuffer({ ...keys, cc: other.cc }, aad, sealed)).toThrow();
    expect(() => openBuffer({ ...keys, gcm: other.gcm }, aad, sealed)).toThrow();
    expect(() => openBuffer({ ...keys, mac: other.mac }, aad, sealed)).toThrow();
  });

  it('derives different keys for different purposes and secret pairs', () => {
    const a = serverKeys('push store', Buffer.from('x'), Buffer.from('yz'));
    const b = serverKeys('push store', Buffer.from('xy'), Buffer.from('z'));
    const c = serverKeys('audit log', Buffer.from('x'), Buffer.from('yz'));
    expect(a.gcm.equals(b.gcm)).toBe(false);
    expect(a.gcm.equals(c.gcm)).toBe(false);
  });
});

describe('push store, layered', () => {
  it('reads the old single-layer file and rewrites it', async () => {
    const dir = tmp();
    const file = path.join(dir, 'subs.bin');
    const secret = generateVapidKeys().privateKey;
    const k = browserKeys();
    const list = [{ id: 'x', endpoint: 'https://fcm.googleapis.com/fcm/send/old-endpoint', p256dh: k.p256dh, auth: k.auth, level: 'severe', created: 1 }];
    // Write a file the way the earlier version did.
    const magic = Buffer.from('MSPUSH1');
    const key = Buffer.from(hkdfSync('sha256', unb64u(secret), Buffer.from('marsad push store'), Buffer.from('aes-256-gcm'), 32));
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(magic);
    writeFileSync(file, Buffer.concat([magic, iv, c.update(JSON.stringify(list)), c.final(), c.getAuthTag()]));

    const s = new PushStore(file, secret, 10);
    await s.load();
    expect(s.size).toBe(1);
    expect(s.migrated).toBe(true);
    expect(readFileSync(file).subarray(0, 7).toString()).toBe('MSPUSH2');
    const again = new PushStore(file, secret, 10);
    await again.load();
    expect(again.size).toBe(1);
    expect(again.migrated).toBe(false);
  });

  it('needs MARSAD_SECRET too, once one is set', async () => {
    const dir = tmp();
    const file = path.join(dir, 'subs.bin');
    const secret = generateVapidKeys().privateKey;
    const extra = Buffer.from('an operator secret of thirty-two chars');
    const k = browserKeys();
    const a = new PushStore(file, secret, 10, extra);
    await a.upsert({ endpoint: 'https://fcm.googleapis.com/fcm/send/z', p256dh: k.p256dh, auth: k.auth, level: 'severe' });
    await expect(new PushStore(file, secret, 10).load()).rejects.toThrow();
    const b = new PushStore(file, secret, 10, extra);
    await b.load();
    expect(b.size).toBe(1);
  });
});

describe('audit log', () => {
  const keys = auditKeys(Buffer.from('audit secret for the tests, long enough'));

  it('writes encrypted, chained entries and reads them back', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const log = new AuditLog(file, keys);
    await log.open();
    await log.record('server.start', 'node 22');
    await log.record('push.subscribe', 'severe · 1 subscribed');
    await log.close();
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('server.start');
    expect(text).not.toContain('subscribe');
    const { files, joins } = await readAudit(file, keys);
    expect(joins).toEqual([]);
    expect(files[0].broken).toBe(0);
    expect(files[0].entries.map((e) => e.k)).toEqual(['server.start', 'push.subscribe']);
  });

  it('picks the chain up again after a restart', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const a = new AuditLog(file, keys);
    await a.open();
    await a.record('server.start');
    await a.close();
    const b = new AuditLog(file, keys);
    await b.open();
    await b.record('server.stop', 'SIGTERM');
    await b.close();
    const f = readAuditText(file, readFileSync(file, 'utf8'), keys);
    expect(f.broken).toBe(0);
    expect(f.entries.map((e) => e.k)).toEqual(['server.start', 'server.stop']);
  });

  it('shows where a line was removed, reordered or replaced', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const log = new AuditLog(file, keys);
    await log.open();
    for (const k of ['a', 'b', 'c', 'd']) await log.record(k);
    await log.close();
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    // lines[0] is the "#after" header
    expect(readAuditText(file, [lines[0], lines[1], lines[3], lines[4]].join('\n'), keys).broken).toBe(3);
    expect(readAuditText(file, [lines[0], lines[2], lines[1], lines[3]].join('\n'), keys).broken).toBe(2);
    expect(readAuditText(file, [lines[0], lines[1], lines[1]].join('\n'), keys).broken).toBe(3);
    const other = auditKeys(Buffer.from('somebody else entirely, also long'));
    expect(readAuditText(file, lines.join('\n'), other).broken).toBe(2);
  });

  it('rotates files and keeps one chain across them', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const log = new AuditLog(file, keys, { maxBytes: 600, keep: 3 });
    await log.open();
    for (let i = 0; i < 20; i += 1) await log.record('tick', `entry ${i}`);
    await log.close();
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(existsSync(`${file}.4`)).toBe(false);
    const { files, joins } = await readAudit(file, keys);
    expect(files.every((f) => f.broken === 0)).toBe(true);
    expect(joins.every(Boolean)).toBe(true);
    expect(files.flatMap((f) => f.entries).at(-1)?.d).toBe('entry 19');
  });

  it('sets aside a log it cannot open and starts a new chain', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const a = new AuditLog(file, auditKeys(Buffer.from('the first key used for this log!!')));
    await a.open();
    await a.record('x');
    await a.close();
    const b = new AuditLog(file, keys);
    await b.open();
    await b.close();
    expect(readdirSync(dir).some((n) => n.startsWith('audit.log.unreadable-'))).toBe(true);
    const f = readAuditText(file, readFileSync(file, 'utf8'), keys);
    expect(f.entries.map((e) => e.k)).toEqual(['audit.restart']);
  });

  it('counts noisy events instead of writing each one', async () => {
    const dir = tmp();
    const file = path.join(dir, 'audit.log');
    const log = new AuditLog(file, keys);
    await log.open();
    for (let i = 0; i < 50; i += 1) log.count('ratelimit.api');
    await log.close();
    const f = readAuditText(file, readFileSync(file, 'utf8'), keys);
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0].d).toBe('50 in the last minute');
  });

  it('makes and keeps its own key when MARSAD_SECRET is not set', async () => {
    const dir = tmp();
    const keyFile = path.join(dir, 'server.key');
    const a = await auditSecret(undefined, keyFile);
    expect(a.created).toBe(true);
    const b = await auditSecret(undefined, keyFile);
    expect(b.created).toBe(false);
    expect(a.secret.equals(b.secret)).toBe(true);
    expect((await auditSecret('x'.repeat(40), keyFile)).secret.toString()).toBe('x'.repeat(40));
  });
});

describe('secrets from files', () => {
  it('reads *_FILE and refuses both forms at once', () => {
    const files: Record<string, string> = { '/run/secrets/marsad': 'Zm9ydC1rbm94LXNlY3JldC0wMTIzNDU2Nzg5YWJjZGVm\n' };
    const read = (f: string) => {
      if (!(f in files)) throw new Error('nope');
      return files[f];
    };
    const c = loadConfig({ MARSAD_SECRET_FILE: '/run/secrets/marsad' }, read);
    expect(c.MARSAD_SECRET).toBe('Zm9ydC1rbm94LXNlY3JldC0wMTIzNDU2Nzg5YWJjZGVm');
    expect(() => loadConfig({ MARSAD_SECRET_FILE: '/run/secrets/marsad', MARSAD_SECRET: 'y'.repeat(40) }, read)).toThrow(/not both/);
    expect(() => loadConfig({ MARSAD_SECRET_FILE: '/missing' }, read)).toThrow(/cannot be read/);
    expect(() => loadConfig({ MARSAD_SECRET: 'short' })).toThrow();
  });
});

describe('source changes', () => {
  it('tells the audit log when a source goes down and comes back', async () => {
    const store = new SourceStore();
    let fail = true;
    store.register({ id: 'usgs', name: 'x', publisher: 'x', every: 1000, staleAfter: 1000, load: async () => { if (fail) throw new Error('boom'); return []; } } as never);
    const seen: string[] = [];
    store.onChange = (id, ok) => seen.push(`${id}:${ok}`);
    await store.refresh('usgs');
    await store.refresh('usgs');
    fail = false;
    await store.refresh('usgs');
    await store.refresh('usgs');
    expect(seen).toEqual(['usgs:false', 'usgs:true']);
  });
});

describe('audit hooks in the app', () => {
  it('counts refusals and rate limits, without who', async () => {
    const { createApp } = await import('../server/app');
    const store = new SourceStore();
    store.register({ id: 'usgs', name: 'Earthquakes', publisher: 'USGS', every: 1e9, staleAfter: 1e9, load: async () => [] });
    const counted: string[] = [];
    const recorded: string[] = [];
    const app = createApp({
      config: { TRUST_PROXY_HOPS: 0, HSTS: false, RATE_LIMIT_API: 10, RATE_LIMIT_IMAGES: 1000, RATE_LIMIT_AIRCRAFT: 1000, RATE_LIMIT_LIVE: 1000, LOG_REQUESTS: false, ALLOWED_HOSTS: ['marsad.example'], PERSONAL_CAMERA_ORIGINS: [] },
      store,
      audit: { record: (k, d) => recorded.push(`${k} ${d ?? ''}`), count: (k) => counted.push(k) },
    });
    await app.request('http://evil.example/api/health');
    await app.request('http://marsad.example/api/health', { method: 'POST' });
    for (let i = 0; i < 12; i += 1) await app.request('http://marsad.example/api/health');
    expect(counted).toContain('refused.host');
    expect(counted).toContain('refused.method');
    expect(counted).toContain('ratelimit.api');
    expect(JSON.stringify([counted, recorded])).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
});

describe('camera keys and ffmpeg settings', () => {
  const read = () => {
    throw new Error('no files here');
  };
  it('takes an absolute ffmpeg path and well-formed keys, and refuses anything else', () => {
    const c = loadConfig({ FFMPEG_PATH: '/usr/bin/ffmpeg', ONTARIO511_KEY: 'a1b2c3d4e5f6a7b8c9d0', QLDTRAFFIC_KEY: '3e83add325cbb69ac4d8e5bf433d770b' }, read);
    expect(c.FFMPEG_PATH).toBe('/usr/bin/ffmpeg');
    expect(c.ONTARIO511_KEY).toBe('a1b2c3d4e5f6a7b8c9d0');
    expect(() => loadConfig({ FFMPEG_PATH: 'ffmpeg' }, read)).toThrow();
    expect(() => loadConfig({ FFMPEG_PATH: '/usr/../bin/sh' }, read)).toThrow();
    expect(() => loadConfig({ FFMPEG_PATH: '/usr/bin/ffmpeg; rm -rf /' }, read)).toThrow();
    expect(() => loadConfig({ ALBERTA511_KEY: 'short' }, read)).toThrow();
    expect(() => loadConfig({ IDAHO511_KEY: 'has spaces in it but long enough' }, read)).toThrow();
  });
});
