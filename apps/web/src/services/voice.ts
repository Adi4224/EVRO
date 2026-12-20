import { maySpeak, type Provenance } from '@evro/core';
import { get, notify, saveMicrophone, set } from '../state.ts';
import { api, ApiError } from './api.ts';
import { hearOnPhone, hushPhone, native, sayOnPhone, stopHearing } from './native.ts';
import { inPreview } from './preview.ts';
import { microphones, prepareRecorder, record, type Recording } from './recorder.ts';

/**
 * Listening and speaking. It knows nothing about maps or routes. Speech is
 * recognised by the open-source model on this computer. If that is not set up,
 * or EVRO runs on a web host, the browser's own recogniser is used, which needs
 * the internet. In the phone app, the phone itself does both.
 */

// The browser's recogniser is not in TypeScript's standard types yet.
interface Recogniser extends EventTarget {
  lang: string; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecogniserClass = new () => Recogniser;
const w = window as unknown as { SpeechRecognition?: RecogniserClass; webkitSpeechRecognition?: RecogniserClass };
const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition;

const patch = (voice: Partial<ReturnType<typeof get>['voice']>) => set((s) => ({ voice: { ...s.voice, ...voice } }));
const localState = () => get().config?.ai.speech ?? 'off';

// ---------------------------------------------------------------- Speaking

const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
let warnedAbout = '';

function pickVoice(language: string): SpeechSynthesisVoice | null {
  const voices = synth?.getVoices() ?? [];
  const base = language.slice(0, 2);
  return voices.find((v) => v.lang.replace('_', '-') === language)
    ?? voices.find((v) => v.lang.startsWith(base) && v.localService)
    ?? voices.find((v) => v.lang.startsWith(base))
    ?? null;
}

// An iPhone stays silent until something was spoken during a tap, and directions start later than that.
addEventListener('click', () => { if (synth && !synth.speaking) synth.speak(new SpeechSynthesisUtterance('')); }, { once: true, capture: true });

interface SpeakOptions {
  /** Wait for what is being said, instead of replacing it. */
  queue?: boolean;
  /** Listen for the answer afterwards, if the person is using their voice. */
  answer?: boolean;
}

/**
 * Speaks, replacing anything still being said: newer information matters more.
 * `sources` says where the facts came from, because some may not be spoken.
 */
export function speak(text: string, sources: Provenance['source'][], language: string = get().language, options: SpeakOptions = {}): void {
  const listenNext = () => { if (options.answer && usingVoice() && !session) void listen(true); };
  if ((!synth && !native) || get().voice.muted || !text || !maySpeak(sources)) return listenNext();
  // Talking over someone would also be recorded as their words.
  if (session) return;
  if (native) {
    patch({ speaking: true });
    void sayOnPhone(text, language, options.queue ?? false).catch(() => undefined).then(() => { patch({ speaking: false }); listenNext(); });
    return;
  }
  if (!synth) return;
  const voice = pickVoice(language);
  if (!voice && synth.getVoices().length > 0 && warnedAbout !== language) {
    warnedAbout = language;
    notify(`This device has no ${language === 'hi-IN' ? 'Hindi' : 'English'} voice installed, so speech may sound wrong or stay silent.`, 'problem');
  }
  if (!options.queue) synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = language;
  if (voice) utterance.voice = voice;
  utterance.onstart = () => patch({ speaking: true });
  utterance.onerror = () => patch({ speaking: false });
  utterance.onend = () => { patch({ speaking: false }); listenNext(); };
  synth.speak(utterance);
}

export function stopSpeaking(): void {
  if (native) void hushPhone().catch(() => undefined);
  else synth?.cancel();
  patch({ speaking: false });
}

// ---------------------------------------------------------------- Listening

const BLOCKED = inPreview
  ? 'This preview window blocks the microphone. EVRO can hear you in Chrome or Edge.'
  : 'Microphone access is blocked. Press the icon to the left of the web address, allow the microphone, then try again.';

const PROBLEM: Record<string, string> = {
  'not-allowed': BLOCKED,
  'service-not-allowed': 'This browser does not allow speech recognition here. Type the command instead.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs an internet connection in this browser. Type the command instead.',
  'language-not-supported': 'This browser cannot recognise that language. Type the command instead.',
  NotAllowedError: BLOCKED,
  SecurityError: `The browser allows the microphone only on secure pages. Open ${location.protocol}//localhost:${location.port} instead.`,
  NotFoundError: 'No microphone was found. Connect one, then try again.',
  NotReadableError: 'Another program is using the microphone. Close it, then try again.',
};

// The first tap or key press anywhere is early enough to have everything ready when the microphone is pressed.
for (const type of ['pointerdown', 'keydown']) {
  addEventListener(type, () => { if (localState() !== 'off') void prepareRecorder().catch(() => undefined); }, { once: true, passive: true, capture: true });
}

/** One press of the microphone. `stop` finishes and uses what was said. */
interface Session { stop(): void; cancel(): void }
let session: Session | null = null;
let onHeard: (text: string) => void = () => undefined;
let lastUsed = 0;

/** The assistant registers here, so this module never needs to know about it. */
export function handleHeard(listener: (text: string) => void): void {
  onHeard = listener;
}

/** True while someone is talking to the app instead of tapping. */
const usingVoice = () => Date.now() - lastUsed < 60_000;

export function toggleListening(): void {
  if (session) return session.stop();
  void listen(false);
}

/** `followUp` means the app asked something. Silence is then a normal answer. */
async function listen(followUp: boolean): Promise<void> {
  if (session) return;
  stopSpeaking(); // Pressing the button also interrupts a spoken reply.
  patch({ listening: true, heard: '', message: null, level: 0 });
  const finish = (text: string | null, message: string | null = null) => {
    session = null;
    patch({ listening: false, level: 0, working: false, message, ...(message && { heard: '' }) });
    if (!text) return;
    lastUsed = Date.now();
    patch({ heard: text });
    onHeard(text);
  };
  if (native) {
    session = { stop: () => void stopHearing(), cancel: () => void stopHearing() };
    return hearOnPhone(get().language).then((text) => finish(text, text || followUp ? null : 'I did not hear anything. Press the microphone and try again.'), (e: Error) => finish(null, e.message));
  }
  const state = localState();
  if (state === 'ready') return listenHere(finish, followUp);
  if (Recognition) return listenInBrowser(Recognition, finish, followUp);
  finish(null, state === 'starting' ? 'Speech recognition is still starting. Try again in a few seconds.'
    : `This browser has no speech recognition. ${get().config?.hosted ? 'Use Chrome' : 'Run "npm run setup-ai" once to add it'}, or type the command instead.`);
}

type Finish = (text: string | null, message?: string | null) => void;

/** Words that show the sentence goes on, so a pause after them is only a pause. */
const UNFINISHED = /\b(and|then|through|via|to|the|but|at|from|near|first|after|also|with|a|my)[,.]*$/i;

/** Records here and recognises on this computer. Words appear while they are spoken. */
async function listenHere(finish: Finish, followUp: boolean): Promise<void> {
  let recording: Recording | null = null;
  let cancelled = false;
  let heard = '';
  let asking = false;
  /** How much was recorded when the last text was asked for. */
  let covered = { text: '', complete: false };
  session = { stop: () => (recording ? recording.finish() : undefined), cancel: () => { cancelled = true; recording?.cancel(); finish(null); } };

  const recognise = async (quick = false): Promise<string> => {
    const wav = recording!.wav();
    if (!wav) return '';
    const complete = recording!.quietMs() > 250;
    const { text } = await api.speech(wav, quick);
    covered = { text, complete };
    return text;
  };
  try {
    recording = await record(get().voice.microphone, () => (UNFINISHED.test(heard) ? 2600 : 1200), {
      level: (level) => patch({ level }),
      progress() {
        covered.complete = false;
        if (asking) return;
        asking = true;
        void recognise(true).then((text) => { if (session && text) { heard = text; patch({ heard: text }); } }).catch(() => undefined).finally(() => { asking = false; });
      },
      switched(microphone, from) {
        chooseMicrophone(microphone.id);
        notify(`Now using "${microphone.name}", because "${from}" did not pick up your voice. You can change this in Settings.`);
      },
      end({ spoke, silent, tried }) {
        if (cancelled) return;
        const nothing = 'I did not hear anything. Press the microphone and try again.';
        if (!spoke && !silent && !followUp) {
          // Perhaps a very quiet voice. Noise alone gives no text, or a single made-up word.
          patch({ listening: false, working: true, level: 0 });
          void recognise().then((text) => (/\p{Script=Latin}{2,}\P{L}+\p{Script=Latin}{2,}/u.test(text) ? finish(text) : finish(null, nothing))).catch(() => finish(null, nothing));
          return;
        }
        if (!spoke) {
          const why = silent ? `No sound came from ${tried.map((name) => `"${name}"`).join(' or ')}. Check that it is not muted or switched off, then try again.` : nothing;
          return finish(null, followUp ? null : why);
        }
        patch({ listening: false, working: true, level: 0 });
        // The last pass sometimes returns nothing although the words were understood while talking.
        void recognise().then((text) => text || heard).then((text) => finish(text || null, text ? null : 'I could not make out any words. Try again.'))
          .catch((e: Error) => finish(covered.text || null, covered.text ? null : e instanceof ApiError ? e.message : 'Speech recognition stopped working. Type the command instead.'));
      },
    });
    if (cancelled) return recording.cancel();
    // The names of microphones are only available after the first permission.
    void microphones().then((list) => patch({ microphones: list }));
  } catch (error) {
    finish(null, PROBLEM[(error as DOMException).name] ?? 'The microphone could not be started. Try again.');
  }
}

function listenInBrowser(Engine: RecogniserClass, finish: Finish, followUp: boolean): void {
  const r = new Engine();
  session = { stop: () => r.stop(), cancel: () => r.abort() };
  r.lang = get().language;
  r.interimResults = true;
  r.maxAlternatives = 1;
  let final = '';
  let message: string | null = null;
  r.onresult = (e) => {
    const parts = Array.from(e.results);
    final = parts.filter((p) => p.isFinal).map((p) => p[0].transcript).join(' ').trim();
    patch({ heard: parts.map((p) => p[0].transcript).join(' ').trim() });
  };
  r.onerror = (e) => {
    if (e.error === 'aborted') return;
    if (e.error === 'no-speech') message = followUp ? null : 'I did not hear anything. Press the microphone and try again.';
    else message = PROBLEM[e.error] ?? 'Speech recognition stopped working. Type the command instead.';
  };
  r.onend = () => finish(final || null, message);
  try { r.start(); } catch { finish(null, 'The microphone is already in use. Try again in a moment.'); }
}

export const dismissVoiceMessage = () => patch({ message: null, heard: '' });

export async function loadMicrophones(): Promise<void> {
  patch({ microphones: await microphones() });
}

export function chooseMicrophone(id: string | null): void {
  saveMicrophone(id);
  patch({ microphone: id, message: null });
}
