import type { GeoEvent, Severity } from '../../shared/types';
import { inBox, isBox, type Box } from './geo';

export interface WatchArea {
  id: string;
  name: string;
  box: Box;
  /** lowest severity that raises an alert */
  minSeverity: Severity;
  createdAt: number;
}

export interface AreaAlert {
  key: string;
  areaId: string;
  areaName: string;
  event: GeoEvent;
  at: number;
}

export function isWatchAreaList(v: unknown): v is WatchArea[] {
  return (
    Array.isArray(v) &&
    v.length <= 50 &&
    v.every(
      (a) =>
        a &&
        typeof a === 'object' &&
        typeof a.id === 'string' &&
        a.id.length <= 40 &&
        typeof a.name === 'string' &&
        a.name.length <= 60 &&
        isBox(a.box) &&
        [0, 1, 2, 3].includes(a.minSeverity) &&
        typeof a.createdAt === 'number',
    )
  );
}

export function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= 10_000 && v.every((s) => typeof s === 'string' && s.length < 120);
}

/**
 * New events inside watched areas. Only events that started after the area
 * was created count, so drawing an area over a busy fault line does not
 * bury you in last week's tremors.
 */
export function matchAlerts(areas: WatchArea[], events: GeoEvent[], seen: Set<string>): AreaAlert[] {
  const out: AreaAlert[] = [];
  for (const area of areas) {
    for (const e of events) {
      if (e.severity < area.minSeverity) continue;
      if (e.time < area.createdAt) continue;
      if (!inBox(e.lon, e.lat, area.box)) continue;
      const key = `${area.id}|${e.id}`;
      if (seen.has(key)) continue;
      out.push({ key, areaId: area.id, areaName: area.name, event: e, at: Date.now() });
    }
  }
  return out.sort((a, b) => b.event.time - a.event.time);
}

export function newId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function areaGeoJson(area: WatchArea, events: GeoEvent[]): string {
  const [w, s, e, n] = area.box;
  const inside = events.filter((ev) => inBox(ev.lon, ev.lat, area.box));
  const fc = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { kind: 'watch-area', name: area.name },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [w, s],
              [e, s],
              [e, n],
              [w, n],
              [w, s],
            ],
          ],
        },
      },
      ...inside.map((ev) => ({
        type: 'Feature',
        properties: {
          id: ev.id,
          title: ev.title,
          place: ev.place ?? null,
          kind: ev.kind,
          severity: ev.severity,
          magnitude: ev.magnitude ?? null,
          time: new Date(ev.time).toISOString(),
          source: ev.source,
          link: ev.link ?? null,
        },
        geometry: { type: 'Point', coordinates: [ev.lon, ev.lat] },
      })),
    ],
  };
  return JSON.stringify(fc, null, 2);
}
