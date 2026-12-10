import type { SourceDef } from '../store.js';
import { SourceStore } from '../store.js';
import { disasterAlerts } from './alerts.js';
import { cameras } from './cameras.js';
import { earthquakes } from './earthquakes.js';
import { geoImagery } from './geo.js';
import { naturalEvents } from './events.js';
import { satellites } from './satellites.js';
import { news } from './news.js';
import { ships } from './ships.js';
import { aurora, radar } from './sky.js';
import { spaceWeather } from './space.js';
import { tsunamiBulletins } from './tsunami.js';
import { weatherWarnings } from './weather.js';

export function createStore(opts: { radar?: boolean; ships?: boolean; news?: boolean; webcams?: boolean } = {}): SourceStore {
  const store = new SourceStore();
  const polled = [
    earthquakes,
    tsunamiBulletins,
    naturalEvents,
    disasterAlerts,
    weatherWarnings,
    cameras,
    satellites,
    aurora,
    geoImagery,
    ...(opts.radar ? [radar] : []),
    ...(opts.ships ? [ships] : []),
    ...(opts.news ? [news] : []),
    spaceWeather,
  ] as SourceDef<unknown>[];
  for (const def of polled) store.register(def);
  // Aircraft are fetched on demand per map area, not on a timer. Registered
  // here so they show up in the health report next to everything else.
  store.register({
    id: 'adsb',
    name: 'Aircraft',
    publisher: 'adsb.lol (ODbL)',
    every: Number.POSITIVE_INFINITY,
    staleAfter: 5 * 60_000,
    load: async () => [],
    onDemand: true,
  });
  if (opts.webcams) {
    // Windy webcams, like aircraft, are fetched per map area.
    store.register({
      id: 'windy',
      name: 'Webcams',
      publisher: 'Windy.com webcams',
      every: Number.POSITIVE_INFINITY,
      staleAfter: 15 * 60_000,
      load: async () => [],
      onDemand: true,
    });
  }
  return store;
}
