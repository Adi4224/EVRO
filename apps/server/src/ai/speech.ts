import { fetchJson, UserError } from '../upstream.ts';
import type { ModelServer } from './local.ts';

/** Turns recorded speech into text. Replace this to use another recogniser. */
export interface SpeechRecogniser {
  /** `names` are places the person may mention. Keep the list short: with a long one, the model swaps in names nobody said. */
  transcribe(wav: Buffer, names: string[]): Promise<string>;
}

export const MAX_NAMES = 12;

export function createSpeech(server: ModelServer): SpeechRecogniser {
  return {
    async transcribe(wav, names) {
      const { status, body } = await fetchJson<{ choices?: { message?: { content?: string } }[] }>(`${server.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${server.key}` },
        body: JSON.stringify({
          temperature: 0, max_tokens: 200,
          messages: [
            ...(names.length ? [{ role: 'system', content: names.slice(0, MAX_NAMES).join(', ') }] : []),
            { role: 'user', content: [{ type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } }] },
          ],
        }),
      }, { name: 'Speech recognition', timeoutMs: 30_000 });
      const text = body.choices?.[0]?.message?.content;
      if (status !== 200 || text === undefined) throw new UserError(502, 'speech', 'Speech recognition could not read that recording. Try again.');
      return text.replace(/^language \w+\s*<asr_text>/i, '').replace(/<[^>]+>/g, '').trim();
    },
  };
}

/** Silence in the format the app records: 16 kHz, one channel, 16 bits. */
export function silentWav(seconds: number): Buffer {
  const bytes = Math.round(16_000 * seconds) * 2;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + bytes, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(bytes, 40);
  return Buffer.concat([head, Buffer.alloc(bytes)]);
}
