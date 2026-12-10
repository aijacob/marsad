// Voice in and out, using what the browser already has.
//
// Speaking uses the browser's own voices (speechSynthesis), on the device.
// Listening uses the Web Speech API. Some browsers, Chrome among them, send
// the audio to their maker's speech service to turn it into text, so the
// interface asks before the microphone is used for the first time and says
// exactly that. Where the browser can recognise speech on the device, we
// ask it to.

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canListen = () => typeof window !== 'undefined' && ctor() !== null && window.isSecureContext;
export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export interface ListenHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onError(message: string): void;
  onEnd(): void;
}

import { t } from '../i18n';

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked. Allow it for this site in your browser settings.',
  'service-not-allowed': 'This browser does not allow speech recognition here.',
  'no-speech': 'I did not hear anything.',
  'audio-capture': 'No microphone was found.',
  network: 'The browser’s speech service could not be reached.',
  aborted: '',
};

/** Recognition language for the interface language. Arabic uses the Gulf variant. */
function recognitionLang(lang: 'en' | 'ar'): string {
  if (lang === 'ar') return 'ar-AE';
  const nav = navigator.language || 'en-US';
  return nav.toLowerCase().startsWith('en') ? nav : 'en-US';
}

export function listen(h: ListenHandlers, continuous = false, lang: 'en' | 'ar' = 'en'): () => void {
  const C = ctor();
  if (!C) {
    h.onError(t('This browser cannot listen. Type the command instead.'));
    h.onEnd();
    return () => {};
  }
  const r = new C();
  r.lang = recognitionLang(lang);
  r.continuous = continuous;
  r.interimResults = true;
  r.maxAlternatives = 1;
  try {
    r.processLocally = true;
  } catch {
    /* not supported, the browser decides */
  }
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      const text = res[0]?.transcript ?? '';
      if (res.isFinal) h.onFinal(text.trim());
      else interim += text;
    }
    if (interim) h.onInterim(interim.trim());
  };
  r.onerror = (e) => {
    const msg = ERRORS[e.error] ?? 'Listening stopped.';
    if (msg) h.onError(t(msg));
  };
  r.onend = () => h.onEnd();
  try {
    r.start();
  } catch {
    h.onError(t('Could not start listening.'));
    h.onEnd();
  }
  return () => {
    try {
      r.abort();
    } catch {
      /* already stopped */
    }
  };
}

// Whether the assistant is talking right now, for the interface to show.
const speakingListeners = new Set<(on: boolean) => void>();
function setSpeaking(on: boolean) {
  for (const fn of speakingListeners) fn(on);
}
export function onSpeaking(fn: (on: boolean) => void): () => void {
  speakingListeners.add(fn);
  return () => speakingListeners.delete(fn);
}

export function voices(lang: 'en' | 'ar' = 'en'): SpeechSynthesisVoice[] {
  if (!canSpeak()) return [];
  return window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
}

export function speak(text: string, opts: { voice?: string; rate?: number; lang?: 'en' | 'ar' } = {}): void {
  if (!canSpeak() || !text) return;
  const s = window.speechSynthesis;
  s.cancel();
  const lang = opts.lang ?? 'en';
  const u = new SpeechSynthesisUtterance(text.slice(0, 600));
  const list = voices(lang);
  // The chosen voice only applies in its own language; otherwise the
  // first voice for this language, and failing that the browser's default.
  const v = list.find((x) => x.name === opts.voice) ?? (lang === 'ar' ? list[0] : undefined);
  if (v) u.voice = v;
  u.lang = v?.lang ?? (lang === 'ar' ? 'ar-AE' : 'en-US');
  u.rate = Math.min(1.6, Math.max(0.7, opts.rate ?? 1));
  u.pitch = 1;
  u.onstart = () => setSpeaking(true);
  u.onend = () => setSpeaking(false);
  u.onerror = () => setSpeaking(false);
  s.speak(u);
}

export function hush(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
  setSpeaking(false);
}
