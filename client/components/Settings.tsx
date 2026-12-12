import { useEffect, useState } from 'react';
import { BellRing, Download, KeyRound, Languages, Lock, MonitorDown, RotateCcw, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { ACCENTS, DEFAULT_SETTINGS, type Accent, type MapStyleId, type Settings as S } from '../lib/settings';
import { makeBackup, passphraseProblem, readBackup } from '../lib/crypto';
import { KEY_RE, KEY_SOURCES, maskKey, type ApiKeys, type KeySource } from '../lib/apikeys';
import { logEvent } from '../lib/activity';
import { ActivityLog } from './ActivityLog';
import { currentLang, t } from '../lib/i18n';
import {
  canPromptInstall,
  isAppleMobile,
  isInstalled,
  onInstallChange,
  promptInstall,
  pushStatus,
  subscribePush,
  testPush,
  unsubscribePush,
  type PushStatus,
} from '../lib/push';
import { vault, type VaultMode, type VaultState } from '../lib/vault';
import { canListen, canSpeak, speak, voices } from '../lib/assistant/speech';

interface Props {
  settings: S;
  vaultState: VaultState;
  vaultMode: VaultMode;
  vaultReason: string;
  /** the server's push key, or null when it does not send alerts */
  pushKey: string | null;
  shipsAvailable: boolean;
  /** the person's own API keys, kept encrypted in this browser */
  apiKeys: ApiKeys;
  /** what each source said about the person's key, if anything went wrong */
  keyErrors: Partial<Record<KeySource, string>>;
  onApiKeys(next: ApiKeys): void;
  onChange(next: S): void;
  onClose(): void;
  onRestore(data: Record<string, unknown>): void;
}

const STYLES: { id: MapStyleId; name: string; note: string }[] = [
  { id: 'ops', name: 'Ops', note: 'City lights from space, glowing coasts' },
  { id: 'holo', name: 'Holo', note: 'Blue Marble imagery under glass' },
  { id: 'ember', name: 'Ember', note: 'Molten coastlines on black' },
  { id: 'chart', name: 'Chart', note: 'Calm and light, for daytime' },
  { id: 'night', name: 'Night', note: 'Plain dark map' },
];

let choiceIds = 0;

function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange(v: T): void;
}) {
  const [id] = useState(() => `choice-${++choiceIds}`);
  return (
    <div className="field">
      <span className="field-label" id={id}>
        {label}
      </span>
      <div className="segmented" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Toggle({ label, note, on, onChange }: { label: string; note?: string; on: boolean; onChange(v: boolean): void }) {
  return (
    <button type="button" className="layer toggle" aria-pressed={on} onClick={() => onChange(!on)}>
      <span className="switch" aria-hidden="true" />
      <span className="layer-text">
        <span className="layer-name">{label}</span>
        {note && <span className="layer-note wrap">{note}</span>}
      </span>
    </button>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/** Install the app and sign this device up for push alerts. */
function DeviceAlerts({ s, pushKey, set }: { s: S; pushKey: string | null; set<K extends keyof S>(k: K, v: S[K]): void }) {
  const [status, setStatus] = useState<PushStatus | 'checking'>('checking');
  const [installable, setInstallable] = useState(canPromptInstall());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'warn'; text: string } | null>(null);

  useEffect(() => onInstallChange(() => setInstallable(canPromptInstall())), []);
  useEffect(() => {
    let alive = true;
    pushStatus(pushKey).then((st) => alive && setStatus(st));
    return () => {
      alive = false;
    };
  }, [pushKey]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
    } catch (err) {
      setNote({ kind: 'warn', text: t((err as Error).message || 'That did not work') });
    } finally {
      setBusy(false);
      setStatus(await pushStatus(pushKey));
    }
  };

  const [level, setLevel] = useState<'severe' | 'tsunami'>(s.pushLevel === 'tsunami' ? 'tsunami' : 'severe');

  return (
    <section>
      <h3>{t('App and alerts')}</h3>
      {isInstalled() ? (
        <p className="fine tight">{t('Marsad is installed on this device.')}</p>
      ) : installable ? (
        <button type="button" className="btn small" onClick={() => promptInstall()}>
          <MonitorDown size={15} aria-hidden="true" /> {t('Install Marsad')}
        </button>
      ) : isAppleMobile() ? (
        <p className="fine tight">{t('To install on iPhone or iPad: tap Share, then Add to Home Screen. Alerts need this step on Apple devices.')}</p>
      ) : (
        <p className="fine tight">{t('Use your browser menu to install Marsad as an app.')}</p>
      )}

      {status === 'server-off' && <p className="fine tight">{t('This server does not send push alerts. Its owner can switch them on.')}</p>}
      {status === 'unsupported' && <p className="fine tight">{t('This browser cannot receive push alerts.')}</p>}
      {status === 'needs-install' && <p className="fine tight">{t('Add Marsad to your Home Screen first, then open it from there to turn on alerts.')}</p>}
      {status === 'denied' && <p className="callout warn">{t('Notifications are blocked for this site. Allow them in your browser settings to get alerts.')}</p>}

      {(status === 'off' || status === 'on') && pushKey && (
        <>
          <Choice
            label={t('Alert me about')}
            value={level}
            options={[
              { value: 'severe', label: t('Severe events and tsunamis') },
              { value: 'tsunami', label: t('Tsunami warnings only') },
            ]}
            onChange={(v) => {
              setLevel(v);
              // Already on: tell the server about the new choice straight away.
              if (status === 'on')
                act(async () => {
                  await subscribePush(pushKey, v);
                  set('pushLevel', v);
                });
            }}
          />
          <div className="form-actions spaced">
            {status === 'off' ? (
              <button
                type="button"
                className="btn primary small"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await subscribePush(pushKey, level);
                    set('pushLevel', level);
                    logEvent('push.on', level);
                    setNote({ kind: 'ok', text: t('Alerts are on for this device.') });
                  })
                }
              >
                <BellRing size={15} aria-hidden="true" /> {t('Turn on alerts')}
              </button>
            ) : (
              <>
                <button type="button" className="btn small" disabled={busy} onClick={() => act(async () => {
                  await testPush();
                  logEvent('push.test');
                  setNote({ kind: 'ok', text: t('Test sent. It should arrive in a few seconds.') });
                })}>
                  {t('Send a test')}
                </button>
                <button type="button" className="link" disabled={busy} onClick={() => act(async () => {
                  await unsubscribePush();
                  set('pushLevel', 'off');
                  logEvent('push.off');
                  setNote({ kind: 'ok', text: t('Alerts are off for this device.') });
                })}>
                  {t('Turn off')}
                </button>
              </>
            )}
          </div>
          <p className="fine tight">
            {t(
              'Only confirmed reports: official warnings, reviewed or cross-checked. Alerts are end-to-end encrypted to this device, so the push service in between cannot read them. The server keeps only the address your browser gives it, never your location or watch areas.',
            )}
          </p>
        </>
      )}
      {note && (
        <p className={`callout ${note.kind === 'warn' ? 'warn' : ''}`} role="status">
          {note.text}
        </p>
      )}
    </section>
  );
}

/**
 * The person's own API keys. A saved key is only ever shown masked. Keys are
 * kept in the encrypted store in this browser and sent only with this
 * person's own requests; the server uses them for that request and keeps
 * nothing.
 */
function OwnKeys({ keys, errors, onChange }: { keys: ApiKeys; errors: Partial<Record<KeySource, string>>; onChange(next: ApiKeys): void }) {
  const [draft, setDraft] = useState<Partial<Record<KeySource, string>>>({});
  const [bad, setBad] = useState<KeySource | null>(null);
  const save = (id: KeySource) => {
    const v = (draft[id] ?? '').trim();
    if (!KEY_RE.test(v)) {
      setBad(id);
      return;
    }
    setBad(null);
    setDraft((d) => ({ ...d, [id]: '' }));
    onChange({ ...keys, [id]: v });
    logEvent('apikey.add', id);
  };
  const remove = (id: KeySource) => {
    const next = { ...keys };
    delete next[id];
    onChange(next);
    logEvent('apikey.remove', id);
  };
  return (
    <section aria-labelledby="own-keys-title">
      <h3 id="own-keys-title">{t('Your API keys')}</h3>
      <p className="fine tight">
        {t('Add your own free keys to unlock more cameras. They are encrypted in this browser and sent only with your own requests; this server uses them for that request and keeps nothing. Nobody else uses your keys, and you never use anyone else’s.')}
      </p>
      <ul className="own-keys">
        {KEY_SOURCES.map((src) => {
          const have = keys[src.id];
          const err = errors[src.id];
          return (
            <li key={src.id} className="own-key">
              <div className="own-key-head">
                <span className="own-key-name">{src.name}</span>
                <span className="soft">{t(src.what)}</span>
              </div>
              {have ? (
                <div className="own-key-row">
                  <code aria-label={t('Saved key, partly hidden')}>{maskKey(have)}</code>
                  <span className={`own-key-state ${err ? 'is-warn' : ''}`}>{err ? err : t('Saved, encrypted on this device')}</span>
                  <button type="button" className="btn small" onClick={() => remove(src.id)}>
                    {t('Remove')}
                  </button>
                </div>
              ) : (
                <form
                  className="own-key-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(src.id);
                  }}
                >
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={128}
                    aria-label={t('{name} key', { name: src.name })}
                    placeholder={t('Paste your key')}
                    value={draft[src.id] ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, [src.id]: e.target.value }))}
                  />
                  <button type="submit" className="btn small" disabled={!(draft[src.id] ?? '').trim()}>
                    {t('Save')}
                  </button>
                </form>
              )}
              {bad === src.id && <p className="field-error">{t('That does not look like a key: 16 to 128 letters, digits, - or _.')}</p>}
              {!have && (
                <p className="fine tight">
                  <a href={src.get} target="_blank" rel="noopener noreferrer">
                    {t('Get a free key')}
                  </a>
                  {' · '}
                  {t(src.how)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SettingsPanel(p: Props) {
  const s = p.settings;
  const set = <K extends keyof S>(k: K, v: S[K]) => p.onChange({ ...s, [k]: v });
  const futuristic = s.mapStyle === 'ops' || s.mapStyle === 'holo' || s.mapStyle === 'ember';
  const bare = !s.countryLabels && !s.placeLabels && !s.otherLabels;
  const lang = currentLang();

  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'warn'; text: string } | null>(null);
  const [backupPass, setBackupPass] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [name, setName] = useState(s.assistantName);
  const [voiceList, setVoiceList] = useState(() => voices(lang));
  useEffect(() => {
    if (!canSpeak()) return;
    setVoiceList(voices(lang));
    const on = () => setVoiceList(voices(lang));
    window.speechSynthesis.addEventListener('voiceschanged', on);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', on);
  }, [lang]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (err) {
      setMsg({ kind: 'warn', text: t((err as Error).message || 'That did not work') });
    } finally {
      setBusy(false);
    }
  };

  const problem = pass ? passphraseProblem(pass) : null;
  const mismatch = pass2 && pass !== pass2 ? t('The two passphrases do not match.') : null;

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header className="drawer-head">
          <h2 id="settings-title">{t('Settings')}</h2>
          <button type="button" className="icon-btn" onClick={p.onClose} aria-label={t('Close settings')}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="drawer-body">
          <section>
            <h3>
              <Languages size={15} aria-hidden="true" /> {lang === 'ar' ? (<>اللغة · <span lang="en">Language</span></>) : (<>Language · <span lang="ar">اللغة</span></>)}
            </h3>
            <div className="segmented wide" role="radiogroup" aria-label={t('Language')}>
              {(
                [
                  { value: 'auto', label: t('Automatic') },
                  { value: 'en', label: 'English' },
                  { value: 'ar', label: 'العربية' },
                ] as const
              ).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={s.language === o.value}
                  lang={o.value === 'ar' ? 'ar' : o.value === 'en' ? 'en' : undefined}
                  onClick={() => set('language', o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="fine tight">
              {t('Place names on the map follow the language too. Names from publishers, such as storm names and towns in reports, stay as published.')}
            </p>
          </section>

          <section>
            <h3>{t('Globe')}</h3>
            <div className="styles" role="radiogroup" aria-label={t('Map style')}>
              {STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  role="radio"
                  aria-checked={s.mapStyle === st.id}
                  className={`style-card style-${st.id}`}
                  onClick={() => set('mapStyle', st.id)}
                >
                  <span className="style-swatch" aria-hidden="true" />
                  <span className="style-name">{t(st.name)}</span>
                  <span className="style-note">{t(st.note)}</span>
                </button>
              ))}
            </div>
            {s.mapStyle === 'ops' && (
              <Choice<Accent>
                label={t('Accent')}
                value={s.accent}
                options={(Object.keys(ACCENTS) as Accent[]).map((a) => ({ value: a, label: t(ACCENTS[a].label) }))}
                onChange={(v) => set('accent', v)}
              />
            )}
            <Choice
              label={t('Shape')}
              value={s.projection}
              options={[
                { value: 'globe', label: t('Globe') },
                { value: 'flat', label: t('Flat') },
              ]}
              onChange={(v) => set('projection', v)}
            />
            <Choice
              label={t('Marker size')}
              value={s.markerSize}
              options={[
                { value: 'small', label: t('Small') },
                { value: 'medium', label: t('Medium') },
                { value: 'large', label: t('Large') },
              ]}
              onChange={(v) => set('markerSize', v)}
            />
            <div className="toggles">
              <Toggle label={t('Turn slowly when idle')} on={s.spin} onChange={(v) => set('spin', v)} />
              <Toggle label={t('Latitude and longitude grid')} on={s.grid} onChange={(v) => set('grid', v)} />
              {futuristic && <Toggle label={t('Glowing coastlines')} on={s.coastGlow} onChange={(v) => set('coastGlow', v)} />}
              {futuristic && <Toggle label={t('Stars behind the globe')} on={s.stars} onChange={(v) => set('stars', v)} />}
              {s.mapStyle === 'ops' && <Toggle label={t('City lights at night')} note={t('NASA Black Marble')} on={s.lights} onChange={(v) => set('lights', v)} />}
              <Toggle label={t('Satellite orbits')} on={s.orbits} onChange={(v) => set('orbits', v)} />
              <Toggle label={t('Storm tracks')} on={s.tracks} onChange={(v) => set('tracks', v)} />
            </div>
          </section>

          <section>
            <h3>{t('Names on the map')}</h3>
            <div className="toggles">
              <Toggle
                label={t('Just the map')}
                note={t('Hide every name and label, leave only the land, sea and data')}
                on={bare}
                onChange={(v) => p.onChange({ ...s, countryLabels: !v, placeLabels: !v, otherLabels: !v })}
              />
              <Toggle label={t('Country names')} on={s.countryLabels} onChange={(v) => set('countryLabels', v)} />
              <Toggle label={t('City and place names')} note={t('Cities, towns, states and neighbourhoods')} on={s.placeLabels} onChange={(v) => set('placeLabels', v)} />
              <Toggle label={t('Road and water names')} note={t('Streets, highways, seas, rivers')} on={s.otherLabels} onChange={(v) => set('otherLabels', v)} />
            </div>
          </section>

          <section>
            <h3>{t('Reports')}</h3>
            <Choice
              label={t('Show')}
              value={s.reports}
              options={[
                { value: 'confirmed', label: t('Confirmed only') },
                { value: 'all', label: t('Everything, labelled') },
              ]}
              onChange={(v) => set('reports', v)}
            />
            <p className="fine tight">
              {t(
                'Confirmed means reviewed by the publishing agency, issued as an official warning, or reported by two independent sources that agree. Automatic first reports are held back until one of those happens.',
              )}
            </p>
            <Choice
              label={t('Smallest earthquake')}
              value={s.minQuake}
              options={[2.5, 3, 4, 5, 6].map((m) => ({ value: m, label: `M${m}` }))}
              onChange={(v) => set('minQuake', v)}
            />
            {p.shipsAvailable && (
              <Choice
                label={t('Ships')}
                value={s.ships}
                options={[
                  { value: 'all', label: t('All') },
                  { value: 'moving', label: t('Only moving') },
                ]}
                onChange={(v) => set('ships', v)}
              />
            )}
            <div className="toggles">
              <Toggle label={t('Green, low-impact alerts')} note={t('GDACS alerts with little expected effect on people')} on={s.minorAlerts} onChange={(v) => set('minorAlerts', v)} />
              <Toggle label={t('Starlink sample')} note={t('Up to 100 Starlink satellites as small dots')} on={s.starlink} onChange={(v) => set('starlink', v)} />
            </div>
          </section>

          <DeviceAlerts s={s} pushKey={p.pushKey} set={set} />

          <section>
            <h3>{t('Assistant')}</h3>
            <div className="area-form">
              <label>
                <span>{t('Name, also the wake word')}</span>
                <input
                  value={name}
                  maxLength={20}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => {
                    const next = name.trim();
                    if (/^[\p{L}][\p{L} '-]{0,19}$/u.test(next)) set('assistantName', next);
                    else setName(s.assistantName);
                  }}
                />
              </label>
            </div>
            <div className="toggles">
              <Toggle label={t('Speak replies aloud')} note={t("Uses this device's own voices")} on={s.voiceReplies} onChange={(v) => set('voiceReplies', v)} />
            </div>
            {s.voiceReplies && canSpeak() && (
              <div className="area-form">
                <label>
                  <span>{t('Voice')}</span>
                  <select value={s.voice} onChange={(e) => set('voice', e.target.value)}>
                    <option value="">{t('Device default')}</option>
                    {voiceList.map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name} {v.localService ? '' : t('(online)')}
                      </option>
                    ))}
                  </select>
                </label>
                {lang === 'ar' && voiceList.length === 0 && <p className="fine tight">{t('This device has no Arabic voice installed, so replies are shown but may not be spoken.')}</p>}
                <div className="form-actions">
                  <button
                    type="button"
                    className="link"
                    onClick={() => speak(t('{name} standing by.', { name: s.assistantName }), { voice: s.voice, rate: s.voiceRate, lang })}
                  >
                    {t('Hear it')}
                  </button>
                </div>
              </div>
            )}
            <Choice
              label={t('Speaking speed')}
              value={s.voiceRate}
              options={[
                { value: 0.85, label: t('Slow') },
                { value: 1, label: t('Normal') },
                { value: 1.15, label: t('Brisk') },
                { value: 1.3, label: t('Fast') },
              ]}
              onChange={(v) => set('voiceRate', v)}
            />
            <Choice
              label={t('Speak alerts')}
              value={s.spokenAlerts}
              options={[
                { value: 'off', label: t('Off') },
                { value: 'areas', label: t('Watch areas') },
                { value: 'severe', label: t('Plus severe anywhere') },
              ]}
              onChange={(v) => set('spokenAlerts', v)}
            />
            {canListen() ? (
              <div className="toggles">
                <Toggle
                  label={t('Listen for “{name}”', { name: s.assistantName })}
                  note={t('Keeps the microphone on while this tab is open and in front. Off by default.')}
                  on={s.wakeWord && s.voiceConsent}
                  onChange={(v) => p.onChange({ ...s, wakeWord: v, voiceConsent: v ? true : s.voiceConsent })}
                />
                {s.voiceConsent && (
                  <Toggle
                    label={t('Allow voice input')}
                    note={t("Your browser may send audio to its maker's speech service to turn it into text")}
                    on={s.voiceConsent}
                    onChange={(v) => p.onChange({ ...s, voiceConsent: v, wakeWord: v ? s.wakeWord : false })}
                  />
                )}
              </div>
            ) : (
              <p className="fine tight">{t('This browser cannot listen for voice commands. Typing works everywhere.')}</p>
            )}
            <p className="fine tight">{t('Commands are understood in this browser by a simple, predictable parser, in English or Arabic. Nothing you type is sent anywhere.')}</p>
          </section>

          <section>
            <h3>{t('Display')}</h3>
            <Choice
              label={t('Interface')}
              value={s.theme}
              options={[
                { value: 'system', label: t('System') },
                { value: 'light', label: t('Light') },
                { value: 'dark', label: t('Dark') },
              ]}
              onChange={(v) => set('theme', v)}
            />
            <Choice
              label={t('Density')}
              value={s.density}
              options={[
                { value: 'comfortable', label: t('Comfortable') },
                { value: 'compact', label: t('Compact') },
              ]}
              onChange={(v) => set('density', v)}
            />
            <Choice
              label={t('Times in')}
              value={s.clock}
              options={[
                { value: 'local', label: t('Local') },
                { value: 'utc', label: 'UTC' },
              ]}
              onChange={(v) => set('clock', v)}
            />
            <Choice
              label={t('Clock')}
              value={s.hour24 ? 'h24' : 'h12'}
              options={[
                { value: 'h24', label: t('24 hour') },
                { value: 'h12', label: t('12 hour') },
              ]}
              onChange={(v) => set('hour24', v === 'h24')}
            />
            <Choice
              label={t('Units')}
              value={s.units}
              options={[
                { value: 'metric', label: t('Metric') },
                { value: 'imperial', label: t('Imperial') },
              ]}
              onChange={(v) => set('units', v)}
            />
            <Choice
              label={t('Motion')}
              value={s.motion}
              options={[
                { value: 'system', label: t('Follow system') },
                { value: 'reduced', label: t('Reduced') },
              ]}
              onChange={(v) => set('motion', v)}
            />
            <button type="button" className="link" onClick={() => p.onChange({ ...DEFAULT_SETTINGS, language: s.language })}>
              <RotateCcw size={14} aria-hidden="true" /> {t('Reset all settings')}
            </button>
          </section>

          <OwnKeys keys={p.apiKeys} errors={p.keyErrors} onChange={p.onApiKeys} />

          <section>
            <h3>{t('Privacy and encryption')}</h3>
            {p.vaultState === 'unavailable' ? (
              <p className="callout warn">{t(p.vaultReason)}</p>
            ) : (
              <div className="security-card">
                <ShieldCheck size={18} aria-hidden="true" />
                <div>
                  <p>
                    {t(
                      'Everything you set up is encrypted twice before it is saved in this browser, with two different ciphers and separate keys: AES-256-GCM inside, XChaCha20-Poly1305 outside, then sealed with HMAC-SHA-512. Nothing is sent to the server.',
                    )}
                  </p>
                  <p className="soft">
                    {p.vaultMode === 'passphrase'
                      ? t('Locked with your passphrase. Without it, the saved data cannot be read, even on this device.')
                      : t('The keys are held by this browser and cannot be copied out of it. Add a passphrase so they exist only in your head.')}
                  </p>
                </div>
              </div>
            )}

            {p.vaultState === 'open' && p.vaultMode === 'device' && (
              <form
                className="area-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (problem || mismatch || !pass) return;
                  run(async () => {
                    await vault.setPassphrase(pass);
                    logEvent('vault.passphrase.set');
                    setPass('');
                    setPass2('');
                    setMsg({ kind: 'ok', text: t('Passphrase set. You will be asked for it each time you open Marsad.') });
                  });
                }}
              >
                <label>
                  <span>{t('New passphrase')}</span>
                  <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} maxLength={256} />
                </label>
                <label>
                  <span>{t('Type it again')}</span>
                  <input type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} maxLength={256} />
                </label>
                {(problem || mismatch) && <p className="field-error">{problem ? t(problem) : mismatch}</p>}
                <p className="fine tight">{t('There is no way to recover a forgotten passphrase. Make a backup first if that worries you.')}</p>
                <div className="form-actions">
                  <button type="submit" className="btn primary small" disabled={busy || !pass || !!problem || !!mismatch}>
                    <KeyRound size={15} aria-hidden="true" /> {t('Set passphrase')}
                  </button>
                </div>
              </form>
            )}

            {p.vaultState === 'open' && p.vaultMode === 'passphrase' && <LockOptions settings={s} onChange={(v) => set('autoLock', v)} />}

            {p.vaultState === 'open' && p.vaultMode === 'passphrase' && (
              <div className="form-actions spaced">
                <button type="button" className="btn small" onClick={() => void vault.lock()}>
                  <Lock size={15} aria-hidden="true" /> {t('Lock now')}
                </button>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await vault.removePassphrase();
                      logEvent('vault.passphrase.removed');
                      setMsg({ kind: 'ok', text: t('Passphrase removed. Keys are held by this browser again.') });
                    })
                  }
                >
                  {t('Remove passphrase')}
                </button>
              </div>
            )}

            {p.vaultState === 'open' && (
              <div className="area-form">
                <label>
                  <span>{t('Backup passphrase')}</span>
                  <input type="password" autoComplete="new-password" value={backupPass} onChange={(e) => setBackupPass(e.target.value)} maxLength={256} />
                </label>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy || !!passphraseProblem(backupPass)}
                    onClick={() =>
                      run(async () => {
                        const data = await vault.exportAll();
                        const file = await makeBackup(backupPass, data);
                        download(`marsad-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(file));
                        logEvent('backup.export');
                        setMsg({ kind: 'ok', text: t('Encrypted backup downloaded. It opens only with that passphrase.') });
                      })
                    }
                  >
                    <Download size={15} aria-hidden="true" /> {t('Download encrypted backup')}
                  </button>
                  <label className="btn small file-btn">
                    <Upload size={15} aria-hidden="true" /> {t('Restore')}
                    <input
                      type="file"
                      accept="application/json,.json"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (!f) return;
                        run(async () => {
                          if (f.size > 2 * 1024 * 1024) throw new Error('That file is too large to be a Marsad backup');
                          const parsed = JSON.parse(await f.text());
                          const data = await readBackup(backupPass, parsed);
                          if (!data || typeof data !== 'object') throw new Error('The backup is empty');
                          p.onRestore(data as Record<string, unknown>);
                          setMsg({ kind: 'ok', text: t('Backup restored.') });
                        });
                      }}
                    />
                  </label>
                </div>
                {backupPass && passphraseProblem(backupPass) && <p className="field-error">{t(passphraseProblem(backupPass)!)}</p>}
              </div>
            )}

            {msg && (
              <p className={`callout ${msg.kind === 'warn' ? 'warn' : ''}`} role="status">
                {msg.text}
              </p>
            )}

            {p.vaultState === 'open' && <ActivityLog />}

            <div className="danger">
              {!confirmWipe ? (
                <button type="button" className="link danger-link" onClick={() => setConfirmWipe(true)}>
                  <Trash2 size={14} aria-hidden="true" /> {t('Erase everything Marsad saved on this device')}
                </button>
              ) : (
                <div className="callout warn">
                  <p>{t('This deletes your settings, watch areas, cameras and keys from this browser. It cannot be undone.')}</p>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn small"
                      onClick={async () => {
                        await unsubscribePush().catch(() => {});
                        logEvent('data.wipe');
                        await vault.wipe();
                        window.location.reload();
                      }}
                    >
                      {t('Erase and reload')}
                    </button>
                    <button type="button" className="link" onClick={() => setConfirmWipe(false)}>
                      {t('Keep my data')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}

/** How the lock behaves: idle time, and erasing after wrong passphrases. */
function LockOptions({ settings, onChange }: { settings: S; onChange(v: S['autoLock']): void }) {
  const [wipeAfter, setWipeAfter] = useState<number | null>(null);
  useEffect(() => {
    vault.wipeAfter().then(setWipeAfter);
  }, []);
  return (
    <div className="area-form">
      <label>
        <span>{t('Lock again when idle for')}</span>
        <select value={settings.autoLock} onChange={(e) => onChange(Number(e.target.value) as S['autoLock'])}>
          <option value={0}>{t('Never')}</option>
          {[5, 15, 60].map((n) => (
            <option key={n} value={n}>
              {t('{n} minutes', { n })}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{t('After wrong passphrases in a row')}</span>
        <select
          value={wipeAfter ?? 0}
          onChange={async (e) => {
            const n = Number(e.target.value);
            await vault.setWipeAfter(n);
            setWipeAfter(n);
            logEvent('vault.wipeafter', n ? String(n) : 'never');
          }}
        >
          <option value={0}>{t('Only slow down further tries')}</option>
          {[5, 10, 20].map((n) => (
            <option key={n} value={n}>
              {t('Erase everything after {n}', { n })}
            </option>
          ))}
        </select>
      </label>
      <p className="fine tight">
        {t('After three wrong passphrases, each further try has to wait longer, up to 30 minutes. Erasing cannot be undone, so keep an encrypted backup.')}
      </p>
    </div>
  );
}
