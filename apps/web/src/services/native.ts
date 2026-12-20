import { Capacitor, registerPlugin } from '@capacitor/core';
import { readPointLog, type Language, type RidePoint } from '@evro/core';
import { set } from '../state.ts';

/** What only the phone app has: recording while it is closed, and the phone's own voice. */

/** True in the installed phone app, false in every browser. */
export const native = Capacitor.isNativePlatform();

/** The installed app brings its pages along, so it has to know where the server is. */
export const SERVER = native ? 'https://evro-zeta.vercel.app' : '';

/** What the phone allows. Without all of it, some rides are missed or cut short. */
export interface PhoneAllows { location: boolean; notifications: boolean; activity: boolean; always: boolean; battery: boolean }

/** The other side is RideRecorderPlugin.java. */
interface Recorder {
  status(): Promise<PhoneAllows>;
  allow(): Promise<PhoneAllows>;
  openSettings(): Promise<void>;
  set(options: { on: boolean }): Promise<void>;
  read(): Promise<{ text: string; upTo: number }>;
  forget(options: { upTo: number }): Promise<void>;
  keepScreenOn(options: { on: boolean }): Promise<void>;
}
export const recorder = registerPlugin<Recorder>('RideRecorder');

export async function checkPhone(): Promise<void> {
  if (native) set({ phoneAllows: await recorder.status() });
}

const TAKE_MS = 5000;
let taking = false;

/**
 * Takes over what the phone recorded, also while the app was closed. Positions
 * are removed there only once they are saved here, which `take` confirms. `done`
 * follows when there are no more for now.
 */
export function phonePoints(take: (points: RidePoint[]) => Promise<boolean>, done: () => void): void {
  const fetchAll = async () => {
    if (taking) return;
    taking = true;
    try {
      for (;;) {
        const { text, upTo } = await recorder.read();
        if (!text) break;
        if (!(await take(readPointLog(text)))) return;
        await recorder.forget({ upTo });
      }
      done();
    } catch (error) {
      console.warn('Rides:', error);
    } finally { taking = false; }
  };
  void fetchAll();
  setInterval(() => { if (!document.hidden) void fetchAll(); }, TAKE_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void fetchAll(); void checkPhone(); } });
}

// ---------------------------------------------------------------- Voice

let spoken = 0;

/** Resolves when this was said, and never if something newer replaced it. */
export async function sayOnPhone(text: string, language: Language | string, queue: boolean): Promise<void> {
  const { TextToSpeech, QueueStrategy } = await import('@capacitor-community/text-to-speech');
  const mine = ++spoken;
  await TextToSpeech.speak({ text, lang: language, queueStrategy: queue ? QueueStrategy.Add : QueueStrategy.Flush });
  if (mine !== spoken) await new Promise(() => undefined);
}

export async function hushPhone(): Promise<void> {
  spoken++;
  const { TextToSpeech } = await import('@capacitor-community/text-to-speech');
  await TextToSpeech.stop();
}

/** Listens for one sentence. Null means silence. Throws a readable error. */
export async function hearOnPhone(language: string): Promise<string | null> {
  const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
  if (!(await SpeechRecognition.available()).available) throw new Error('This phone has no speech recognition. Type the command instead.');
  if ((await SpeechRecognition.requestPermissions()).speechRecognition !== 'granted') throw new Error('Microphone access is blocked. Allow it for EVRO in the phone\'s settings, then try again.');
  try {
    const { matches } = await SpeechRecognition.start({ language, maxResults: 1, partialResults: false, popup: false });
    return matches?.[0]?.trim() || null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (/no match|no speech/i.test(reason)) return null;
    throw new Error(/network/i.test(reason) ? 'Speech recognition needs an internet connection. Type the command instead.' : 'Speech recognition stopped working. Type the command instead.', { cause: error });
  }
}

export async function stopHearing(): Promise<void> {
  const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
  await SpeechRecognition.stop();
}
