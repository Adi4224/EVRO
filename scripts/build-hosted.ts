import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';

/**
 * Builds EVRO for Vercel into ".vercel/output", in the layout Vercel describes
 * as its Build Output API: the app as plain files, and the server as one function.
 * Vercel itself builds in "apps/web", and passes the folder it expects.
 */

const root = resolve(import.meta.dirname, '..');
const output = process.argv[2] ? resolve(process.argv[2]) : resolve(root, '.vercel/output');
const api = resolve(output, 'functions/api.func');
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2));

rmSync(output, { recursive: true, force: true });
await build({ root: resolve(root, 'apps/web'), configFile: resolve(root, 'apps/web/vite.config.ts'), build: { outDir: resolve(output, 'static'), emptyOutDir: true } });
await build({
  configFile: false,
  root: resolve(root, 'apps/server'),
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: resolve(root, 'apps/server/src/hosted.ts'), outDir: api, target: 'node24', copyPublicDir: false,
    rolldownOptions: { output: { entryFileNames: 'index.mjs', codeSplitting: false } },
  },
});
mkdirSync(resolve(api, 'data'), { recursive: true });
cpSync(resolve(root, 'apps/server/data'), resolve(api, 'data'), { recursive: true });

json(resolve(api, '.vc-config.json'), { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60, regions: ['bom1'] });
json(resolve(output, 'config.json'), {
  version: 3,
  routes: [
    {
      src: '/(.*)', continue: true,
      headers: {
        'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'strict-origin-when-cross-origin',
        'permissions-policy': 'geolocation=(self), microphone=(self), camera=()', 'x-robots-tag': 'noindex',
      },
    },
    { src: '/assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api/(.*)', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/(.*)', status: 404, dest: '/index.html' },
  ],
});
console.log(`Ready for Vercel in ${output}`);
