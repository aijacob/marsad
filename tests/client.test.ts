import { describe, expect, it } from 'vitest';
import { acceptableKdf, keysFromPassphrase, makeBackup, newDeviceKeys, open, passphraseBits, passphraseProblem, readBackup, seal, unwrapDeviceKeys, type KdfParams } from '../client/lib/crypto';
import { makeBackup as makeV2Backup } from '../client/lib/crypto-v2';
import { entryHash, logCsv, verifyLog, type LogEntry } from '../client/lib/activity';
import { unlockDelay } from '../client/lib/vault';
import { cameraUrlProblem, redact } from '../client/lib/mycams';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../client/lib/settings';
import { matchAlerts } from '../client/lib/watch';
import { inBox } from '../client/lib/geo';

// The lowest settings Marsad accepts, so the tests run quickly. Real use is
// 64 MiB and 3 passes of Argon2id plus 600,000 rounds of PBKDF2.
const fast = (fill = 7): KdfParams => ({ salt: new Uint8Array(32).fill(fill), memoryKiB: 19_456, passes: 2, iterations: 100_000 });

describe('layered encryption', () => {
  it('round-trips a record', async () => {
    const { keys } = await newDeviceKeys();
    const sealed = await seal(keys, 'areas', [{ name: 'Home' }]);
    expect(await open(keys, 'areas', sealed)).toEqual([{ name: 'Home' }]);
  });

  it('never stores plaintext', async () => {
    const { keys } = await newDeviceKeys();
    const sealed = await seal(keys, 'areas', 'very-secret-marker');
    expect(new TextDecoder().decode(sealed.ct)).not.toContain('very-secret-marker');
  });

  it('uses a fresh 192-bit nonce and a 512-bit seal every time', async () => {
    const { keys } = await newDeviceKeys();
    const a = await seal(keys, 'prefs', { a: 1 });
    const b = await seal(keys, 'prefs', { a: 1 });
    expect(a.n.length).toBe(24);
    expect(a.tag.byteLength).toBe(64);
    expect(Buffer.from(a.n).equals(Buffer.from(b.n))).toBe(false);
    expect(Buffer.from(a.ct).equals(Buffer.from(b.ct))).toBe(false);
  });

  it('detects any change to the ciphertext, nonce or seal', async () => {
    const { keys } = await newDeviceKeys();
    const sealed = await seal(keys, 'prefs', { a: 1 });
    const flipped = new Uint8Array(sealed.ct.slice(0));
    flipped[5] ^= 1;
    await expect(open(keys, 'prefs', { ...sealed, ct: flipped.buffer })).rejects.toThrow();
    const n = sealed.n.slice();
    n[0] ^= 1;
    await expect(open(keys, 'prefs', { ...sealed, n })).rejects.toThrow();
    const tag = new Uint8Array(sealed.tag.slice(0));
    tag[63] ^= 1;
    await expect(open(keys, 'prefs', { ...sealed, tag: tag.buffer })).rejects.toThrow();
  });

  it('binds each record to its name', async () => {
    const { keys } = await newDeviceKeys();
    const sealed = await seal(keys, 'prefs', { a: 1 });
    await expect(open(keys, 'areas', sealed)).rejects.toThrow();
  });

  it('refuses the wrong key, and each layer needs its own key', async () => {
    const { keys } = await newDeviceKeys();
    const { keys: other } = await newDeviceKeys();
    const sealed = await seal(keys, 'prefs', 1);
    await expect(open(other, 'prefs', sealed)).rejects.toThrow();
    // Right seal key, wrong cipher keys: still refused.
    await expect(open({ ...keys, xc: other.xc }, 'prefs', sealed)).rejects.toThrow();
    await expect(open({ ...keys, gcm: other.gcm }, 'prefs', sealed)).rejects.toThrow();
    await expect(open({ ...keys, mac: other.mac }, 'prefs', sealed)).rejects.toThrow();
  });

  it('keeps the XChaCha20 key wrapped when stored', async () => {
    const { keys, stored } = await newDeviceKeys();
    const back = await unwrapDeviceKeys(stored);
    expect(Buffer.from(back.xc).equals(Buffer.from(keys.xc))).toBe(true);
    expect(Buffer.from(new Uint8Array(stored.xcWrapped.ct)).includes(Buffer.from(keys.xc))).toBe(false);
    expect(await open(back, 'x', await seal(keys, 'x', 'ok'))).toBe('ok');
  });

  it('derives the same keys from the same passphrase and salt, through both hashes', async () => {
    const a = await keysFromPassphrase('correct horse battery staple', fast());
    const b = await keysFromPassphrase('correct horse battery staple', fast());
    expect(await open(b, 'x', await seal(a, 'x', 'ok'))).toBe('ok');
    const c = await keysFromPassphrase('wrong horse battery staple', fast());
    await expect(open(c, 'x', await seal(a, 'x', 'ok'))).rejects.toThrow();
    const d = await keysFromPassphrase('correct horse battery staple', fast(8));
    await expect(open(d, 'x', await seal(a, 'x', 'ok'))).rejects.toThrow();
  }, 60_000);

  it('refuses weak key-derivation settings', () => {
    expect(acceptableKdf(fast())).toBe(true);
    expect(acceptableKdf({ ...fast(), memoryKiB: 1024 })).toBe(false);
    expect(acceptableKdf({ ...fast(), passes: 1 })).toBe(false);
    expect(acceptableKdf({ ...fast(), iterations: 1 })).toBe(false);
    expect(acceptableKdf({ ...fast(), salt: new Uint8Array(8) })).toBe(false);
  });

  it('makes encrypted backups that only open with their passphrase', async () => {
    const file = JSON.parse(JSON.stringify(await makeBackup('a long backup passphrase', { areas: [1, 2] }, fast())));
    expect(file.v).toBe(3);
    expect(file.kdf.name).toBe('Argon2id+PBKDF2-SHA-512');
    expect(JSON.stringify(file)).not.toContain('areas');
    expect(await readBackup('a long backup passphrase', file)).toEqual({ areas: [1, 2] });
    await expect(readBackup('another passphrase entirely', file)).rejects.toThrow();
    await expect(readBackup('a long backup passphrase', { ...file, kdf: { ...file.kdf, iterations: 1 } })).rejects.toThrow();
    await expect(readBackup('a long backup passphrase', { ...file, kdf: { ...file.kdf, memoryKiB: 8 } })).rejects.toThrow();
  }, 60_000);

  it('still reads backups made by the earlier version', async () => {
    const old = JSON.parse(JSON.stringify(await makeV2Backup('a long backup passphrase', { areas: [3] })));
    expect(old.v).toBe(2);
    expect(await readBackup('a long backup passphrase', old)).toEqual({ areas: [3] });
  }, 60_000);

  it('asks for a strong passphrase', () => {
    expect(passphraseProblem('short')).not.toBeNull();
    expect(passphraseProblem('aaaaaaaaaaaaaaaa')).not.toBeNull();
    expect(passphraseProblem('password123456789')).not.toBeNull();
    expect(passphraseProblem('abcdefghijklmnop')).not.toBeNull();
    expect(passphraseProblem('maple kettle orbit lantern')).toBeNull();
    expect(passphraseProblem('نخلة قهوة مدينة بحر')).toBeNull();
    expect(passphraseBits('abcdefghijklmnop')).toBeLessThan(passphraseBits('maple kettle orbit lantern'));
  });
});

describe('unlocking', () => {
  it('waits longer after each wrong passphrase, up to half an hour', () => {
    expect(unlockDelay(0)).toBe(0);
    expect(unlockDelay(2)).toBe(0);
    expect(unlockDelay(3)).toBe(15_000);
    expect(unlockDelay(4)).toBe(30_000);
    expect(unlockDelay(5)).toBe(60_000);
    expect(unlockDelay(30)).toBe(30 * 60_000);
  });
});

describe('activity log', () => {
  const build = async (items: [number, string, string?][]) => {
    const out: LogEntry[] = [];
    let prev = '0'.repeat(32);
    for (const [t, k, d] of items) {
      const h = await entryHash(prev, t, k, d);
      out.push({ t, k, d, h });
      prev = h;
    }
    return out;
  };

  it('is intact when nothing was changed', async () => {
    const log = await build([[1, 'app.open'], [2, 'vault.unlock'], [3, 'camera.add', 'Gate']]);
    expect(await verifyLog(log)).toBe(-1);
  });

  it('shows where an entry was changed, removed or reordered', async () => {
    const log = await build([[1, 'app.open'], [2, 'vault.unlock'], [3, 'camera.add', 'Gate'], [4, 'vault.lock']]);
    expect(await verifyLog(log.map((e, i) => (i === 2 ? { ...e, d: 'Garage' } : e)))).toBe(2);
    expect(await verifyLog(log.filter((_, i) => i !== 1))).toBe(1);
    expect(await verifyLog([log[0], log[2], log[1], log[3]])).toBe(1);
  });

  it('exports safely to a spreadsheet', async () => {
    const log = await build([[0, 'camera.add', '=HYPERLINK("http://x")'], [1, 'teach', '+1 "big" van']]);
    const csv = logCsv(log, (k) => k);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain(`"'+1 ""big"" van"`);
    expect(csv.split('\n')[0]).toBe('time,event,description,detail,hash');
  });
});

describe('personal cameras', () => {
  const allowed = ['https://cams.example.com'];
  it('accepts only https addresses on an allowed origin, without credentials', () => {
    expect(cameraUrlProblem('https://cams.example.com/front.jpg', allowed)).toBeNull();
    expect(cameraUrlProblem('http://cams.example.com/front.jpg', allowed)).not.toBeNull();
    expect(cameraUrlProblem('https://user:pw@cams.example.com/front.jpg', allowed)).not.toBeNull();
    expect(cameraUrlProblem('https://other.example.com/front.jpg', allowed)).not.toBeNull();
    expect(cameraUrlProblem('javascript:alert(1)', allowed)).not.toBeNull();
    expect(cameraUrlProblem('https://cams.example.com/x.jpg', [])).not.toBeNull();
  });
  it('hides tokens when showing an address', () => {
    expect(redact('https://cams.example.com/a.jpg?token=secret')).toBe('https://cams.example.com/a.jpg?…');
  });
});

describe('settings', () => {
  it('falls back to defaults for anything invalid', () => {
    const s = sanitizeSettings({ mapStyle: 'evil', minQuake: 99, theme: 'dark', __proto__: { x: 1 } });
    expect(s.mapStyle).toBe(DEFAULT_SETTINGS.mapStyle);
    expect(s.minQuake).toBe(DEFAULT_SETTINGS.minQuake);
    expect(s.theme).toBe('dark');
  });
});

describe('watch areas', () => {
  const ev = (over = {}) => ({
    id: 'e1', layer: 'earthquakes' as const, kind: 'earthquake', title: 'M5', lat: 25, lon: 55, time: 2000, severity: 2 as const,
    source: 'usgs' as const, verification: 'reviewed' as const, verificationNote: '', ...over,
  });
  const area = { id: 'a', name: 'Dubai', box: [54, 24, 56, 26] as [number, number, number, number], minSeverity: 1 as const, createdAt: 1000 };
  it('alerts once for new events inside the area', () => {
    expect(matchAlerts([area], [ev()], new Set())).toHaveLength(1);
    expect(matchAlerts([area], [ev()], new Set(['a|e1']))).toHaveLength(0);
    expect(matchAlerts([area], [ev({ time: 500 })], new Set())).toHaveLength(0);
    expect(matchAlerts([area], [ev({ severity: 0 })], new Set())).toHaveLength(0);
    expect(matchAlerts([area], [ev({ lat: 40 })], new Set())).toHaveLength(0);
  });
  it('handles boxes across the date line', () => {
    expect(inBox(179.5, 0, [170, -10, -170, 10])).toBe(true);
    expect(inBox(0, 0, [170, -10, -170, 10])).toBe(false);
  });
});

import { parse } from '../client/lib/assistant/intents';
import { findPlace, briefing } from '../client/lib/assistant/answers';

describe('assistant commands', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['Give me a briefing', { kind: 'briefing' }],
    ["Marsad, what's happening?", { kind: 'briefing' }],
    ['fly to Dubai', { kind: 'goto', place: 'dubai' }],
    ['Take me to London please', { kind: 'goto', place: 'london' }],
    ['show aircraft', { kind: 'layer', layer: 'aircraft', on: true }],
    ['hide the earthquakes', { kind: 'layer', layer: 'earthquakes', on: false }],
    ['turn on the northern lights', { kind: 'layer', layer: 'aurora', on: true }],
    ['track the space station', { kind: 'track', satellite: 'space station' }],
    ['where is the ISS now', { kind: 'where', satellite: 'iss' }],
    ['stop following', { kind: 'stopFollow' }],
    ['biggest earthquake today', { kind: 'biggest', layer: 'earthquakes' }],
    ['anything near me', { kind: 'near', place: 'me', layer: 'any' }],
    ['earthquakes near Tokyo', { kind: 'near', place: 'tokyo', layer: 'earthquakes' }],
    ['switch to ember style', { kind: 'style', style: 'ember' }],
    ['just the map', { kind: 'labels', on: false }],
    ['switch to a flat map', { kind: 'projection', globe: false }],
    ['replay the last week', { kind: 'replay', range: '7d' }],
    ['zoom in', { kind: 'zoom', dir: 1 }],
    ['space weather', { kind: 'spaceWeather' }],
    ['lock it', { kind: 'lock' }],
    ['open the camera wall', { kind: 'wall' }],
    ['show me cameras in London', { kind: 'wall', query: 'london' }],
    ['traffic cameras near Times Square please', { kind: 'wall', query: 'times square' }],
    ['اعرض جدار الكاميرات', { kind: 'wall' }],
    ['اعرض الكاميرات في دبي', { kind: 'wall', query: 'دبي' }],
    ['show cameras', { kind: 'layer', layer: 'cameras', on: true }],
  ];
  for (const [text, want] of cases) {
    it(`understands “${text}”`, () => {
      expect(parse(text, 'Marsad')).toMatchObject(want);
    });
  }
  it('admits when it does not understand', () => {
    expect(parse('make me a sandwich', 'Marsad').kind).toBe('unknown');
    expect(parse('', 'Marsad').kind).toBe('unknown');
  });
  it('knows places and regions', () => {
    expect(findPlace('dubai')?.label).toBe('Dubai');
    expect(findPlace('the gulf')?.box).toBeTruthy();
    expect(findPlace('atlantis')).toBeNull();
  });
  it('builds a briefing only from the data it was given', () => {
    const text = briefing({ events: [], satellites: [], sources: [], areaAlerts: 0, heldBack: 0, now: Date.now() });
    expect(text).toContain('0 confirmed earthquakes');
    expect(text).toContain('All feeds are reporting');
  });
});
