import { createLlm, systemPrompt, type LlmProvider } from '../assistant.ts';
import type { Config } from '../config.ts';
import { canRun, startModel, stopModel, type ModelServer } from './local.ts';
import { createSpeech, silentWav, type SpeechRecogniser } from './speech.ts';

/** The assistant's language model and the speech recogniser, as they become ready. */

export type AiState = 'off' | 'starting' | 'ready' | 'failed';
export interface AiStatus { assistant: AiState; speech: AiState }

export interface Ai {
  readonly status: AiStatus;
  readonly llm: LlmProvider | null;
  readonly speech: SpeechRecogniser | null;
  onChange(listener: (status: AiStatus) => void): void;
  /** Starts the models on this computer. Call it once the app itself is running. */
  start(): void;
  stop(): void;
}

/** Nothing is connected. Used in tests, and when local models are turned off. */
export const noAi = (llm: LlmProvider | null = null): Ai => ({
  status: { assistant: llm ? 'ready' : 'off', speech: 'off' }, llm, speech: null, onChange: () => undefined, start: () => undefined, stop: () => undefined,
});

export function createAi(config: Config, log: (message: string) => void): Ai {
  const running: ModelServer[] = [];
  const listeners: ((status: AiStatus) => void)[] = [];
  const begin: (() => void)[] = [];
  let stopped = false;
  const ai = {
    status: { assistant: 'off', speech: 'off' } as AiStatus,
    llm: null as LlmProvider | null,
    speech: null as SpeechRecogniser | null,
    onChange: (listener: (status: AiStatus) => void) => { listeners.push(listener); },
    start: () => undefined as void,
    stop: () => { stopped = true; running.forEach(stopModel); },
  };
  const now = (change: Partial<AiStatus>) => { ai.status = { ...ai.status, ...change }; listeners.forEach((l) => l(ai.status)); };
  const run = async (part: 'language' | 'speech') => {
    const server = await startModel(part);
    if (stopped) stopModel(server); else running.push(server);
    return server;
  };

  if (config.llm) {
    ai.llm = createLlm(config.llm);
    ai.status.assistant = 'ready';
  } else if (config.localAi && canRun.language) {
    ai.status.assistant = 'starting';
    begin.push(() => void run('language').then(async (server) => {
      const llm = createLlm({ baseUrl: `${server.url}/v1`, model: 'local', apiKey: server.key });
      // The first answer is slow while the graphics card gets ready, so ask for one now.
      await llm.complete({ system: systemPrompt(''), messages: [{ role: 'user', content: 'Zoom in' }] }).catch(() => undefined);
      ai.llm = llm;
      now({ assistant: 'ready' });
      log('The language model is ready.');
    }).catch((e: Error) => { now({ assistant: 'failed' }); log(e.message); }));
  }
  if (config.localAi && canRun.speech) {
    ai.status.speech = 'starting';
    begin.push(() => void run('speech').then(async (server) => {
      const speech = createSpeech(server);
      for (const seconds of [1, 3, 6]) await speech.transcribe(silentWav(seconds), []).catch(() => undefined);
      ai.speech = speech;
      now({ speech: 'ready' });
      log('Speech recognition is ready.');
    }).catch((e: Error) => { now({ speech: 'failed' }); log(e.message); }));
  }
  ai.start = () => begin.splice(0).forEach((f) => f());
  return ai;
}
