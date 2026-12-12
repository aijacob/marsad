import { useEffect, useState, useSyncExternalStore } from 'react';
import { loadLog, logEvent } from './lib/activity';
import { Lock } from 'lucide-react';
import { vault } from './lib/vault';
import { sanitizeSettings, type Settings } from './lib/settings';
import { sanitizeLayers, type LayerState } from './components/Layers';
import { isStringList, isWatchAreaList, type WatchArea } from './lib/watch';
import { isMyCameraList, type MyCamera } from './lib/mycams';
import { isPinList, type PinnedCamera } from './lib/pins';
import { isApiKeys, type ApiKeys } from './lib/apikeys';
import { App } from './App';
import { Logo } from './brand/Logo';
import { detectLang, setLang, t } from './lib/i18n';

export interface Saved {
  settings: Settings;
  layers: LayerState;
  range: '24h' | '7d';
  minSeverity: 0 | 1 | 2 | 3;
  inViewOnly: boolean;
  notify: boolean;
  areas: WatchArea[];
  seen: string[];
  mycams: MyCamera[];
  pins: PinnedCamera[];
  apikeys: ApiKeys;
}

export function sanitizePrefs(v: unknown): Omit<Saved, 'areas' | 'seen' | 'mycams' | 'pins' | 'apikeys'> {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    settings: sanitizeSettings(o.settings),
    layers: sanitizeLayers(o.layers),
    range: o.range === '7d' ? '7d' : '24h',
    minSeverity: [0, 1, 2, 3].includes(o.minSeverity as number) ? (o.minSeverity as 0 | 1 | 2 | 3) : 0,
    inViewOnly: o.inViewOnly === true,
    notify: o.notify === true,
  };
}

const isAny = (v: unknown): v is unknown => v !== undefined;

async function loadSaved(): Promise<Saved> {
  const [prefs, areas, seen, mycams, pins, apikeys] = await Promise.all([
    vault.get('prefs', isAny),
    vault.get('areas', isWatchAreaList),
    vault.get('seen', isStringList),
    vault.get('mycams', isMyCameraList),
    vault.get('pins', isPinList),
    vault.get('apikeys', isApiKeys),
  ]);
  return { ...sanitizePrefs(prefs), areas: areas ?? [], seen: seen ?? [], mycams: mycams ?? [], pins: pins ?? [], apikeys: apikeys ?? {} };
}

/**
 * Opens the encrypted store before anything else renders. With a
 * passphrase set, nothing saved is readable (not even the theme) until it
 * is entered.
 */
export function Gate() {
  const state = useSyncExternalStore(
    (fn) => vault.subscribe(fn),
    () => vault.state,
  );
  const [saved, setSaved] = useState<Saved | null>(null);
  const [skip, setSkip] = useState(false);
  const [pass, setPass] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    vault.init().then(() => {
      for (const e of vault.events.splice(0)) logEvent(e.kind, e.detail, e.t);
    });
    logEvent('app.open');
  }, []);

  // After wrong passphrases, the next try has to wait; show how long.
  useEffect(() => {
    if (state !== 'locked') return;
    vault.waitBeforeUnlock().then((ms) => setWaitUntil(ms ? Date.now() + ms : 0));
  }, [state]);
  useEffect(() => {
    if (waitUntil <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waitUntil]);
  const waitLeft = Math.max(0, Math.ceil((waitUntil - now) / 1000));

  useEffect(() => {
    if (state === 'open') {
      loadLog().then(() => {
        for (const e of vault.events.splice(0)) logEvent(e.kind, e.detail, e.t);
      });
      loadSaved().then(setSaved);
    }
    else if (state === 'unavailable') setSaved({ ...sanitizePrefs(null), areas: [], seen: [], mycams: [], pins: [], apikeys: {} });
    else if (state === 'locked') setSaved(null);
  }, [state]);

  if (state === 'locked' && !skip) {
    // The saved language is inside the locked data, so follow the browser here.
    const lang = detectLang();
    setLang(lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    return (
      <div className="gate">
        <form
          className="gate-card"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            const r = await vault.unlock(pass);
            setBusy(false);
            setPass('');
            if (r.ok) {
              logEvent('vault.unlock', r.failuresBefore ? t('after {n} wrong passphrases', { n: r.failuresBefore }) : undefined);
              return;
            }
            // The wrong try itself reaches the log from the vault, on the next unlock.
            if (r.wiped) {
              setError(t('Too many wrong passphrases. As set up, everything saved in this browser has been erased.'));
              setTimeout(() => window.location.reload(), 4000);
              return;
            }
            setWaitUntil(r.waitMs ? Date.now() + r.waitMs : 0);
            setNow(Date.now());
            setError(
              t('That passphrase does not open this browser’s saved data.') +
                (r.left !== undefined ? ` ${t('{n} more wrong tries and everything saved here will be erased.', { n: r.left })}` : ''),
            );
          }}
        >
          <Logo className="gate-logo" />
          <h1 className="gate-title">
            <Lock size={16} aria-hidden="true" /> {t('Marsad is locked')}</h1>
          <p>{t('Your settings, watch areas and cameras are encrypted with your passphrase.')}</p>
          <label>
            <span>{t('Passphrase')}</span>
            <input type="password" autoComplete="current-password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} maxLength={256} />
          </label>
          {error && <p className="field-error" role="alert">{error}</p>}
          {waitLeft > 0 && (
            <p className="fine" role="status">
              {t('Too many wrong passphrases. Try again in {time}.', { time: waitLeft >= 60 ? `${Math.floor(waitLeft / 60)}:${String(waitLeft % 60).padStart(2, '0')}` : t('{n} s', { n: waitLeft }) })}
            </p>
          )}
          <button type="submit" className="btn primary" disabled={busy || !pass || waitLeft > 0}>
            {busy ? t('Unlocking') : t('Unlock')}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setSkip(true);
              setSaved({ ...sanitizePrefs(null), areas: [], seen: [], mycams: [], pins: [], apikeys: {} });
            }}
          >
            {t('Continue without my saved data')}
          </button>
        </form>
      </div>
    );
  }

  if (!saved)
    return (
      <div className="gate" aria-busy="true">
        <Logo className="gate-splash" />
      </div>
    );
  const canSave = state === 'open';
  return <App key={canSave ? 'open' : 'guest'} saved={saved} canSave={canSave} />;
}
