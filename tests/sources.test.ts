import { describe, expect, it } from 'vitest';
import { parseQuakes } from '../server/sources/earthquakes';
import { parseAlerts, alertTitle } from '../server/sources/alerts';
import { parseWeather } from '../server/sources/weather';
import { parseAurora, parseRadar } from '../server/sources/sky';
import { parseTleText, tleChecksumOk, tleEpoch, validTle } from '../server/sources/satellites';
import { validCaImage, validHkImage, validSgImage, validTflImage, isCameraId, parseSingapore } from '../server/sources/cameras';
import { corroborate, plausibleTime } from '../server/validate';

const NOW = Date.UTC(2026, 11, 9, 18, 0);

const ISS1 = '1 25544U 98067A   26342.87392373  .00008214  00000+0  15276-3 0  9997';
const ISS2 = '2 25544  51.6298 155.5549 0007275 109.3180 250.8597 15.49795198598837';

function quake(id: string, over: Record<string, unknown> = {}, coords = [111.5, -8.6, 64]) {
  return {
    type: 'Feature',
    id,
    properties: { mag: 5, place: 'Somewhere', time: NOW - 3600_000, url: 'https://earthquake.usgs.gov/x', status: 'reviewed', type: 'earthquake', ...over },
    geometry: { type: 'Point', coordinates: coords },
  };
}

describe('earthquakes', () => {
  it('keeps good reports and labels their review status', () => {
    const r = parseQuakes({ features: [quake('a'), quake('b', { status: 'automatic' })] }, NOW);
    expect(r.items).toHaveLength(2);
    expect(r.items.find((q) => q.id === 'usgs:a')?.verification).toBe('reviewed');
    expect(r.items.find((q) => q.id === 'usgs:b')?.verification).toBe('preliminary');
  });

  it('rejects impossible or suspicious reports instead of showing them', () => {
    const r = parseQuakes(
      {
        features: [
          quake('future', { time: NOW + 3600_000 }),
          quake('island', {}, [0, 0, 10]),
          quake('lat', {}, [10, 95, 10]),
          quake('mag', { mag: 42 }),
          quake('gone', { status: 'deleted' }),
          { junk: true },
        ],
      },
      NOW,
    );
    expect(r.items).toHaveLength(0);
    expect(r.rejected).toBe(6);
  });

  it('drops duplicates', () => {
    const r = parseQuakes({ features: [quake('a'), quake('a')] }, NOW);
    expect(r.items).toHaveLength(1);
  });
});

describe('cross-checking', () => {
  it('corroborates a GDACS alert that matches a USGS solution', () => {
    const q = parseQuakes({ features: [quake('a', { status: 'automatic' })] }, NOW).items;
    const alert = {
      id: 'gdacs:EQ1', layer: 'alerts' as const, kind: 'earthquake', title: 'M5.1 earthquake', lat: -8.7, lon: 111.4,
      time: NOW - 3500_000, severity: 1 as const, source: 'gdacs' as const, verification: 'official' as const, verificationNote: '',
    };
    const out = corroborate(q, [alert], []);
    expect(out.alerts[0].verification).toBe('corroborated');
    expect(out.quakes[0].verification).toBe('corroborated');
  });

  it('does not corroborate events that are far apart', () => {
    const q = parseQuakes({ features: [quake('a', { status: 'automatic' })] }, NOW).items;
    const far = {
      id: 'gdacs:EQ2', layer: 'alerts' as const, kind: 'earthquake', title: 'M5.0 earthquake', lat: 30, lon: 60,
      time: NOW - 3600_000, severity: 1 as const, source: 'gdacs' as const, verification: 'official' as const, verificationNote: '',
    };
    expect(corroborate(q, [far], []).quakes[0].verification).toBe('preliminary');
  });

  it('accepts only plausible times', () => {
    expect(plausibleTime(NOW, NOW)).toBe(true);
    expect(plausibleTime(NOW + 3600_000, NOW)).toBe(false);
    expect(plausibleTime(Number.NaN, NOW)).toBe(false);
  });
});

describe('GDACS alerts', () => {
  const item = (over = '') => `<item><title>x</title><gdacs:eventtype>EQ</gdacs:eventtype><gdacs:eventid>123</gdacs:eventid>
    <gdacs:alertlevel>Orange</gdacs:alertlevel><gdacs:severity>Magnitude 6.2M, Depth:10km</gdacs:severity>
    <gdacs:fromdate>Wed, 09 Dec 2026 14:49:05 GMT</gdacs:fromdate><geo:Point><geo:lat>10</geo:lat><geo:long>20</geo:long></geo:Point>
    <link>http://www.gdacs.org/report.aspx?eventid=123</link>${over}</item>`;

  it('parses a current alert and rebuilds a short title', () => {
    const r = parseAlerts(`<rss><channel>${item()}</channel></rss>`, NOW);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].title).toBe('M6.2 earthquake');
    expect(r.items[0].severity).toBe(2);
    expect(r.items[0].link?.startsWith('https://www.gdacs.org/')).toBe(true);
  });

  it('refuses feeds that declare entities', () => {
    expect(() => parseAlerts('<!DOCTYPE x [<!ENTITY a "b">]><rss/>', NOW)).toThrow();
  });

  it('names cyclones and fires plainly', () => {
    expect(alertTitle('TC', 'Tropical Storm (maximum wind speed of 120 km/h)', 'KAANI-26')).toBe('Tropical storm Kaani');
    expect(alertTitle('WF', 'Green impact for forestfire in 6171 ha')).toBe('Wildfire, 6,171 ha');
  });
});

describe('weather warnings', () => {
  const feature = (props: Record<string, unknown>) => ({
    properties: {
      id: 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.abc', event: 'Flood Warning', severity: 'Severe',
      sent: new Date(NOW - 3600_000).toISOString(), expires: new Date(NOW + 3600_000).toISOString(), status: 'Actual', messageType: 'Alert', ...props,
    },
    geometry: { type: 'Polygon', coordinates: [[[-90, 30], [-89, 30], [-89, 31], [-90, 31], [-90, 30]]] },
  });
  it('keeps real, current warnings and drops tests and expired ones', () => {
    const r = parseWeather(
      { features: [feature({}), feature({ status: 'Test' }), feature({ expires: new Date(NOW - 1000).toISOString(), ends: null })] },
      NOW,
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0].verification).toBe('official');
    expect(r.items[0].area).toHaveLength(5);
  });
});

describe('satellites', () => {
  it('checks TLE checksums and format', () => {
    expect(tleChecksumOk(ISS1)).toBe(true);
    expect(tleChecksumOk(ISS2)).toBe(true);
    expect(validTle(25544, ISS1, ISS2)).toBe(true);
    expect(validTle(25545, ISS1, ISS2)).toBe(false);
    const broken = ISS2.slice(0, 20) + '9' + ISS2.slice(21);
    expect(validTle(25544, ISS1, broken)).toBe(false);
  });
  it('reads CelesTrak plain TLE text', () => {
    const t = parseTleText(`ISS (ZARYA)\r\n${ISS1}\r\n${ISS2}\r\n`, 25544);
    expect(t && validTle(25544, t.line1, t.line2)).toBe(true);
    expect(parseTleText('No GP data found', 25544)).toBeNull();
  });

  it('reads the element epoch', () => {
    const t = tleEpoch(ISS1);
    expect(new Date(t).toISOString().slice(0, 10)).toBe('2026-12-08');
  });
});

describe('cameras', () => {
  it('accepts image addresses only on the exact host and path', () => {
    expect(validTflImage('https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00002.00865.jpg')).toBeTruthy();
    expect(validTflImage('https://s3-eu-west-1.amazonaws.com/attacker-bucket/x.jpg')).toBeUndefined();
    expect(validTflImage('https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/00002.00865.jpg?x=1')).toBeUndefined();
    expect(validHkImage('https://tdcctv.data.one.gov.hk/H429F.JPG')).toBeTruthy();
    expect(validHkImage('https://tdcctv.data.one.gov.hk/../x.JPG')).toBeUndefined();
    expect(validSgImage('https://images.data.gov.sg/api/traffic-images/2026/12/d7488b02-f918-440e-940c-72e59738fd19.jpg')).toBeTruthy();
    expect(validCaImage('https://cwwp2.dot.ca.gov/data/d7/cctv/image/i110/i110.jpg')).toBeTruthy();
    expect(validCaImage('http://cwwp2.dot.ca.gov/data/d7/cctv/image/i110/i110.jpg')).toBeUndefined();
  });
  it('accepts only known id shapes', () => {
    expect(isCameraId('tfl-00002.00865')).toBe(true);
    expect(isCameraId('hk-H429F')).toBe(true);
    expect(isCameraId('ca-7-12')).toBe(true);
    expect(isCameraId('tfl-../../x')).toBe(false);
  });
  it('drops Singapore stills that are not recent', () => {
    const cam = (ts: string) => ({
      timestamp: ts, camera_id: '2701', location: { latitude: 1.4, longitude: 103.7 },
      image: 'https://images.data.gov.sg/api/traffic-images/2026/12/d7488b02-f918-440e-940c-72e59738fd19.jpg',
    });
    const fresh = parseSingapore({ items: [{ cameras: [cam(new Date(NOW - 60_000).toISOString())] }] }, NOW);
    const stale = parseSingapore({ items: [{ cameras: [cam(new Date(NOW - 3600_000).toISOString())] }] }, NOW);
    expect(fresh.items).toHaveLength(1);
    expect(stale.items).toHaveLength(0);
  });
});

describe('sky', () => {
  it('rejects an out-of-date aurora forecast', () => {
    const old = { 'Observation Time': new Date(NOW - 24 * 3600_000).toISOString(), 'Forecast Time': new Date(NOW).toISOString(), coordinates: [[0, 66, 50]] };
    expect(() => parseAurora(old, NOW)).toThrow();
  });
  it('accepts only RainViewer paths of the expected shape', () => {
    const good = { host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: NOW / 1000 - 600, path: '/v2/radar/abc123' }] } };
    expect(parseRadar(good, NOW)[0].tiles).toBe('https://tilecache.rainviewer.com/v2/radar/abc123/256/{z}/{x}/{y}/2/1_1.png');
    const evil = { host: 'https://evil.example', radar: { past: [{ time: NOW / 1000, path: '/v2/radar/abc123' }] } };
    expect(() => parseRadar(evil, NOW)).toThrow();
    const sneaky = { host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: NOW / 1000, path: '/../../x' }] } };
    expect(() => parseRadar(sneaky, NOW)).toThrow();
  });
});
