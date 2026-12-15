import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../config.ts';

/**
 * The open-source programs and models that run on this computer. Versions and
 * checksums are fixed, so every computer gets exactly the same files.
 */

export const AI_DIR = resolve(ROOT, '.data/ai');

export interface Download { file: string; url: string; bytes: number; sha256: string }

const RUNTIME = 'b13304';
const release = (name: string) => `https://github.com/ggml-org/llama.cpp/releases/download/${RUNTIME}/${name}`;
const model = (repo: string, revision: string, file: string) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`;

/** llama.cpp (MIT licence). The Vulkan build uses NVIDIA, AMD and Intel graphics alike. */
const RUNTIMES: Record<string, Download> = {
  'win32-x64': {
    file: 'runtime.zip', url: release(`llama-${RUNTIME}-bin-win-vulkan-x64.zip`), bytes: 30533185,
    sha256: 'd1921e88a33f0d43b6a81cfd2703cecb46fa418c3a126834a6bcf7314f21f1ef',
  },
  'linux-x64': {
    file: 'runtime.tar.gz', url: release(`llama-${RUNTIME}-bin-ubuntu-vulkan-x64.tar.gz`), bytes: 28818510,
    sha256: '2758f180d2ef525e76e9204e47148f381c5c2640f6a83dcb147ea5c733c6219a',
  },
  'darwin-arm64': {
    file: 'runtime.tar.gz', url: release(`llama-${RUNTIME}-bin-macos-arm64.tar.gz`), bytes: 17586324,
    sha256: '6c4d5ed3789979c6fc1849fea865f81e1bb3cc076eda7c2dfeb5b8a00e27f769',
  },
};
export const runtime = RUNTIMES[`${process.platform}-${process.arch}`];
export const RUNTIME_DIR = resolve(AI_DIR, `llama-${RUNTIME}`);

/** Qwen3.5 4B, 4-bit (Apache 2.0): turns requests into app commands. */
export const LANGUAGE_MODEL: Download = {
  file: 'Qwen3.5-4B-Q4_K_M.gguf', bytes: 3032091584,
  url: model('ggml-org/Qwen3.5-4B-GGUF', '8d43d974efc48399cb58957ad49c8b26bf5a109c', 'Qwen3.5-4B-Q4_K_M.gguf'),
  sha256: '217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14',
};

/** Qwen3-ASR 1.7B, 8-bit (Apache 2.0): turns speech into text. */
export const SPEECH_MODEL: Download = {
  file: 'Qwen3-ASR-1.7B-Q8_0.gguf', bytes: 2165035232,
  url: model('ggml-org/Qwen3-ASR-1.7B-GGUF', '3b2c29585c2180452ccb14d3b6b58127f352400d', 'Qwen3-ASR-1.7B-Q8_0.gguf'),
  sha256: 'cd5f5ce9d7c9c03ff47d54d7f2726e63a39e61e3001640c5d08b6e4d3aed1e6d',
};
export const SPEECH_ENCODER: Download = {
  file: 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf', bytes: 355709376,
  url: model('ggml-org/Qwen3-ASR-1.7B-GGUF', '3b2c29585c2180452ccb14d3b6b58127f352400d', 'mmproj-Qwen3-ASR-1.7B-Q8_0.gguf'),
  sha256: '24eaf9a96fa94fe36ed0c1de68d44cccdb3f2229ee614e5b1b5bab951bc37883',
};

export const pathOf = (d: Download) => resolve(AI_DIR, d.file);
export const installed = (...files: Download[]) => files.every((f) => existsSync(pathOf(f)));
