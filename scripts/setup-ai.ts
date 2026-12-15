import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AI_DIR, LANGUAGE_MODEL, pathOf, runtime, RUNTIME_DIR, SPEECH_ENCODER, SPEECH_MODEL, type Download } from '../apps/server/src/ai/files.ts';

/** Downloads the local language and speech models. Safe to run again: it continues where it stopped. */

const gb = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

async function checksum(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function fetchFile(d: Download): Promise<void> {
  const target = pathOf(d);
  if (existsSync(target)) return console.log(`${d.file}: already here`);
  const part = `${target}.part`;
  for (let attempt = 1; ; attempt++) {
    const have = existsSync(part) ? statSync(part).size : 0;
    try {
      if (have < d.bytes) {
        const res = await fetch(d.url, { headers: have ? { range: `bytes=${have}-` } : {} });
        if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
        const append = res.status === 206;
        let done = append ? have : 0;
        let shown = 0;
        const body = Readable.fromWeb(res.body as never);
        body.on('data', (chunk: Buffer) => {
          done += chunk.length;
          if (Date.now() - shown < 2000) return;
          shown = Date.now();
          console.log(`${d.file}: ${Math.floor((done / d.bytes) * 100)}% of ${gb(d.bytes)}`);
        });
        await pipeline(body, createWriteStream(part, { flags: append ? 'a' : 'w' }));
      }
      break;
    } catch (error) {
      if (attempt >= 8) throw new Error(`${d.file} could not be downloaded: ${(error as Error).message}. Run this again to continue.`);
      console.log(`${d.file}: connection lost, continuing`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  if (await checksum(part) !== d.sha256) {
    rmSync(part);
    throw new Error(`${d.file} did not match its checksum, so it was deleted. Run this again.`);
  }
  renameSync(part, target);
  console.log(`${d.file}: ready`);
}

async function main() {
  if (!runtime) throw new Error(`There is no ready-made runtime for ${process.platform} ${process.arch}. Use LLM_BASE_URL in .env with a model server of your own.`);
  mkdirSync(AI_DIR, { recursive: true });
  const files = [LANGUAGE_MODEL, SPEECH_MODEL, SPEECH_ENCODER];
  console.log(`Downloading to ${AI_DIR}. About ${gb(files.reduce((n, f) => n + f.bytes, runtime.bytes))} in total.`);
  if (!existsSync(RUNTIME_DIR)) {
    await fetchFile(runtime);
    const unpacking = `${RUNTIME_DIR}.part`;
    rmSync(unpacking, { recursive: true, force: true });
    mkdirSync(unpacking);
    // The tar that comes with Windows also opens zip files. Git's does not, so name it fully.
    const tar = process.platform === 'win32' ? resolve(process.env.SystemRoot ?? 'C:/Windows', 'System32/tar.exe') : 'tar';
    const result = spawnSync(tar, ['-xf', pathOf(runtime), '-C', unpacking], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('The runtime could not be unpacked.');
    renameSync(unpacking, RUNTIME_DIR);
    rmSync(pathOf(runtime));
  }
  for (const f of files) await fetchFile(f);
  console.log('Done. Start the app again to use the local models.');
}

main().catch((error: Error) => { console.error(error.message); process.exit(1); });
