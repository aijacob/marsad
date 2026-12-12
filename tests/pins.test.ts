import { describe, expect, it } from 'vitest';
import type { Camera, GeoEvent, NewsItem } from '../shared/types';
import {
  fold,
  isPinList,
  kmBetween,
  MAX_PINS,
  movePin,
  nearbyCameras,
  nearbyEvents,
  nearbyNews,
  pinMany,
  regionQuery,
  searchCameras,
  searchWords,
  toPin,
  togglePin,
} from '../client/lib/pins';

const cam = (id: string, name: string, lat: number, lon: number, extra: Partial<Camera> = {}): Camera => ({
  id,
  name,
  lat,
  lon,
  region: 'London',
  publisher: 'Transport for London',
  ...extra,
});

const CAMS: Camera[] = [
  cam('tfl-00001.00001', 'Piccadilly Circus', 51.5099, -0.1342, { view: 'Shaftesbury Ave' }),
  cam('tfl-00001.00002', 'Oxford Circus', 51.5152, -0.1419),
  cam('tfl-00001.00003', 'Tower Bridge Rd / Abbey St', 51.4965, -0.0773),
  cam('es-1001', 'A-6 Dirección Madrid km 12', 40.45, -3.79, { region: 'Madrid, Spain', publisher: 'DGT' }),
  cam('is-3', 'Hellisheiði', 64.02, -21.34, { region: 'Iceland', publisher: 'Vegagerðin' }),
  cam('nyc-ab12', 'Broadway @ 42 St', 40.7577, -73.9857, { region: 'Manhattan, New York City', publisher: 'NYC DOT' }),
  cam('wy-1700000001', 'Dubai Marina', 25.08, 55.14, { region: 'Dubai, United Arab Emirates', publisher: 'Windy.com webcams', link: 'https://www.windy.com/webcams/1700000001' }),
  cam('wy-1700000002', 'شاطئ الجميرا', 25.2, 55.25, { region: 'Dubai, United Arab Emirates', publisher: 'Windy.com webcams' }),
];

describe('pins', () => {
  it('keeps only the camera fields, and checks saved lists strictly', () => {
    const pin = toPin({ ...CAMS[0], secret: 'x' } as Camera, 1);
    expect(pin).toEqual({ id: 'tfl-00001.00001', name: 'Piccadilly Circus', lat: 51.5099, lon: -0.1342, region: 'London', publisher: 'Transport for London', view: 'Shaftesbury Ave', pinnedAt: 1 });
    expect(isPinList([pin, toPin(CAMS[6], 2)])).toBe(true);
    expect(isPinList([])).toBe(true);
    expect(isPinList([pin, pin])).toBe(false);
    expect(isPinList([{ ...pin, id: '../etc' }])).toBe(false);
    expect(isPinList([{ ...pin, lat: 91 }])).toBe(false);
    expect(isPinList([{ ...pin, link: 'https://evil.example/' }])).toBe(false);
    expect(isPinList([{ ...pin, name: 'x'.repeat(201) }])).toBe(false);
    expect(isPinList(Array.from({ length: MAX_PINS + 1 }, (_, i) => toPin(cam(`sg-${1000 + i}`, 'x', 1, 1), i)))).toBe(false);
    expect(isPinList('nope')).toBe(false);
  });

  it('toggles, stops at the limit, adds many without repeats and reorders', () => {
    let pins = togglePin([], CAMS[0], 1);
    expect(pins.map((p) => p.id)).toEqual(['tfl-00001.00001']);
    pins = togglePin(pins, CAMS[0]);
    expect(pins).toEqual([]);

    const many = Array.from({ length: MAX_PINS + 3 }, (_, i) => cam(`sg-${2000 + i}`, `Camera ${i}`, 1.3, 103.8));
    pins = pinMany([], [many[0], many[0], ...many]);
    expect(pins).toHaveLength(MAX_PINS);
    expect(new Set(pins.map((p) => p.id)).size).toBe(MAX_PINS);
    expect(togglePin(pins, CAMS[1])).toBe(pins);

    const three = pinMany([], CAMS.slice(0, 3));
    expect(movePin(three, CAMS[2].id, CAMS[0].id).map((p) => p.name)).toEqual(['Tower Bridge Rd / Abbey St', 'Piccadilly Circus', 'Oxford Circus']);
    expect(movePin(three, 'nope', CAMS[0].id)).toBe(three);
  });
});

describe('camera search', () => {
  it('folds accents and Arabic letter forms', () => {
    expect(fold('Dirección Hellisheiði')).toBe('direccion hellisheidi');
    expect(fold('إمارة')).toBe('اماره');
    expect(searchWords('Cameras in London')).toEqual(['london']);
    expect(searchWords('كاميرات في دبي')).toEqual(['دبي']);
  });

  it('puts names that start with the query first, then whole words, then the place', () => {
    expect(searchCameras(CAMS, 'circus').map((c) => c.name)).toEqual(['Oxford Circus', 'Piccadilly Circus']);
    expect(searchCameras(CAMS, 'picc')[0].name).toBe('Piccadilly Circus');
    expect(searchCameras(CAMS, 'oxford circus')[0].name).toBe('Oxford Circus');
    expect(searchCameras(CAMS, 'cameras in london')).toHaveLength(3);
    expect(searchCameras(CAMS, 'direccion madrid').map((c) => c.id)).toEqual(['es-1001']);
    expect(searchCameras(CAMS, 'hellisheidi').map((c) => c.id)).toEqual(['is-3']);
    expect(searchCameras(CAMS, 'manhattan').map((c) => c.id)).toEqual(['nyc-ab12']);
    expect(searchCameras(CAMS, 'shaftesbury').map((c) => c.id)).toEqual(['tfl-00001.00001']);
    expect(searchCameras(CAMS, 'dubai').map((c) => c.id).sort()).toEqual(['wy-1700000001', 'wy-1700000002']);
    expect(searchCameras(CAMS, 'الجميرا').map((c) => c.id)).toEqual(['wy-1700000002']);
    expect(searchCameras(CAMS, 'circus madrid')).toEqual([]);
    expect(searchCameras(CAMS, 'x')).toEqual([]);
    const roads = [cam('wa-1', 'I-5 at Roxford St', 47, -122, { region: 'Washington' }), cam('tfl-00002.00001', 'Oxford St/Vere St', 51.5, -0.14)];
    expect(searchCameras(roads, 'oxford').map((c) => c.id)).toEqual(['tfl-00002.00001', 'wa-1']);
    expect(searchCameras(roads, 'ox st').map((c) => c.id)).toEqual(['tfl-00002.00001']);
    const toronto = [cam('bc-1', 'Hwy 16 at Toronto Street - E', 54, -128, { region: 'Northern, British Columbia' }), cam('to-9', 'Yonge St at Bloor St', 43.67, -79.39, { region: 'Toronto' })];
    expect(searchCameras(toronto, 'toronto').map((c) => c.id)).toEqual(['to-9', 'bc-1']);
    expect(searchCameras(CAMS, 'london', 2)).toHaveLength(2);
  });
});

describe('around a camera', () => {
  it('finds other cameras nearby, nearest first', () => {
    expect(kmBetween(51.5099, -0.1342, 51.5152, -0.1419)).toBeCloseTo(0.79, 1);
    const near = nearbyCameras(CAMS, CAMS[0], 15);
    expect(near.map((n) => n.item.id)).toEqual(['tfl-00001.00002', 'tfl-00001.00003']);
    expect(near[0].km).toBeLessThan(near[1].km);
    expect(nearbyCameras(CAMS, CAMS[0], 2).map((n) => n.item.id)).toEqual(['tfl-00001.00002']);
    expect(nearbyCameras(CAMS, CAMS[4], 15)).toEqual([]);
  });

  it('finds recent events and closely placed news, leaving out stories placed only by country', () => {
    const ev = (id: string, lat: number, lon: number, time: number) => ({ id, lat, lon, time, title: id }) as GeoEvent;
    const events = [ev('far', 10, 10, 5), ev('old', 51.6, -0.2, 1), ev('new', 51.4, 0.1, 9)];
    expect(nearbyEvents(events, 51.5, -0.13).map((n) => n.item.id)).toEqual(['new', 'old']);

    const news = (id: string, lat: number, lon: number, precision: NewsItem['precision'], time = 1) => ({ id, lat, lon, precision, time, title: id }) as NewsItem;
    const items = [news('city', 51.51, -0.12, 'city', 3), news('country', 51.5, -0.13, 'country', 9), news('region', 51.9, -0.5, 'region', 2), news('far', 48.8, 2.3, 'city')];
    expect(nearbyNews(items, 51.5, -0.13).map((n) => n.item.id)).toEqual(['city', 'region']);
  });

  it('searches for more cameras by the first part of the place', () => {
    expect(regionQuery(CAMS[5])).toBe('Manhattan');
    expect(regionQuery(CAMS[0])).toBe('London');
  });
});
