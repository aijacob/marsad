import { useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  Flame,
  History,
  LocateFixed,
  Map as MapIcon,
  Mic,
  MicOff,
  Navigation,
  Radar,
  Satellite,
  Send,
  Ship,
  Square,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import { canListen, hush, listen, onSpeaking } from '../lib/assistant/speech';
import { EXAMPLES, EXAMPLES_AR } from '../lib/assistant/intents';
import { clockSeconds, int } from '../lib/format';
import { currentLang, t } from '../lib/i18n';

export interface Exchange {
  id: number;
  you: string;
  reply: string;
  /** epoch ms */
  at: number;
}

export interface Telemetry {
  events24h: number;
  feedsLive: number;
  feedsTotal: number;
  kp?: number;
  kpLabel?: string;
  /** name of the satellite being followed, if any */
  following?: string;
}

interface Props {
  name: string;
  log: Exchange[];
  listening: boolean;
  wakeWord: boolean;
  consent: boolean;
  telemetry: Telemetry;
  onConsent(): void;
  onAsk(text: string): void;
  onListening(on: boolean): void;
  onClose(): void;
}

type CoreState = 'idle' | 'listening' | 'speaking';

// One icon per example command, in the same order as EXAMPLES and EXAMPLES_AR.
const ICONS: LucideIcon[] = [Radar, Navigation, Ship, Satellite, Activity, LocateFixed, Flame, MapIcon, History, Sun];

const BARS = 36;

/**
 * The voice core: a ring of bars around a lit centre. It turns slowly while
 * standing by, the bars move while it listens, and they move faster while it
 * speaks. Drawn in SVG, animated in CSS, and still for reduced motion.
 */
function Core({ size }: { size: number }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className="core" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <radialGradient id={`glow-${id}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--hud-accent)" stopOpacity="0.55" />
          <stop offset="55%" stopColor="var(--hud-accent)" stopOpacity="0.12" />
          <stop offset="100%" stopColor="var(--hud-accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle className="core-ticks" cx="60" cy="60" r="56" pathLength="360" />
      <circle className="core-arcs" cx="60" cy="60" r="48" pathLength="360" />
      <circle className="core-track" cx="60" cy="60" r="40" />
      <g className="core-bars">
        {Array.from({ length: BARS }, (_, i) => (
          <g key={i} transform={`rotate(${(360 / BARS) * i} 60 60)`}>
            <rect
              className="core-bar"
              x="59.1"
              y="25"
              width="1.8"
              height="10"
              rx="0.9"
              style={{ animationDelay: `${-((i * 7) % BARS) * 0.045}s` }}
            />
          </g>
        ))}
      </g>
      <circle cx="60" cy="60" r="23" fill={`url(#glow-${id})`} className="core-glow" />
      <circle className="core-ring" cx="60" cy="60" r="18" />
      <circle className="core-dot" cx="60" cy="60" r="4.5" />
    </svg>
  );
}

function useClock(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The assistant console. Type or speak; replies appear here and, if voice
 * replies are on, are read aloud. Everything it understands is worked out
 * in this browser.
 */
export function Assistant(p: Props) {
  const [text, setText] = useState('');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const voiceOk = canListen();
  const lang = currentLang();
  const now = useClock();
  // The default name reads as its Arabic original in the Arabic interface.
  const name = p.name === 'Marsad' && lang === 'ar' ? 'مرصد' : p.name;

  useEffect(() => onSpeaking(setSpeaking), []);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: 'end' });
  }, [p.log.length, interim]);

  // Push-to-talk: one phrase, then stop. (Wake-word listening lives in App.)
  useEffect(() => {
    if (!p.listening || p.wakeWord) return;
    setError('');
    setInterim('');
    stop.current = listen(
      {
        onInterim: setInterim,
        onFinal: (heard) => {
          setInterim('');
          if (heard) p.onAsk(heard);
        },
        onError: setError,
        onEnd: () => p.onListening(false),
      },
      false,
      lang,
    );
    return () => {
      stop.current?.();
      stop.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.listening, p.wakeWord, lang]);

  const submit = () => {
    const q = text.trim().slice(0, 200);
    if (!q) return;
    p.onAsk(q);
    setText('');
  };

  const state: CoreState = p.listening ? 'listening' : speaking ? 'speaking' : 'idle';
  const status =
    state === 'listening'
      ? t('Listening')
      : state === 'speaking'
        ? t('Speaking')
        : p.telemetry.following
          ? t('Following {name}', { name: p.telemetry.following })
          : t('Standing by');
  const examples = lang === 'ar' ? EXAMPLES_AR : EXAMPLES;
  const tm = p.telemetry;
  const stamp = (at: number) => clockSeconds(at).replace(' UTC', '');

  return (
    <aside className="hud" data-state={state} role="dialog" aria-label={t('{name} assistant', { name })}>
      <header className="hud-head">
        <div className="hud-id">
          <span className="hud-name">{name}</span>
          <span className="hud-status" aria-live="polite">
            <span className="hud-led" aria-hidden="true" />
            {status}
          </span>
        </div>
        <time className="hud-clock" dateTime={new Date(now).toISOString()}>
          {clockSeconds(now)}
        </time>
        <button type="button" className="icon-btn hud-close" onClick={p.onClose} aria-label={t('Close assistant')}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="hud-hero">
        <dl className="hud-readout hud-readout-start">
          <div>
            <dt>{t('Events, 24 h')}</dt>
            <dd>{int(tm.events24h)}</dd>
          </div>
          <div>
            <dt>{t('Feeds live')}</dt>
            <dd>
              {tm.feedsLive}
              <span className="hud-of">/{tm.feedsTotal}</span>
            </dd>
          </div>
        </dl>
        <button
          type="button"
          className="hud-core-btn"
          disabled={!voiceOk || !p.consent}
          onClick={() => {
            hush();
            p.onListening(!p.listening);
          }}
          aria-label={p.listening ? t('Stop listening') : t('Speak a command')}
          title={voiceOk ? (p.consent ? t('Speak a command (V)') : t('Allow the microphone first')) : undefined}
        >
          <Core size={132} />
        </button>
        <dl className="hud-readout hud-readout-end">
          <div>
            <dt>{t('Space weather')}</dt>
            <dd>{tm.kp !== undefined ? `Kp ${tm.kp.toFixed(0)}` : '–'}</dd>
          </div>
          <div>
            <dt>{t('Condition')}</dt>
            <dd className="hud-small">{tm.kpLabel ?? '–'}</dd>
          </div>
        </dl>
      </div>

      <div className="hud-log" aria-live="polite">
        {p.log.length === 0 && !interim && (
          <div className="hud-intro">
            <p>{t('Ask for a briefing, move the globe, switch layers or follow a satellite. Type, or press the microphone. English and Arabic both work.')}</p>
            <div className="hud-commands">
              {examples.slice(0, 6).map((e, i) => {
                const Icon = ICONS[i] ?? Radar;
                return (
                  <button key={e} type="button" className="hud-cmd" onClick={() => p.onAsk(e)}>
                    <Icon size={15} aria-hidden="true" />
                    <span>{e}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {p.log.map((x, i) => (
          <div key={x.id} className={`hud-entry ${i === p.log.length - 1 ? 'is-latest' : ''}`}>
            {x.you && (
              <p className="hud-you">
                <span className="hud-prompt" aria-hidden="true">
                  ›
                </span>
                <span>{x.you}</span>
                <time className="hud-at">{stamp(x.at)}</time>
              </p>
            )}
            <p className="hud-reply">{x.reply}</p>
          </div>
        ))}
        {interim && (
          <p className="hud-you is-interim">
            <span className="hud-prompt" aria-hidden="true">
              ›
            </span>
            <span>{interim}</span>
            <span className="hud-caret" aria-hidden="true" />
          </p>
        )}
        <div ref={logEnd} />
      </div>

      {!p.consent && voiceOk && (
        <div className="hud-consent">
          <p>{t('Voice needs your OK. Your browser may send what you say to its maker’s servers to turn it into text. Typed commands stay on this page.')}</p>
          <button type="button" className="hud-consent-btn" onClick={p.onConsent}>
            <Mic size={14} aria-hidden="true" /> {t('Use my microphone')}
          </button>
        </div>
      )}
      {error && <p className="field-error hud-error">{error}</p>}

      <form
        className="hud-input"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <span className="hud-prompt" aria-hidden="true">
          ›
        </span>
        <input
          ref={input}
          value={text}
          maxLength={200}
          onChange={(e) => setText(e.target.value)}
          placeholder={p.listening ? t('Listening') : t('Ask {name}', { name })}
          aria-label={t('Ask {name}', { name })}
          autoFocus
          spellCheck={false}
          autoComplete="off"
        />
        {voiceOk && (
          <button
            type="button"
            className={`icon-btn hud-mic ${p.listening ? 'is-on' : ''}`}
            disabled={!p.consent}
            onClick={() => {
              hush();
              p.onListening(!p.listening);
            }}
            aria-pressed={p.listening}
            aria-label={p.listening ? t('Stop listening') : t('Speak a command')}
            title={p.consent ? t('Speak a command (V)') : t('Allow the microphone first')}
          >
            {p.listening ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
          </button>
        )}
        {speaking && (
          <button type="button" className="icon-btn" onClick={hush} aria-label={t('Stop speaking')} title={t('Stop speaking')}>
            <Square size={14} aria-hidden="true" />
          </button>
        )}
        <button type="submit" className="icon-btn hud-send" aria-label={t('Send')} disabled={!text.trim()}>
          <Send size={16} aria-hidden="true" />
        </button>
      </form>
      <p className="hud-keys" aria-hidden="true">
        <span>
          <kbd>Enter</kbd> {t('send')}
        </span>
        <span>
          <kbd>Esc</kbd> {t('close')}
        </span>
      </p>
    </aside>
  );
}
