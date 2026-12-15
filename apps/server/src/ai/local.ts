import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { AI_DIR, installed, LANGUAGE_MODEL, pathOf, RUNTIME_DIR, SPEECH_ENCODER, SPEECH_MODEL } from './files.ts';

/**
 * Runs the open-source models on this computer, as separate programs that only
 * this server can talk to. If one fails, the rest of the app keeps working.
 */

export interface ModelServer { url: string; key: string; pid: number }
type Part = 'language' | 'speech';

const PROGRAM = resolve(RUNTIME_DIR, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
const ARGUMENTS: Record<Part, string[]> = {
  // Thinking is off: short commands need a fast answer more than a long one.
  language: ['-m', pathOf(LANGUAGE_MODEL), '--ctx-size', '16384', '--reasoning', 'off'],
  speech: ['-m', pathOf(SPEECH_MODEL), '--mmproj', pathOf(SPEECH_ENCODER), '--ctx-size', '4096'],
};

export const canRun = { language: existsSync(PROGRAM) && installed(LANGUAGE_MODEL), speech: existsSync(PROGRAM) && installed(SPEECH_MODEL, SPEECH_ENCODER) };

const freePort = () => new Promise<number>((done, fail) => {
  const probe = createServer().on('error', fail).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});

/** A separate graphics card if there is one. The one built into the processor is several times slower. */
async function graphicsCard(): Promise<string | null> {
  try {
    const { stdout, stderr } = await promisify(execFile)(PROGRAM, ['--list-devices'], { windowsHide: true, timeout: 20_000 });
    const devices = [...`${stdout}\n${stderr}`.matchAll(/^\s+(\w+\d+): (.+?) \((\d+) MiB/gm)].map((m) => ({ id: m[1]!, name: m[2]! }));
    const separate = devices.find((d) => /nvidia|geforce|rtx|gtx|quadro|radeon (rx|pro)|\barc\b/i.test(d.name));
    return (separate ?? devices[0])?.id ?? null;
  } catch { return null; }
}
let card: Promise<string | null> | null = null;

const isHealthy = (s: ModelServer) => fetch(`${s.url}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
const answersToUs = (s: ModelServer) => fetch(`${s.url}/v1/models`, { headers: { authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);

export async function startModel(part: Part): Promise<ModelServer> {
  const note = resolve(AI_DIR, `${part}.running.json`);
  // One that outlived an earlier run is used again, instead of loading a second copy.
  try {
    const earlier = JSON.parse(readFileSync(note, 'utf8')) as ModelServer;
    if (await answersToUs(earlier)) return earlier;
  } catch { /* None is running. */ }

  card ??= graphicsCard();
  const device = await card;
  const port = await freePort();
  const key = randomBytes(24).toString('hex');
  const child = spawn(PROGRAM, [
    ...ARGUMENTS[part], '--host', '127.0.0.1', '--port', String(port), '--parallel', '1', '--no-webui', '--device', device ?? 'none',
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LLAMA_API_KEY: key } });
  const log = createWriteStream(resolve(AI_DIR, `${part}.log`));
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let gone: string | null = null;
  child.on('error', (e) => { gone = e.message; });
  child.on('exit', (code) => { gone ??= `it stopped with code ${code}`; });

  const server: ModelServer = { url: `http://127.0.0.1:${port}`, key, pid: child.pid ?? 0 };
  for (let i = 0; i < 360; i++) {
    if (gone) throw new Error(`The ${part} model could not start: ${gone}. See .data/ai/${part}.log.`);
    if (await isHealthy(server)) {
      writeFileSync(note, JSON.stringify(server));
      return server;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`The ${part} model took too long to start. See .data/ai/${part}.log.`);
}

export function stopModel(server: ModelServer): void {
  try { process.kill(server.pid); } catch { /* Already gone. */ }
}
