import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ImagePlus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { ago, int } from '../lib/format';
import { t, tn } from '../lib/i18n';
import type { MyCamera } from '../lib/mycams';
import { emb } from '../lib/vision/embed';
import { taughtLabels } from '../lib/vision/knowledge';
import { labelName } from '../lib/vision/labels';
import { MODEL_BYTES } from '../lib/vision/models';
import { searchSightings, similarSightings, topLabels, type Sighting } from '../lib/vision/sightings';
import { CropStrip, ZoomView, type ZoomItem } from './ZoomView';
import type { Vision } from '../lib/vision/useVision';

type Range = 'today' | 'week' | 'all';

interface Props {
  vision: Vision;
  cams: MyCamera[];
  lang: 'en' | 'ar';
  now: number;
  query: string;
  onQuery(q: string): void;
}

function since(range: Range, now: number): number | undefined {
  if (range === 'all') return undefined;
  if (range === 'week') return now - 7 * 86_400_000;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Everything one sighting shows, as words. */
function describe(s: Sighting, lang: 'en' | 'ar'): string {
  const parts: string[] = [];
  const counts = new Map<string, number>();
  for (const o of s.objects) {
    const name = o.names?.[0] ?? labelName(o.label, lang);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  for (const [name, n] of counts) parts.push(n > 1 ? `${name} ×${n}` : name);
  for (const v of s.viewNames ?? []) parts.push(v);
  return parts.join(lang === 'ar' ? '، ' : ', ');
}

export function Sightings(p: Props) {
  const { vision, lang, now } = p;
  const [cam, setCam] = useState('');
  const [range, setRange] = useState<Range>('week');
  const [open, setOpen] = useState<string | null>(null);
  const [similar, setSimilar] = useState<{ emb: string; label: string } | null>(null);
  const [learnOpen, setLearnOpen] = useState(false);

  const watching = p.cams.filter((c) => c.vision?.on);
  const filters = { cam: cam || undefined, since: since(range, now) };

  const results = useMemo(() => {
    if (similar) {
      return similarSightings(vision.sightings, emb(similar.emb)).filter(
        ({ s }) => (!filters.cam || s.cam === filters.cam) && (!filters.since || s.last >= filters.since),
      ).map(({ s }) => ({ s, hits: [] as string[] }));
    }
    return searchSightings(vision.sightings, { text: p.query, ...filters });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vision.sightings, p.query, cam, range, similar, now]);
  const chips = useMemo(() => topLabels(results.map((r) => r.s)), [results]);
  const selected = open ? vision.sightings.find((s) => s.id === open) : undefined;

  if (selected) {
    return (
      <SightingView
        s={selected}
        vision={vision}
        lang={lang}
        now={now}
        onBack={() => setOpen(null)}
        onSimilar={(e, label) => {
          setSimilar({ emb: e, label });
          setOpen(null);
        }}
        onPlate={(plate) => {
          setSimilar(null);
          p.onQuery(plate);
          setOpen(null);
        }}
      />
    );
  }

  return (
    <section className="sightings" aria-labelledby="sightings-title">
      <header className="panel-head">
        <h2 id="sightings-title">{t('Sightings')}</h2>
        <span className="soft news-count">{tn(vision.sightings.length, '{n} sighting', '{n} sightings', { n: int(vision.sightings.length) })}</span>
      </header>

      <EngineNote state={vision.engineState} error={vision.engineError} watching={watching.length} />

      {similar ? (
        <p className="similar-note">
          <Sparkles size={14} aria-hidden="true" /> {t('Showing things that look like this {thing}.', { thing: similar.label })}{' '}
          <button type="button" className="link" onClick={() => setSimilar(null)}>
            {t('Back to search')}
          </button>
        </p>
      ) : (
        <label className="news-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={p.query}
            onChange={(e) => p.onQuery(e.target.value)}
            placeholder={t('Search: car, dog, parcel, my van…')}
            aria-label={t('Search what your cameras saw')}
            dir="auto"
          />
        </label>
      )}

      <div className="news-filters">
        <div className="segmented small" role="radiogroup" aria-label={t('When')}>
          {(['today', 'week', 'all'] as Range[]).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}>
              {r === 'today' ? t('Today') : r === 'week' ? t('7 days') : t('All')}
            </button>
          ))}
        </div>
        {p.cams.length > 1 && (
          <select className="small-select" value={cam} onChange={(e) => setCam(e.target.value)} aria-label={t('Camera')}>
            <option value="">{t('All cameras')}</option>
            {p.cams.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {!similar && chips.length > 0 && (
        <div className="news-chips" role="group" aria-label={t('Common sightings')}>
          {chips.map((c) => (
            <button key={c.label} type="button" className="news-chip" aria-pressed={p.query === labelName(c.label, lang)} onClick={() => p.onQuery(p.query === labelName(c.label, lang) ? '' : labelName(c.label, lang))}>
              {labelName(c.label, lang)} <span className="soft">{int(c.count)}</span>
            </button>
          ))}
        </div>
      )}

      {results.length === 0 ? (
        <p className="empty">
          {vision.sightings.length === 0
            ? t('Nothing seen yet. Sightings appear here when a camera with recognition on sees something.')
            : t('No sightings match. Try another word, a longer time, or teach Marsad a new name below.')}
        </p>
      ) : (
        <ul className="sighting-list">
          {results.slice(0, 150).map(({ s, hits }) => (
            <li key={s.id}>
              <button type="button" className="sighting-row" onClick={() => setOpen(s.id)}>
                <img src={s.thumb} alt="" loading="lazy" />
                <span className="sighting-text">
                  <span className="sighting-what" dir="auto">
                    {hits.length ? hits.map((h) => labelName(h, lang)).join(lang === 'ar' ? '، ' : ', ') : describe(s, lang)}
                    {s.objects.some((o) => o.plate && !hits.includes(o.plate.text)) && (
                      <span className="plate-chip" dir="ltr">
                        {s.objects.flatMap((o) => (o.plate && !hits.includes(o.plate.text) ? [o.plate.text] : [])).join(' ')}
                      </span>
                    )}
                  </span>
                  <span className="soft">
                    {s.camName} · {ago(s.time, now)}
                    {s.last - s.time > 90_000 ? ` · ${t('in view for {d}', { d: duration(s.last - s.time) })}` : ''}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="learned">
        <button type="button" className="link" aria-expanded={learnOpen} onClick={() => setLearnOpen((o) => !o)}>
          {learnOpen ? t('Hide what Marsad has learned') : t('What Marsad has learned ({n})', { n: taughtLabels(vision.knowledge).length })}
        </button>
        {learnOpen && <Learned vision={vision} onClear={() => vision.clearHistory()} />}
      </div>
    </section>
  );
}

function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return t('{n} min', { n: m });
  return t('{n} h {m} min', { n: Math.floor(m / 60), m: m % 60 });
}

function EngineNote({ state, error, watching }: { state: Vision['engineState']; error: string; watching: number }) {
  if (watching === 0) {
    return <p className="fine">{t('Turn on “Recognise objects” for one of your cameras (Layers, My cameras). It runs in this browser; pictures never leave your device.')}</p>;
  }
  if (state === 'loading') return <p className="fine">{t('Starting recognition. The first time, this browser downloads the models ({mb} MB) from this server.', { mb: Math.round(MODEL_BYTES / 1e6) })}</p>;
  if (state === 'error') return <p className="field-error">{t('Recognition could not start: {why}', { why: error })}</p>;
  return null;
}

function Learned({ vision, onClear }: { vision: Vision; onClear(): void }) {
  const labels = taughtLabels(vision.knowledge);
  const corrections = vision.knowledge.examples.filter((e) => e.label.startsWith('not:')).length;
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const files = useRef<HTMLInputElement>(null);

  return (
    <div className="learned-body">
      {labels.length === 0 ? (
        <p className="fine">{t('Nothing yet. Open a sighting and name what you see, like “my van” or “parcel”, or teach from photos below.')}</p>
      ) : (
        <ul className="learned-list">
          {labels.map((l) => {
            const pics = vision.knowledge.examples.filter((e) => e.label === l.label && e.kind === 'pos' && e.thumb).slice(-4);
            return (
              <li key={l.label}>
                <span className="learned-pics" aria-hidden="true">
                  {pics.map((e) => (
                    <img key={e.id} src={e.thumb} alt="" />
                  ))}
                </span>
                <span className="learned-name" dir="auto">
                  {l.label}
                  <span className="soft">
                    {' '}
                    {tn(l.pos, '{n} example', '{n} examples', { n: l.pos })}
                    {l.neg ? `, ${tn(l.neg, '{n} correction', '{n} corrections', { n: l.neg })}` : ''}
                    {l.scope === 'view' ? ` · ${t('whole view')}` : ''}
                  </span>
                </span>
                <button type="button" className="icon-btn" onClick={() => vision.forget(l.label)} aria-label={t('Forget {name}', { name: l.label })}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {corrections > 0 && <p className="fine">{tn(corrections, '{n} correction to the built-in detector.', '{n} corrections to the built-in detector.', { n: corrections })}</p>}

      <form
        className="area-form teach-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const list = [...(files.current?.files ?? [])];
          if (!name.trim() || !list.length) return;
          setBusy(true);
          setMsg('');
          const r = await vision.teachPhotos(list, name);
          setBusy(false);
          setMsg(
            r.used
              ? tn(r.used, 'Learned from {n} photo.', 'Learned from {n} photos.', { n: r.used }) + (r.people ? ` ${t('Photos of people were skipped.')}` : '')
              : r.people
                ? t('Those photos show people, and Marsad does not learn to recognise people.')
                : t('Those photos could not be used.'),
          );
          if (r.used && files.current) files.current.value = '';
        }}
      >
        <span className="field-label">
          <ImagePlus size={14} aria-hidden="true" /> {t('Teach from photos')}
        </span>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t('Name, e.g. my van')} aria-label={t('Name')} dir="auto" />
        <input ref={files} type="file" accept="image/*" multiple aria-label={t('Photos')} />
        <button type="submit" className="btn small" disabled={busy || !name.trim()}>
          {busy ? t('Learning…') : t('Teach')}
        </button>
        {msg && <p className="fine tight">{msg}</p>}
        <p className="fine tight">{t('Photos are read in this browser and never uploaded. Three to ten photos from different angles work best.')}</p>
      </form>
      <button type="button" className="link danger-link" onClick={onClear}>
        {t('Delete all sightings')}
      </button>
    </div>
  );
}

function SightingView({ s, vision, lang, now, onBack, onSimilar, onPlate }: { s: Sighting; vision: Vision; lang: 'en' | 'ar'; now: number; onBack(): void; onSimilar(emb: string, label: string): void; onPlate(plate: string): void }) {
  const [focus, setFocus] = useState<number | null>(null);
  // Objects first, then the plates read on them, as places to zoom to.
  const items: ZoomItem[] = useMemo(
    () => [
      ...s.objects.map((o) =>
        o.label === 'number plate' && o.plate
          ? { box: o.plate.box, label: o.plate.text, crop: o.plate.crop, cropBox: o.plate.cropBox ?? o.plate.box, tone: 'plate' as const }
          : { box: o.box, label: o.names?.[0] ?? labelName(o.label, lang), crop: o.crop, cropBox: o.cropBox, tone: o.label === 'person' ? ('person' as const) : undefined },
      ),
      ...s.objects.flatMap((o) => (o.plate && o.label !== 'number plate' ? [{ box: o.plate.box, label: o.plate.text, crop: o.plate.crop, cropBox: o.plate.cropBox ?? o.plate.box, tone: 'plate' as const }] : [])),
    ],
    [s, lang],
  );
  const plateIndex = (i: number) =>
    s.objects[i].label === 'number plate' ? i : s.objects.length + s.objects.slice(0, i).filter((o) => o.plate && o.label !== 'number plate').length;
  const [naming, setNaming] = useState<number | 'view' | null>(null);
  const [name, setName] = useState('');
  const [done, setDone] = useState('');
  const known = taughtLabels(vision.knowledge);

  const submit = async () => {
    if (naming === null || !name.trim()) return;
    const ok = naming === 'view' ? await vision.teachView(s, name) : await vision.teachObject(s, naming, name);
    if (ok) setDone(t('Learned “{name}”. Marsad will look for it from now on, and has checked past sightings too.', { name: name.trim() }));
    setNaming(null);
    setName('');
  };

  return (
    <section className="sightings" aria-label={t('Sighting')}>
      <header className="panel-head">
        <button type="button" className="link" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" className="flip-rtl" /> {t('All sightings')}
        </button>
      </header>
      <ZoomView frame={s.thumb} alt={t('What {camera} saw', { camera: s.camName })} items={items} focus={focus} onFocus={setFocus} />
      <CropStrip items={items} focus={focus} onFocus={setFocus} />
      <p className="soft">
        {s.camName} · {ago(s.time, now)}
        {s.last - s.time > 90_000 ? ` · ${t('in view for {d}', { d: duration(s.last - s.time) })}` : ''}
      </p>
      {done && (
        <p className="verify">
          <Check size={15} aria-hidden="true" /> <span>{done}</span>
        </p>
      )}

      <ul className="seen-list">
        {s.objects.map((o, i) => (
          <li key={i}>
            <div className="seen-head">
              <span dir="auto">
                <strong>{labelName(o.label, lang)}</strong> <span className="soft">{Math.round(o.score * 100)}%</span>
                {o.names?.map((n) => (
                  <span key={n} className="seen-name">
                    {n}
                    <button type="button" className="icon-btn tiny" onClick={() => vision.teachObject(s, i, n, 'pos')} aria-label={t('Yes, this is {name}', { name: n })} title={t('Right')}>
                      <Check size={13} aria-hidden="true" />
                    </button>
                    <button type="button" className="icon-btn tiny" onClick={() => vision.teachObject(s, i, n, 'neg')} aria-label={t('No, this is not {name}', { name: n })} title={t('Wrong')}>
                      <X size={13} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </span>
            </div>
            {o.plate && (
              <div className="plate-row">
                <button type="button" className="plate-crop" onClick={() => setFocus(plateIndex(i))} aria-label={t('Zoom in on plate {plate}', { plate: o.plate.text })}>
                  <img src={o.plate.crop} alt="" />
                </button>
                <span className="plate-text">
                  <strong dir="ltr">{o.plate.text}</strong>
                  <span className="soft">
                    {t('read with {n}% confidence', { n: Math.round(o.plate.confidence * 100) })}
                    {o.plate.region ? ` · ${t('looks like {region}', { region: o.plate.region })}` : ''}
                  </span>
                  <button type="button" className="link" onClick={() => onPlate(o.plate!.text)}>
                    {t('Every sighting of this plate')}
                  </button>
                </span>
              </div>
            )}
            {o.label === 'number plate' ? null : o.label === 'person' ? (
              <p className="fine tight">{t('Marsad notices people but never learns who they are.')}</p>
            ) : naming === i ? (
              <NameInput value={name} onChange={setName} onSubmit={submit} onCancel={() => setNaming(null)} known={known.filter((k) => k.scope === 'object').map((k) => k.label)} />
            ) : (
              <div className="seen-actions">
                {o.crop && (
                  <button type="button" className="link" onClick={() => setFocus(i)}>
                    {t('Zoom in')}
                  </button>
                )}
                <button type="button" className="link" onClick={() => { setNaming(i); setName(''); setDone(''); }}>
                  {t('Name it')}
                </button>
                <button type="button" className="link" onClick={() => onSimilar(o.emb, o.names?.[0] ?? labelName(o.label, lang))} disabled={!o.emb}>
                  {t('Find similar')}
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={async () => {
                    if (await vision.notThis(s, i)) setDone(t('Noted. Marsad will not call things like this a {thing} again.', { thing: labelName(o.label, lang) }));
                  }}
                >
                  {t('Not a {thing}', { thing: labelName(o.label, lang) })}
                </button>
              </div>
            )}
          </li>
        ))}
        <li>
          <div className="seen-head">
            <span>
              <strong>{t('The whole view')}</strong>
              {s.viewNames?.map((n) => (
                <span key={n} className="seen-name">
                  {n}
                  <button type="button" className="icon-btn tiny" onClick={() => vision.teachView(s, n, 'pos')} aria-label={t('Yes, this is {name}', { name: n })}>
                    <Check size={13} aria-hidden="true" />
                  </button>
                  <button type="button" className="icon-btn tiny" onClick={() => vision.teachView(s, n, 'neg')} aria-label={t('No, this is not {name}', { name: n })}>
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </span>
          </div>
          {naming === 'view' ? (
            <NameInput value={name} onChange={setName} onSubmit={submit} onCancel={() => setNaming(null)} known={known.filter((k) => k.scope === 'view').map((k) => k.label)} />
          ) : (
            <div className="seen-actions">
              <button type="button" className="link" onClick={() => { setNaming('view'); setName(''); setDone(''); }}>
                {t('Name this view, like “gate open”')}
              </button>
            </div>
          )}
        </li>
      </ul>
    </section>
  );
}

function NameInput({ value, onChange, onSubmit, onCancel, known }: { value: string; onChange(v: string): void; onSubmit(): void; onCancel(): void; known: string[] }) {
  return (
    <form
      className="name-input"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <input value={value} onChange={(e) => onChange(e.target.value)} maxLength={40} placeholder={t('my van, parcel, gate open')} list="taught-names" autoFocus dir="auto" aria-label={t('Name')} />
      <datalist id="taught-names">
        {known.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      <button type="submit" className="btn small primary" disabled={!value.trim()}>
        {t('Teach')}
      </button>
      <button type="button" className="link" onClick={onCancel}>
        {t('Cancel')}
      </button>
    </form>
  );
}
