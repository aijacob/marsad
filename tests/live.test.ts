import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { SourceStore } from '../server/store';
import { _seedCameras, finnishCameraName, isCameraId, parseBc, parseCaltrans, parseFinland, validBcImage, validCaStream, validFiImage } from '../server/sources/cameras';
import { cleanPlaylist, liveSegment, pickChunklist } from '../server/live';
import { latestGibsTime, latestHourlyWmsTime } from '../server/sources/geo';
import { _resetGeoTiles, currentImage, tileInBand } from '../server/geotiles';
import { bandKey, compactTime, daylightAt, GEO_SATS, parseBand, parseCompactTime, planMosaic } from '../shared/geo';
import { keepColumns, tileAddress, tileLongitudes } from '../client/map/geo';

const config = {
  TRUST_PROXY_HOPS: 0,
  HSTS: true,
  RATE_LIMIT_API: 1000,
  RATE_LIMIT_IMAGES: 1000,
  RATE_LIMIT_AIRCRAFT: 1000,
  RATE_LIMIT_LIVE: 1000,
  LOG_REQUESTS: false,
  ALLOWED_HOSTS: [] as string[],
  PERSONAL_CAMERA_ORIGINS: [] as string[],
};

describe('Caltrans live video', () => {
  it('accepts only Caltrans HLS playlists in the expected shape', () => {
    expect(validCaStream('https://wzmedia.dot.ca.gov/D7/CCTV-196.stream/playlist.m3u8')).toBeTruthy();
    expect(validCaStream('https://wzmedia.dot.ca.gov/D12/C350_SB_5_at_Main.stream/playlist.m3u8')).toBeTruthy();
    for (const bad of [
      'http://wzmedia.dot.ca.gov/D7/CCTV-196.stream/playlist.m3u8',
      'https://wzmedia.dot.ca.gov:8443/D4/N242.stream/playlist.m3u8',
      'https://wzmedia.dot.ca.gov/D8/LB-8_215_241',
      'https://wzmedia.dot.ca.gov/D12/SB5SO57&22.stream/playlist.m3u8',
      'https://wzmedia.dot.ca.gov/D13/x.stream/playlist.m3u8',
      'https://evil.example/D7/CCTV-196.stream/playlist.m3u8',
      'https://wzmedia.dot.ca.gov/D7/../x.stream/playlist.m3u8',
      'https://wzmedia.dot.ca.gov/D7/CCTV-196.stream/playlist.m3u8?x=1',
    ]) {
      expect(validCaStream(bad), bad).toBeUndefined();
    }
  });

  it('marks a camera live only when its stream address passes', () => {
    const cam = (stream?: string) => ({
      cctv: {
        index: '196',
        inService: 'true',
        location: { district: '7', locationName: 'I-110 : Avenue 26', latitude: '34.07', longitude: '-118.22', direction: 'South' },
        imageData: { streamingVideoURL: stream, static: { currentImageURL: 'https://cwwp2.dot.ca.gov/data/d7/cctv/image/i110196/i110196.jpg' } },
      },
    });
    const r = parseCaltrans({ data: [cam('https://wzmedia.dot.ca.gov/D7/CCTV-196.stream/playlist.m3u8'), cam('https://evil.example/x.m3u8'), cam()] });
    expect(r.items.map((i) => i.live ?? false)).toEqual([true, false, false]);
    expect(r.items[0].streamUrl).toBe('https://wzmedia.dot.ca.gov/D7/CCTV-196.stream/playlist.m3u8');
  });

  it('picks the media playlist out of the master playlist', () => {
    expect(pickChunklist('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=143016\nchunklist_w1126722010.m3u8\n')).toBe('chunklist_w1126722010.m3u8');
    expect(pickChunklist('#EXTM3U\nhttps://evil.example/x.m3u8\n')).toBeUndefined();
    expect(pickChunklist('<html>')).toBeUndefined();
  });

  it('rewrites the media playlist, keeping only known tags and segment names', () => {
    const src = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:11',
      '#EXT-X-MEDIA-SEQUENCE:6770',
      '#EXT-X-KEY:METHOD=AES-128,URI="https://evil.example/key"',
      '#EXTINF:10.001,',
      'media_w1979294598_6770.ts',
      '#EXTINF:10.0,',
      'https://evil.example/steal.ts',
      '#EXTINF:10.0,',
      '../../etc/passwd',
      '#EXTINF:10.0,',
      'media_w1979294598_6771.ts',
    ].join('\n');
    const out = cleanPlaylist(src)!;
    expect(out.segments).toEqual(['media_w1979294598_6770.ts', 'media_w1979294598_6771.ts']);
    expect(out.text).toContain('seg/media_w1979294598_6770.ts');
    expect(out.text).not.toContain('evil');
    expect(out.text).not.toContain('KEY');
    expect(out.text).not.toContain('passwd');
    expect(cleanPlaylist('#EXTM3U\n#EXT-X-VERSION:3\n')).toBeUndefined();
  });

  it('will not fetch a segment that is not in the current playlist', async () => {
    await expect(liveSegment('ca-7-196', 'media_w1_2.ts')).rejects.toThrow();
    await expect(liveSegment('ca-7-196', '../../etc/passwd')).rejects.toThrow();
  });

  it('answers 404 for cameras without live video and for bad segment names', async () => {
    _seedCameras([
      { id: 'ca-7-1', name: 'Still only', lat: 34, lon: -118, region: 'California', publisher: 'Caltrans', imageUrl: 'https://cwwp2.dot.ca.gov/data/d7/cctv/image/a/a.jpg' },
    ]);
    const app = createApp({ config, store: new SourceStore() });
    expect((await app.request('/api/cameras/ca-7-1/live.m3u8')).status).toBe(404);
    expect((await app.request('/api/cameras/ca-7-999/live.m3u8')).status).toBe(404);
    expect((await app.request('/api/cameras/ca-7-1/seg/x.ts')).status).toBe(404);
    expect((await app.request('/api/cameras/ca-7-1/seg/media_w1_2.ts')).status).toBe(404);
    expect((await app.request('/api/cameras/..%2f/live.m3u8')).status).toBe(404);
  });
});

describe('Finnish road weather cameras', () => {
  const station = (over: Record<string, unknown> = {}) => ({
    type: 'Feature',
    id: 'C01503',
    geometry: { type: 'Point', coordinates: [23.99616, 60.05374, 0] },
    properties: {
      id: 'C01503',
      name: 'kt51_Inkoo',
      collectionStatus: 'GATHERING',
      state: null,
      presets: [
        { id: 'C0150309', inCollection: true },
        { id: 'C0150301', inCollection: true },
      ],
      ...over,
    },
  });

  it('turns station codes into readable names', () => {
    expect(finnishCameraName('vt4_Helsinki_Tattarisuo')).toBe('Highway 4, Helsinki Tattarisuo');
    expect(finnishCameraName('kt51_Inkoo')).toBe('Road 51, Inkoo');
    expect(finnishCameraName('Tie 170 Vuosaari Itäväylä')).toBe('Tie 170 Vuosaari Itäväylä');
    expect(finnishCameraName('TEST_vt20_Oulu')).toBeUndefined();
  });

  it('keeps working stations, prefers a view along the road', () => {
    const r = parseFinland({ features: [station(), station({ collectionStatus: 'REMOVED' }), station({ state: 'FAULT_DOUBT' }), { junk: true }] });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ id: 'fi-C0150301', name: 'Road 51, Inkoo', region: 'Finland', every: 600 });
    expect(r.items[0].imageUrl).toBe('https://weathercam.digitraffic.fi/C0150301.jpg');
    expect(r.rejected).toBe(1);
    expect(isCameraId('fi-C0150301')).toBe(true);
    expect(isCameraId('fi-C01503011')).toBe(false);
    expect(validFiImage('https://weathercam.digitraffic.fi/C0150301.jpg?x=1')).toBeUndefined();
    expect(validFiImage('https://weathercam.digitraffic.fi/secret/C0150301.jpg')).toBeUndefined();
  });
});

describe('British Columbia highway cameras', () => {
  const now = Date.parse('2026-12-10T06:00:00Z');
  const cam = (over: Record<string, unknown> = {}) => ({
    id: 630,
    name: 'Playmor Junction - S',
    orientation: 'S',
    region_name: 'Southern Interior',
    location: { type: 'Point', coordinates: [-117.535861, 49.441787] },
    is_on: true,
    should_appear: true,
    marked_stale: false,
    marked_delayed: false,
    update_period_mean: 856,
    last_update_modified: '2026-12-09T23:04:48-07:00',
    ...over,
  });
  it('keeps working, recently updated cameras', () => {
    const r = parseBc([cam(), cam({ id: 631, is_on: false }), cam({ id: 632, marked_stale: true }), cam({ id: 633, last_update_modified: '2026-12-08T00:00:00Z' }), cam({ id: -1 })], now);
    expect(r.items.map((i) => i.id)).toEqual(['bc-630']);
    expect(r.items[0]).toMatchObject({ region: 'Southern Interior, British Columbia', every: 856, imageUrl: 'https://www.drivebc.ca/images/630.jpg' });
    expect(r.rejected).toBe(1);
    expect(isCameraId('bc-630')).toBe(true);
    expect(validBcImage('https://www.drivebc.ca/images/630.jpg?x=1')).toBeUndefined();
    expect(() => parseBc({ nope: true })).toThrow();
  });
});

describe('live satellite pictures', () => {
  const now = Date.parse('2026-12-10T05:00:00Z');

  it('reads the newest time from GIBS', () => {
    const xml = '<Domains><DimensionDomain><Domain>2026-12-10/2026-12-10T04:10:00Z/PT10M,2026-12-10T04:30:00Z/2026-12-10T04:30:00Z/PT10M</Domain></DimensionDomain></Domains>';
    expect(new Date(latestGibsTime(xml, now)!).toISOString()).toBe('2026-12-10T04:30:00.000Z');
    expect(latestGibsTime('<Domain>2026-12-09T20:00:00Z/2026-12-09T21:00:00Z/PT10M</Domain>', now)).toBeUndefined();
    expect(latestGibsTime('<Domain>2026-12-10T09:00:00Z/2026-12-10T09:00:00Z/PT10M</Domain>', now)).toBeUndefined();
  });

  it('uses the hourly Meteosat picture, which is open data', () => {
    const xml = '<Layer><Dimension name="time" default="2026-12-10T04:40:00Z" units="ISO8601">…</Dimension></Layer>';
    expect(new Date(latestHourlyWmsTime(xml, now)!).toISOString()).toBe('2026-12-10T04:00:00.000Z');
  });

  it('writes and reads times for tile addresses strictly', () => {
    const t = Date.parse('2026-12-10T04:30:00Z');
    expect(compactTime(t)).toBe('20261210T0430Z');
    expect(parseCompactTime('20261210T0430Z')).toBe(t);
    expect(parseCompactTime('2026-12-10T04:30Z')).toBeUndefined();
  });

  it('builds tile addresses only for NASA GIBS or this server', () => {
    const t = Date.parse('2026-12-10T04:00:00Z');
    for (const sat of GEO_SATS) {
      const url = new URL(tileAddress(sat, t, 3, 4, 2), 'https://marsad.example');
      expect(['gibs.earthdata.nasa.gov', 'marsad.example']).toContain(url.hostname);
    }
    expect(tileAddress(GEO_SATS.find((s) => s.id === 'meteosat')!, t, 3, 4, 2)).toBe('/api/geo/meteosat/20261210T0400Z/3/4/2.png');
  });

  it('relays only the current Meteosat picture, inside its band, to a sensible zoom', async () => {
    _resetGeoTiles();
    const t = Date.parse('2026-12-10T05:00:00Z');
    const io = { id: 'meteosat-io' as const, time: t, west: 20, east: 100 };
    expect(tileInBand(io, 2, 2, 1)).toBe(true);
    expect(tileInBand(io, 2, 0, 1)).toBe(false);
    expect(tileInBand(io, 7, 90, 50)).toBe(false);
    expect(tileInBand(io, 2, 4, 1)).toBe(false);
    expect(currentImage('meteosat-io', '20261210T0500Z')).toBeUndefined();
    const app = createApp({ config, store: new SourceStore() });
    expect((await app.request('/api/geo/meteosat-io/20261210T0500Z/2/2/1.png')).status).toBe(404);
    expect((await app.request('/api/geo/goes-east/20261210T0500Z/2/1/1.png')).status).toBe(404);
    expect((await app.request('/api/geo/meteosat/..%2f/2/2/1.png')).status).toBe(404);
  });

  it('stitches the satellites into bands that never overlap', () => {
    for (const hour of [0, 3, 6, 9, 12, 15, 18, 21]) {
      const t = Date.UTC(2026, 11, 10, hour);
      const plan = planMosaic({ 'goes-west': t, 'goes-east': t, meteosat: t, 'meteosat-io': t, himawari: t }).sort((a, b) => a.west - b.west);
      expect(plan[0].west).toBe(-180);
      for (let i = 1; i < plan.length; i += 1) expect(plan[i].west).toBeGreaterThanOrEqual(plan[i - 1].east);
      for (const img of plan) expect(parseBand(bandKey(img.west, img.east))).toEqual([img.west, img.east]);
    }
  });

  it('uses daylight-only satellites only while it is day beneath them', () => {
    const morningInDubai = Date.UTC(2026, 11, 10, 6); // 10:00 in the Gulf, 15:00 in Tokyo
    const ids = (t: number) => planMosaic({ meteosat: t, 'meteosat-io': t, himawari: t }).map((i) => i.id);
    expect(daylightAt(morningInDubai, 45.5)).toBe(true);
    expect(ids(morningInDubai)).toEqual(['meteosat', 'meteosat-io', 'himawari']);
    const midnightUtc = Date.UTC(2026, 11, 10, 0); // 03:00 in the Gulf, 09:00 in Tokyo
    expect(ids(midnightUtc)).toEqual(['meteosat', 'himawari']);
    const eveningUtc = Date.UTC(2026, 11, 10, 18); // night over both
    expect(ids(eveningUtc)).toEqual(['meteosat']);
    expect(planMosaic({ meteosat: eveningUtc })[0].east).toBe(80);
  });

  it('refuses malformed bands in tile addresses', () => {
    expect(parseBand('-37.5_20')).toEqual([-37.5, 20]);
    for (const bad of ['20_-37.5', '-200_0', '0_181', '1e3_2', '0_20_30', '']) expect(parseBand(bad), bad).toBeUndefined();
  });

  it('cuts tiles to the band', () => {
    expect(tileLongitudes(0, 0)).toEqual([-180, 180]);
    expect(keepColumns(0, 0, -180, 180)).toEqual([0, 256]);
    expect(keepColumns(1, 0, 0, 90)).toBeNull();
    expect(keepColumns(1, 1, 0, 90)).toEqual([0, 128]);
    expect(keepColumns(2, 2, -37.5, 75)).toEqual([0, 213]);
    expect(keepColumns(2, 1, -37.5, 75)).toEqual([149, 256]);
  });
});

describe('more open cameras', () => {
  it('reads Spain (DGT DATEX II) and refuses other image hosts', async () => {
    const { parseSpain, validEsImage } = await import('../server/sources/cameras-more');
    const dev = (id: string, url: string, lat = '42.2624') => `<ns2:device xsi:type="fse:ExtendedDevice" id="${id}"><ns2:typeOfDevice>camera</ns2:typeOfDevice><ns2:pointLocation><loc:supplementaryPositionalDescription><loc:roadInformation><loc:roadDestination>VILLANUEVA DE LA SERENA</loc:roadDestination><loc:roadName>A-62</loc:roadName></loc:roadInformation></loc:supplementaryPositionalDescription><loc:tpegPointLocation><loc:point><loc:pointCoordinates><loc:latitude>${lat}</loc:latitude><loc:longitude>-3.9403</loc:longitude></loc:pointCoordinates><loc:_tpegNonJunctionPointExtension><loc:extendedTpegNonJunctionPoint><lse:kilometerPoint>25.3</lse:kilometerPoint><lse:province>BURGOS</lse:province></loc:extendedTpegNonJunctionPoint></loc:_tpegNonJunctionPointExtension></loc:point></loc:tpegPointLocation></ns2:pointLocation><fse:deviceUrl>${url}</fse:deviceUrl></ns2:device>`;
    const xml = `<?xml version="1.0"?><d2:payload xmlns:d2="a" xmlns:ns2="b" xmlns:loc="c" xmlns:lse="d" xmlns:fse="e">${dev('176130', 'https://etraffic.dgt.es/camarasEtraffic/176130.jpg')}${dev('2', 'https://evil.example/x.jpg')}${dev('3', 'https://etraffic.dgt.es/camarasEtraffic/3.jpg', '95')}</d2:payload>`;
    const r = parseSpain(xml);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ id: 'es-176130', name: 'A-62, km 25.3, towards Villanueva de la Serena', region: 'Burgos, Spain' });
    expect(r.rejected).toBe(2);
    expect(validEsImage('https://etraffic.dgt.es/camarasEtraffic/../x.jpg')).toBeUndefined();
    expect(() => parseSpain('<!DOCTYPE x [<!ENTITY a "b">]><x/>')).toThrow();
  });

  it('reads New York City, Washington, Iowa, Iceland, Toronto and New Zealand', async () => {
    const m = await import('../server/sources/cameras-more');
    const nyc = m.parseNyc([
      { id: '2be7f4d2-3a72-45ba-95ad-b526643ef248', name: 'West Street @ Intrepid', latitude: 40.76, longitude: -73.99, area: 'Manhattan', isOnline: 'true', imageUrl: 'https://webcams.nyctmc.org/api/cameras/2be7f4d2-3a72-45ba-95ad-b526643ef248/image' },
      { id: '00000000-0000-0000-0000-000000000000', name: 'Swapped', latitude: 40.7, longitude: -73.9, isOnline: 'true', imageUrl: 'https://webcams.nyctmc.org/api/cameras/2be7f4d2-3a72-45ba-95ad-b526643ef248/image' },
      { id: '11111111-1111-1111-1111-111111111111', name: 'Off', latitude: 40.7, longitude: -73.9, isOnline: 'false', imageUrl: 'https://webcams.nyctmc.org/api/cameras/11111111-1111-1111-1111-111111111111/image' },
    ]);
    expect(nyc.items.map((c) => c.id)).toEqual(['nyc-2be7f4d2-3a72-45ba-95ad-b526643ef248']);
    expect(nyc.rejected).toBe(1);

    const wa = m.parseWsdot({ cameras: { items: [
      { id: 9818, url: 'https://images.wsdot.wa.gov/airports/anafuel.jpg', title: 'Anacortes', roadName: 'Airports', direction: 'W', lat: 48.49, lon: -122.66 },
      { id: 9819, url: 'https://flyykm.com/apps/webcam/', title: 'Third party', roadName: 'Airports', lat: 46.5, lon: -120.5 },
    ] } });
    expect(wa.items.map((c) => c.id)).toEqual(['wa-9818']);

    const ia = m.parseIowa({ features: [
      { attributes: { FID: 990732, Desc_: 'DM - I-235 @ MM 9.8 (E 14th St)', ImageURL: 'https://atmsqf.iowadot.gov/SNAPSHOTS/PUBLIC/Metro/dmtv05hd.jpeg', latitude: 41.59, longitude: -93.59, REGION: 'Des Moines' } },
      { attributes: { FID: 2, Desc_: 'x', ImageURL: 'https://atmsqf.iowadot.gov/private/x.jpg', latitude: 41.5, longitude: -93.5 } },
    ] });
    expect(ia.items).toHaveLength(1);
    expect(ia.items[0].name).toBe('I-235 @ MM 9.8 (E 14th St)');

    const is = m.parseIceland([
      { Maelist_nr: 7001, Myndavel: 'Hellisheiði', Skyring: 'Hellisheiði séð til vesturs', Slod: 'https://www.vegagerdin.is/vgdata/vefmyndavelar/hellisheidi_1.jpg', Breidd: 64.01, Lengd: -21.34 },
      { Maelist_nr: 7001, Myndavel: 'Hellisheiði', Skyring: 'again', Slod: 'https://www.vegagerdin.is/vgdata/vefmyndavelar/hellisheidi_1.jpg', Breidd: 64.01, Lengd: -21.34 },
    ]);
    expect(is.items.map((c) => c.id)).toEqual(['is-hellisheidi_1']);

    const to = m.parseToronto([
      { REC_ID: '8001', IMAGEURL: 'https://opendata.toronto.ca/transportation/tmc/rescucameraimages/CameraImages/loc8001.jpg', MAINROAD: 'YORK ST', CROSSROAD: 'BREMNER BLVD', geometry: '{"coordinates": [[-79.38, 43.64]], "type": "MultiPoint"}' },
      { REC_ID: '8002', IMAGEURL: 'https://opendata.toronto.ca/elsewhere/loc8002.jpg', MAINROAD: 'A', geometry: '{"coordinates": [[-79.38, 43.64]]}' },
    ]);
    expect(to.items).toHaveLength(1);
    expect(to.items[0]).toMatchObject({ id: 'to-8001', name: 'York St at Bremner Blvd', lat: 43.64, lon: -79.38 });

    const nz = m.parseNz('<?xml version="1.0"?><response><camera><id>714</id><name>SH1 Tinwald</name><imageUrl>/camera/714.jpg</imageUrl><latitude>-43.91</latitude><longitude>171.72</longitude><offline>false</offline><underMaintenance>false</underMaintenance><region><name>Canterbury</name></region></camera><camera><id>715</id><name>Off</name><imageUrl>/camera/715.jpg</imageUrl><latitude>-43.9</latitude><longitude>171.7</longitude><offline>true</offline></camera><camera><id>716</id><name>Elsewhere</name><imageUrl>//evil.example/x.jpg</imageUrl><latitude>-43.9</latitude><longitude>171.7</longitude></camera></response>');
    expect(nz.items.map((c) => [c.id, c.imageUrl, c.region])).toEqual([['nz-714', 'https://trafficnz.info/camera/714.jpg', 'Canterbury, New Zealand']]);
    expect(nz.rejected).toBe(1);
  });

  it('takes Delaware as live video only, on its own host', async () => {
    const { parseDelaware } = await import('../server/sources/cameras-more');
    const r = parseDelaware({ videoCameras: [
      { id: 'KCAM001', title: 'DE 1 @ MILFORD NECK RD', county: 'Kent', lat: 38.99, lon: -75.44, enabled: true, status: 'Active', urls: { m3u8s: 'https://video.deldot.gov:443/live/KCAM001.stream/playlist.m3u8' } },
      { id: 'KCAM002', title: 'Elsewhere', lat: 38.9, lon: -75.4, enabled: true, status: 'Active', urls: { m3u8s: 'https://evil.example/live/KCAM002.stream/playlist.m3u8' } },
      { id: 'KCAM003', title: 'Off', lat: 38.9, lon: -75.4, enabled: false, urls: {} },
    ] });
    expect(r.items).toEqual([
      expect.objectContaining({ id: 'de-KCAM001', name: 'DE 1 @ Milford Neck Rd', region: 'Kent County, Delaware', streamUrl: 'https://video.deldot.gov/live/KCAM001.stream/playlist.m3u8', live: true, videoOnly: true }),
    ]);
    expect(r.items[0].imageUrl).toBeUndefined();
    expect(r.rejected).toBe(1);
  });

  it('knows the new camera ids and nothing near them', () => {
    for (const id of ['es-176130', 'nyc-2be7f4d2-3a72-45ba-95ad-b526643ef248', 'wa-9818', 'ia-59673207', 'is-hellisheidi_1', 'to-8001', 'nz-714', 'de-KCAM001']) expect(isCameraId(id)).toBe(true);
    for (const id of ['es-1a', 'nyc-../x', 'wa-', 'is-../../etc', 'de-kcam001', 'nz-1234567']) expect(isCameraId(id)).toBe(false);
  });

  it('passes on PNG stills as well as JPEG, and nothing else', async () => {
    const { stillType } = await import('../server/sources/cameras');
    expect(stillType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(stillType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(stillType(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeUndefined();
  });
});

describe('Lithuania', () => {
  it('turns LKS-94 into latitude and longitude', async () => {
    const { lks94ToLatLon } = await import('../server/sources/cameras-more');
    const [lat, lon] = lks94ToLatLon(576154, 6056867); // A1, 10 km east of Vilnius
    expect(lat).toBeCloseTo(54.6426, 3);
    expect(lon).toBeCloseTo(25.1798, 3);
    const [lat0, lon0] = lks94ToLatLon(500000, 6000000); // on the central meridian
    expect(lon0).toBeCloseTo(24, 6);
    expect(lat0).toBeGreaterThan(54);
  });

  it('only takes the image address built from the camera id, and skips stale cameras', async () => {
    const { parseLithuania } = await import('../server/sources/cameras-more');
    const now = 1_800_000_000_000;
    const r = parseLithuania(
      [
        { id: 72, name: 'Vilnius A1 10,04', roadName: 'Vilnius–Kaunas–Klaipėda', date: now - 60_000, image: 'https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=72', x: 576154, y: 6056867 },
        { id: 73, name: 'Swapped', date: now, image: 'https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=1&x=evil', x: 576154, y: 6056867 },
        { id: 74, name: 'Off grid', date: now, image: 'https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=74', x: 1, y: 2 },
        { id: 75, name: 'Stale', date: now - 7 * 3600_000, image: 'https://eismoinfo.lt/eismoinfo-backend/image-provider/camera/last?id=75', x: 576154, y: 6056867 },
      ],
      now,
    );
    expect(r.items.map((c) => c.id)).toEqual(['lt-72']);
    expect(r.rejected).toBe(2);
  });
});

describe('Austin, Calgary and Seattle', () => {
  it('takes Austin cameras that are switched on, with the picture address built from the id', async () => {
    const { parseAustin } = await import('../server/sources/cameras-more');
    const cam = (id: string, extra: Record<string, unknown> = {}) => ({
      camera_id: id,
      location_name: ' BEN WHITE BLVD SVRD / LAMAR BLVD SVRD',
      camera_status: 'TURNED_ON',
      screenshot_address: `https://cctv.austinmobility.io/image/${id}.jpg`,
      location: { type: 'Point', coordinates: [-97.7967, 30.2337] },
      ...extra,
    });
    const r = parseAustin([
      cam('229'),
      cam('230', { camera_status: 'REMOVED' }),
      cam('231', { screenshot_address: 'https://cctv.austinmobility.io/image/999.jpg' }),
      cam('232', { screenshot_address: 'https://evil.example/image/232.jpg' }),
      cam('233', { location: { coordinates: [0, 0] } }),
    ]);
    expect(r.items).toEqual([
      expect.objectContaining({ id: 'atx-229', name: 'Ben White Blvd Service Rd / Lamar Blvd Service Rd', region: 'Austin, Texas', imageUrl: 'https://cctv.austinmobility.io/image/229.jpg' }),
    ]);
    expect(r.rejected).toBe(3);
  });

  it('takes Calgary cameras by their picture number, once each', async () => {
    const { parseCalgary } = await import('../server/sources/cameras-more');
    const cam = (url: string) => ({ camera_url: { url, description: 'Camera' }, quadrant: 'SW/SE', camera_location: 'Glenmore Trail / Macleod Trail S', point: { type: 'Point', coordinates: [-114.0716, 50.994] } });
    const r = parseCalgary([cam('https://trafficcam.calgary.ca/loc0.jpg'), cam('https://trafficcam.calgary.ca/loc0.jpg'), cam('https://trafficcam.calgary.ca.evil.example/loc1.jpg'), cam('https://trafficcam.calgary.ca/loc2.jpg?next=https://evil.example/')]);
    expect(r.items.map((c) => [c.id, c.region, c.imageUrl])).toEqual([['yyc-0', 'SW/SE, Calgary', 'https://trafficcam.calgary.ca/loc0.jpg']]);
    expect(r.rejected).toBe(3);
  });

  it('takes the city’s own Seattle cameras and leaves the state’s to WSDOT', async () => {
    const { parseSeattle } = await import('../server/sources/cameras-more');
    const r = parseSeattle({
      Features: [
        {
          PointCoordinate: [47.5268, -122.3928],
          Cameras: [
            { Id: 'CMR-0112', Description: 'Fauntleroy Way SW & SW Cloverdale St', ImageUrl: 'Fauntleroy_SW_Cloverdale_NS.jpg', Type: 'sdot' },
            { Id: 'SR99Raye', Description: 'SR-99 @ Raye St', ImageUrl: '099vc03415.jpg', Type: 'wsdot' },
            { Id: 'CMR-0113', Description: 'Elsewhere', ImageUrl: '../../evil.jpg', Type: 'sdot' },
            { Id: 'CMR-0114', Description: 'Elsewhere', ImageUrl: 'https://evil.example/x.jpg', Type: 'sdot' },
          ],
        },
      ],
    });
    expect(r.items.map((c) => [c.id, c.imageUrl])).toEqual([['sea-CMR-0112', 'https://www.seattle.gov/trafficcams/images/Fauntleroy_SW_Cloverdale_NS.jpg']]);
    expect(r.rejected).toBe(2);
  });

  it('knows the new ids and nothing near them', () => {
    for (const id of ['atx-229', 'yyc-0', 'sea-CMR-0112']) expect(isCameraId(id)).toBe(true);
    for (const id of ['atx-x', 'yyc-12345', 'sea-../x']) expect(isCameraId(id)).toBe(false);
  });
});

describe('Oregon, Maryland, the 511 services and Queensland', () => {
  it('takes Oregon pictures by their checked, encoded file names', async () => {
    const { parseOregon } = await import('../server/sources/cameras-more');
    const cam = (id: number, filename: string, extra: Record<string, unknown> = {}) => ({ attributes: { cameraId: id, publishedImageId: id, filename, latitude: 44.98, longitude: -122.99, route: 'I-5   ', title: 'I-5 Salem at Exit 258', ...extra } });
    const r = parseOregon({ features: [cam(651, 'HayesvilleInterch-S_pid651.jpg'), cam(654, 'Snake River_pid654.JPG'), cam(1504, 'I-5@Goshen_pid1504.jpg'), cam(1, '../../etc/passwd.jpg'), cam(2, 'x.jpg?next=evil'), cam(651, 'dupe.jpg')] });
    expect(r.items.map((c) => [c.id, c.imageUrl, c.region])).toEqual([
      ['or-651', 'https://tripcheck.com/RoadCams/cams/HayesvilleInterch-S_pid651.jpg', 'I-5, Oregon'],
      ['or-654', 'https://tripcheck.com/RoadCams/cams/Snake%20River_pid654.JPG', 'I-5, Oregon'],
      ['or-1504', 'https://tripcheck.com/RoadCams/cams/I-5%40Goshen_pid1504.jpg', 'I-5, Oregon'],
    ]);
    expect(r.rejected).toBe(3);
  });

  it('takes Maryland as live video only, names code-only cameras by place, and marks it for re-encoding', async () => {
    const { parseMaryland, validMdStream } = await import('../server/sources/cameras-more');
    const id = '7a00a1dc01250075004d823633235daa';
    const cam = (extra: Record<string, unknown>) => ({ id, name: 'I-270 & Old Hundred Rd (MD 109)', description: 'I-270 & Old Hundred Rd (MD 109)(CAM 165)', cctvIp: 'strmr5.sha.maryland.gov', lat: 39.2773, lon: -77.3236, commMode: 'ONLINE', opStatus: 'OK', cameraCategories: ['Wash. DC'], ...extra });
    const r = parseMaryland([
      cam({}),
      cam({ id: 'e'.repeat(32), name: '502004', description: 'US 50 AT MD 424' }),
      cam({ id: 'b'.repeat(32), cctvIp: 'evil.example' }),
      cam({ id: 'c'.repeat(32), commMode: 'OFFLINE' }),
      cam({ id: 'd'.repeat(32), opStatus: 'COMM_FAILURE' }),
    ]);
    expect(r.items.map((c) => [c.id.slice(0, 7), c.name, c.region, c.videoOnly, c.reencode])).toEqual([
      ['md-7a00', 'I-270 & Old Hundred Rd (MD 109)', 'Wash. DC, Maryland', true, true],
      ['md-eeee', 'US 50 at MD 424', 'Wash. DC, Maryland', true, true],
    ]);
    expect(r.items[0].streamUrl).toBe(`https://strmr5.sha.maryland.gov/rtplive/${id}/playlist.m3u8`);
    expect(r.rejected).toBe(1);
    expect(validMdStream(`https://strmr5.sha.maryland.gov.evil.example/rtplive/${id}/playlist.m3u8`)).toBeUndefined();
  });

  it('builds 511 pictures from enabled view ids only, and skips the service without a key', async () => {
    const m = await import('../server/sources/cameras-more');
    const r = m.parseIbi(
      [
        { Id: 1, Roadway: 'Seward Highway', Latitude: 60.81, Longitude: -148.97, Location: 'Seward Highway @ Portage Glacier Road MP 78.9', Views: [{ Id: 459, Url: 'https://evil.example/x', Status: 'Enabled', Description: 'North' }, { Id: 460, Status: 'Enabled', Description: 'South' }, { Id: 461, Status: 'Disabled' }] },
        { Id: 2, Roadway: 'Glenn Highway', Latitude: 61.2, Longitude: -149.7, Location: 'Glenn Highway @ Eagle River', Views: [{ Id: 467, Status: 'Enabled', Description: 'N/A' }] },
        { Id: 3, Latitude: 0, Longitude: 0, Location: 'Nowhere', Views: [{ Id: 999, Status: 'Enabled' }] },
      ],
      { prefix: 'ak', host: '511.alaska.gov', region: 'Alaska', publisher: 'Alaska 511' },
    );
    expect(r.items.map((c) => [c.id, c.name, c.imageUrl, c.region])).toEqual([
      ['ak-459', 'Seward Highway @ Portage Glacier Road MP 78.9 (North)', 'https://511.alaska.gov/map/Cctv/459', 'Seward Highway, Alaska'],
      ['ak-460', 'Seward Highway @ Portage Glacier Road MP 78.9 (South)', 'https://511.alaska.gov/map/Cctv/460', 'Seward Highway, Alaska'],
      ['ak-467', 'Glenn Highway @ Eagle River', 'https://511.alaska.gov/map/Cctv/467', 'Glenn Highway, Alaska'],
    ]);
    expect(r.rejected).toBe(1);

    const on = m.MORE_PROVIDERS.find((p) => p.key === 'on')!;
    const qld = m.MORE_PROVIDERS.find((p) => p.key === 'qld')!;
    m.setCameraKeys({});
    expect(on.enabled?.()).toBe(false);
    expect(qld.enabled?.()).toBe(false);
    expect(await on.load()).toEqual({ items: [], rejected: 0 });
    m.setCameraKeys({ ontario: 'k'.repeat(32), queensland: 'q'.repeat(32) });
    expect(on.enabled?.()).toBe(true);
    expect(qld.enabled?.()).toBe(true);
    m.setCameraKeys({});
  });

  it('takes Queensland pictures only from TMR’s own hosts', async () => {
    const { parseQueensland } = await import('../server/sources/cameras-more');
    const cam = (id: number, image_url: string) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [151.9763, -27.5657] }, properties: { id, description: 'Toowoomba - Down the Range - East', direction: 'East', district: 'Darling Downs', locality: 'Toowoomba City', image_url } });
    const r = parseQueensland({ features: [cam(5, 'http://webcams.qldtraffic.qld.gov.au/Darling_Downs/toowoomba_range-east.jpg'), cam(6, 'https://evil.example/x.jpg'), cam(7, 'https://qldtraffic.qld.gov.au/x.jpg?a=b'), cam(8, 'https://qldtraffic.qld.gov.au/page.html')] });
    expect(r.items.map((c) => [c.id, c.imageUrl, c.region])).toEqual([['qld-5', 'https://webcams.qldtraffic.qld.gov.au/Darling_Downs/toowoomba_range-east.jpg', 'Toowoomba City, Queensland']]);
    expect(r.rejected).toBe(3);
  });

  it('re-encodes only flagged full-Baseline streams, and ffmpeg only ever uses pipes', async () => {
    const { needsReencode, FFMPEG_ARGS } = await import('../server/live');
    const master = (codec: string) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=674060,CODECS="${codec}",RESOLUTION=704x480\nchunklist_w1.m3u8\n`;
    expect(needsReencode(master('avc1.420029'), true, true)).toBe(true);
    expect(needsReencode(master('avc1.420029'), false, true)).toBe(false);
    expect(needsReencode(master('avc1.420029'), true, false)).toBe(false);
    expect(needsReencode(master('avc1.42c00c'), true, true)).toBe(false);
    expect(needsReencode(master('avc1.4d0028'), true, true)).toBe(false);
    expect(FFMPEG_ARGS.filter((a) => /^(pipe:|\/|https?:|file:)/.test(a))).toEqual(['pipe:0', 'pipe:1']);
    expect(FFMPEG_ARGS[FFMPEG_ARGS.indexOf('-protocol_whitelist') + 1]).toBe('pipe');
  });

  it('knows the new ids and nothing near them', () => {
    for (const id of ['or-651', `md-${'a'.repeat(32)}`, 'on-815', 'ab-11', 'ak-467', 'id-2403', 'qld-5']) expect(isCameraId(id)).toBe(true);
    for (const id of ['or-x', 'md-abc', 'on-', 'ab-12345678', 'qld-../x', 'ny-1']) expect(isCameraId(id)).toBe(false);
  });
});
