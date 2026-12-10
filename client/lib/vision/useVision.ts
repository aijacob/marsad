import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MyCamera } from '../mycams';
import { logEvent } from '../activity';
import { SIGHTING_SHARDS, vault } from '../vault';
import { newId } from '../watch';
import { emb, toB64 } from './embed';
import { closeStreams, engine, grabFrame, type EngineState, type RawObject } from './engine';
import { plateKey } from './plates';
import { cleanLabel, EMPTY_KNOWLEDGE, forgetExample, forgetLabel, isKnowledge, learn, type Example, type Knowledge } from './knowledge';
import { addSighting, applyKnowledge, isSightingList, type SeenObject, type Sighting } from './sightings';

export type CamVisionStatus = { state: 'waiting' | 'watching' | 'blocked' | 'open-to-watch' | 'error'; note?: string; at?: number; ms?: number };

export interface VisionAlert {
  cam: MyCamera;
  labels: string[];
  sighting: Sighting;
}

const MIN_SCORE = 0.4;

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const box4 = (b: [number, number, number, number]) => b.map(r3) as [number, number, number, number];

/** A worker result as stored: numbers rounded, embeddings as text. */
export function toSeen(o: RawObject): SeenObject {
  return {
    label: o.label,
    score: Math.round(o.score * 100) / 100,
    box: box4(o.box),
    emb: o.emb.length ? toB64(o.emb) : '',
    ...(o.crop ? { crop: o.crop, cropBox: o.cropBox ? box4(o.cropBox) : undefined } : {}),
    ...(o.plate ? { plate: { ...o.plate, box: box4(o.plate.box), cropBox: box4(o.plate.cropBox) } } : {}),
  };
}

/** Which of the eight sighting records a sighting lives in. */
function shardOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % SIGHTING_SHARDS.length;
}

function saveShards(list: Sighting[], which: Set<number> | 'all') {
  const parts: Sighting[][] = SIGHTING_SHARDS.map(() => []);
  for (const s of list) parts[shardOf(s.id)].push(s);
  parts.forEach((part, i) => {
    if (which === 'all' || which.has(i)) vault.put(SIGHTING_SHARDS[i], part);
  });
}
const KEEP_DAYS = 14;

/** Cut one object out of a sighting's picture, for the list of examples. */
async function cropThumb(src: string, box: [number, number, number, number] | null, width = 128): Promise<string | undefined> {
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const [x, y, w, h] = box ?? [0, 0, 1, 1];
    const sw = Math.max(1, w * img.naturalWidth);
    const sh = Math.max(1, h * img.naturalHeight);
    const scale = Math.min(1, width / sw);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * scale));
    c.height = Math.max(1, Math.round(sh * scale));
    c.getContext('2d')!.drawImage(img, x * img.naturalWidth, y * img.naturalHeight, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return undefined;
  }
}

export function useVision(opts: { cams: MyCamera[]; canSave: boolean; vaultOpen: boolean; onAlert(a: VisionAlert): void }) {
  const { cams, canSave, vaultOpen } = opts;
  const engineState = useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.state,
  ) as EngineState;
  const [sightings, setSightings] = useState<Sighting[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge>(EMPTY_KNOWLEDGE);
  const [status, setStatus] = useState<Record<string, CamVisionStatus>>({});
  const [loaded, setLoaded] = useState(false);
  const live = useRef({ sightings, knowledge, cams, onAlert: opts.onAlert });
  live.current = { sightings, knowledge, cams, onAlert: opts.onAlert };

  // --- load and save ----------------------------------------------------------
  useEffect(() => {
    if (!vaultOpen || loaded) return;
    let cancelled = false;
    (async () => {
      const [legacy, k, ...parts] = await Promise.all([
        vault.get('sightings', isSightingList),
        vault.get('knowledge', isKnowledge),
        ...SIGHTING_SHARDS.map((n) => vault.get(n, isSightingList)),
      ]);
      if (cancelled) return;
      const all = [...(legacy ?? []), ...parts.flatMap((p) => p ?? [])].sort((a, b) => b.last - a.last);
      if (all.length) setSightings(all);
      if (legacy?.length && canSave) {
        // Move sightings saved before they were split into eight records.
        saveShards(all, 'all');
        vault.put('sightings', []);
      }
      if (k) setKnowledge(k);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [vaultOpen, loaded]);

  // Only the records whose sightings changed are encrypted and written again.
  const savedRef = useRef(new Map<string, Sighting>());
  const dirty = useRef(new Set<number>());
  useEffect(() => {
    if (!loaded) return;
    const prev = savedRef.current;
    const next = new Map(sightings.map((s) => [s.id, s]));
    for (const [id, s] of next) if (prev.get(id) !== s) dirty.current.add(shardOf(id));
    for (const id of prev.keys()) if (!next.has(id)) dirty.current.add(shardOf(id));
    savedRef.current = next;
    if (!canSave || !dirty.current.size) return;
    const t = setTimeout(() => {
      saveShards(live.current.sightings, dirty.current);
      dirty.current = new Set();
    }, 10_000);
    return () => clearTimeout(t);
  }, [sightings, loaded, canSave]);
  useEffect(() => {
    const flush = () => {
      if (canSave && dirty.current.size) saveShards(live.current.sightings, dirty.current);
      dirty.current = new Set();
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [canSave]);

  const saveKnowledge = useCallback(
    (k: Knowledge) => {
      setKnowledge(k);
      if (canSave) vault.put('knowledge', k);
      // What was taught applies to everything already seen, too.
      setSightings((list) => list.map((s) => applyKnowledge(s, k)));
    },
    [canSave],
  );

  // --- watching ----------------------------------------------------------------
  const watched = cams.filter((c) => c.vision?.on);
  const anyOn = watched.length > 0;

  useEffect(() => {
    if (anyOn && engine.state === 'off') engine.start();
    if (!anyOn && engine.state !== 'off') engine.stop();
  }, [anyOn]);

  useEffect(() => {
    closeStreams(new Set(watched.filter((c) => c.kind === 'mjpeg').map((c) => c.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watched.map((c) => c.id + c.kind).join(',')]);

  useEffect(() => {
    if (!anyOn || engineState !== 'ready' || !loaded) return;
    const due = new Map<string, number>();
    let busy = false;
    const tick = async () => {
      if (busy) return;
      const now = Date.now();
      const cam = live.current.cams.find((c) => c.vision?.on && (due.get(c.id) ?? 0) <= now);
      if (!cam) return;
      busy = true;
      due.set(cam.id, now + (cam.vision?.every ?? 15) * 1000);
      try {
        const bitmap = await grabFrame(cam);
        // Look again at least every five minutes even if nothing moved.
        const r = await engine.analyze(cam.id, bitmap, { minScore: MIN_SCORE, quietFor: 5 * 60_000, plates: cam.vision?.plates === true });
        if (r.skipped) {
          setStatus((s) => ({ ...s, [cam.id]: { ...s[cam.id], state: 'watching', at: Date.now() } }));
          return;
        }
        setStatus((s) => ({ ...s, [cam.id]: { state: 'watching', at: Date.now(), ms: r.ms } }));
        if (!r.objects.length) return;
        const raw: Sighting = {
          id: newId(),
          cam: cam.id,
          camName: cam.name,
          time: Date.now(),
          last: Date.now(),
          thumb: r.thumb,
          view: toB64(r.view),
          objects: r.objects.map(toSeen),
        };
        const s = applyKnowledge(raw, live.current.knowledge);
        if (!s.objects.length) return; // everything found was something you said it got wrong
        // The scanner looks at one camera at a time, so this is the only writer.
        const { list, fresh } = addSighting(live.current.sightings, s, KEEP_DAYS);
        live.current.sightings = list;
        setSightings(list);
        const wanted = new Set((cam.vision?.alerts ?? []).map((a) => a.toLowerCase()));
        const wantedPlates = new Set((cam.vision?.alerts ?? []).map(plateKey).filter((k) => k.length >= 3));
        if (fresh && wanted.size) {
          const labels = [
            ...new Set(s.objects.flatMap((o) => [o.label, ...(o.names ?? [])]).concat(s.viewNames ?? [])),
          ].filter((l) => wanted.has(l.toLowerCase()));
          for (const o of s.objects) if (o.plate && wantedPlates.has(plateKey(o.plate.text))) labels.push(o.plate.text);
          if (labels.length) live.current.onAlert({ cam, labels, sighting: s });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const state: CamVisionStatus['state'] =
          msg === 'open' ? 'open-to-watch' : msg === 'loading' ? 'waiting' : /Failed to fetch|NetworkError|cors|tainted|SecurityError/i.test(msg) || err instanceof TypeError ? 'blocked' : 'error';
        setStatus((s) => ({ ...s, [cam.id]: { state, note: state === 'error' ? msg : undefined, at: Date.now() } }));
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [anyOn, engineState, loaded]);

  // --- teaching ------------------------------------------------------------------
  const teachObject = useCallback(
    async (s: Sighting, index: number, rawLabel: string, kind: 'pos' | 'neg' = 'pos') => {
      const o = s.objects[index];
      const label = cleanLabel(rawLabel);
      if (!o || !o.emb || o.label === 'person' || !label) return false;
      const ex: Example = { id: newId(), label, kind, scope: 'object', base: o.label, emb: o.emb, thumb: await cropThumb(s.thumb, o.box), at: Date.now() };
      saveKnowledge(learn(live.current.knowledge, ex));
      logEvent(kind === 'pos' ? 'teach' : 'teach.wrong', `${label} · ${s.camName}`);
      return true;
    },
    [saveKnowledge],
  );

  /** "That is not a dog": the detector's own mistake, remembered. */
  const notThis = useCallback(
    async (s: Sighting, index: number) => {
      const o = s.objects[index];
      if (!o || !o.emb) return false;
      const ex: Example = { id: newId(), label: `not:${o.label}`, kind: 'neg', scope: 'object', base: o.label, emb: o.emb, thumb: await cropThumb(s.thumb, o.box), at: Date.now() };
      saveKnowledge(learn(live.current.knowledge, ex));
      logEvent('teach.not', `${o.label} · ${s.camName}`);
      return true;
    },
    [saveKnowledge],
  );

  const teachView = useCallback(
    async (s: Sighting, rawLabel: string, kind: 'pos' | 'neg' = 'pos') => {
      const label = cleanLabel(rawLabel);
      if (!label) return false;
      const ex: Example = { id: newId(), label, kind, scope: 'view', cam: s.cam, emb: s.view, thumb: await cropThumb(s.thumb, null, 160), at: Date.now() };
      saveKnowledge(learn(live.current.knowledge, ex));
      logEvent('teach.view', `${label} · ${s.camName}`);
      return true;
    },
    [saveKnowledge],
  );

  /** Teach from photos chosen on this device. Returns how many were used. */
  const teachPhotos = useCallback(
    async (files: File[], rawLabel: string): Promise<{ used: number; people: number }> => {
      const label = cleanLabel(rawLabel);
      if (!label) return { used: 0, people: 0 };
      if (!(await engine.start())) return { used: 0, people: 0 };
      let k = live.current.knowledge;
      let used = 0;
      let people = 0;
      for (const f of files.slice(0, 20)) {
        if (!f.type.startsWith('image/') || f.size > 20 * 1024 * 1024) continue;
        try {
          const d = await engine.describe(await createImageBitmap(f));
          if (d.person) {
            people += 1;
            continue;
          }
          k = learn(k, { id: newId(), label, kind: 'pos', scope: 'object', base: d.base || undefined, emb: toB64(d.emb), thumb: d.thumb, at: Date.now() });
          used += 1;
        } catch {
          /* unreadable picture: skip it */
        }
      }
      if (used) saveKnowledge(k);
      logEvent('teach.photos', `${label} · ${used}/${Math.min(files.length, 20)}${people ? ` · ${people} skipped (people)` : ''}`);
      return { used, people };
    },
    [saveKnowledge],
  );

  const forget = useCallback(
    (label: string) => {
      saveKnowledge(forgetLabel(live.current.knowledge, label));
      logEvent('forget', label);
    },
    [saveKnowledge],
  );
  const forgetOne = useCallback(
    (id: string) => {
      const ex = live.current.knowledge.examples.find((e) => e.id === id);
      saveKnowledge(forgetExample(live.current.knowledge, id));
      logEvent('forget', ex ? `${ex.label} · 1` : undefined);
    },
    [saveKnowledge],
  );

  const clearHistory = useCallback(
    (cam?: string) => {
      const next = cam ? live.current.sightings.filter((s) => s.cam !== cam) : [];
      logEvent('sightings.delete', `${live.current.sightings.length - next.length}`);
      live.current.sightings = next;
      setSightings(next);
      if (canSave) saveShards(next, 'all');
    },
    [canSave],
  );

  /** Look now, on demand, and keep the result even if nothing is found. */
  const lookNow = useCallback(async (cam: MyCamera): Promise<string | null> => {
    if (!(await engine.start())) return engine.error;
    try {
      const r = await engine.analyze(cam.id, await grabFrame(cam), { minScore: MIN_SCORE, quietFor: 0, force: true, plates: cam.vision?.plates === true });
      logEvent('look.now', `${cam.name} · ${r.skipped ? 0 : r.objects.length}`);
      if (r.skipped) return null;
      const s = applyKnowledge(
        {
          id: newId(),
          cam: cam.id,
          camName: cam.name,
          time: Date.now(),
          last: Date.now(),
          thumb: r.thumb,
          view: toB64(r.view),
          objects: r.objects.map(toSeen),
        },
        live.current.knowledge,
      );
      setSightings((list) => [s, ...list.filter((x) => x.id !== s.id)].slice(0, 600));
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return msg === 'open' ? 'open' : err instanceof TypeError ? 'blocked' : msg;
    }
  }, []);

  /** Restore from an encrypted backup. */
  const replace = useCallback(
    (data: Record<string, unknown>) => {
      if (isKnowledge(data.knowledge)) {
        setKnowledge(data.knowledge);
        if (canSave) vault.put('knowledge', data.knowledge);
      }
      const restored = [data.sightings, ...SIGHTING_SHARDS.map((n) => data[n])].filter(isSightingList).flat();
      if (restored.length) {
        setSightings(restored);
        if (canSave) saveShards(restored, 'all');
      }
    },
    [canSave],
  );

  return {
    replace,
    engineState,
    engineError: engine.error,
    sightings,
    knowledge,
    status,
    teachObject,
    teachView,
    teachPhotos,
    notThis,
    forget,
    forgetOne,
    clearHistory,
    lookNow,
    embOf: emb,
  };
}

export type Vision = ReturnType<typeof useVision>;
