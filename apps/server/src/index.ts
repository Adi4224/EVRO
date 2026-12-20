import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { buildApp } from './app.ts';
import { createAi } from './ai/index.ts';
import { loadConfig, ROOT } from './config.ts';
import { openDb } from './db.ts';
import { createLimits } from './limits.ts';
import { createMatcher } from './matching.ts';
import { createGazetteer } from './providers/gazetteer.ts';
import { createGooglePlaces, createGoogleRouting } from './providers/google.ts';
import { createPhoton } from './providers/photon.ts';
import { createValhalla } from './providers/valhalla.ts';
import { createStore } from './store.ts';

const dev = process.argv.includes('--dev');
const webRoot = resolve(ROOT, 'apps/web');

/** Opens an address in the browser this computer normally uses. */
const openBrowser = (url: string) => new Promise<void>((resolve, reject) => {
  const [command, ...args] = process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const child = spawn(command!, args, { detached: true, stdio: 'ignore' });
  child.once('error', reject);
  child.once('spawn', () => { child.unref(); resolve(); });
});

async function main() {
  const config = loadConfig();
  const db = await openDb(resolve(ROOT, '.data/db'));
  const store = createStore(db);
  const google = config.profile === 'google' ? config.google : null;

  const ai = createAi(config, (message) => console.log(message));

  const app = buildApp({
    config,
    store,
    routing: google ? createGoogleRouting(google.serverKey) : createValhalla(config.valhallaUrl),
    limits: google ? null : createLimits(config.valhallaUrl, [resolve(import.meta.dirname, '../data/limits-visakhapatnam.json')], resolve(ROOT, '.data/limits')),
    matcher: google ? null : createMatcher(config.valhallaUrl),
    places: google ? createGooglePlaces(google.serverKey) : createPhoton(config.photonUrl, createGazetteer(config.overpassUrl, resolve(ROOT, '.data/names'))),
    ai,
    openBrowser,
  });

  if (dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: { server: app.server } }, appType: 'spa' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found', message: 'No such address.' });
      reply.hijack();
      vite.middlewares(req.raw, reply.raw);
    });
    app.addHook('onClose', () => vite.close());
  } else {
    const dist = resolve(webRoot, 'dist');
    if (!existsSync(dist)) throw new Error('The app has not been built yet. Run "npm start", which builds it first.');
    await app.register(fastifyStatic, { root: dist });
  }

  await store.runRetention();
  const hourly = setInterval(() => void store.runRetention().catch((e) => app.log.error(e)), 60 * 60_000);
  const saveCopy = () => db.backUp().catch((e: Error) => console.warn(`No copy of the data was saved: ${e.message}`));
  const copies = setInterval(saveCopy, 15 * 60_000);

  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    clearInterval(hourly);
    clearInterval(copies);
    ai.stop();
    app.server.closeAllConnections();
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop); // The terminal window was closed.

  // Loopback only: local mode has no sign-in, so nothing else may connect.
  await app.listen({ port: config.port, host: '127.0.0.1' });
  console.log(`Ready at http://localhost:${config.port}  (${config.profile === 'google' ? 'Google' : 'OpenStreetMap'} version)`);
  // Only now, so a second copy of the app that cannot start leaves no models running.
  ai.start();
  await saveCopy();
}

main().catch((error: Error & { code?: string }) => {
  console.error(error.code === 'EADDRINUSE' ? 'That port is already in use. Set PORT in .env to another number.' : error.message);
  process.exit(1);
});
