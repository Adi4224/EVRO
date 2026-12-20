import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { buildApp } from './app.ts';
import { noAi } from './ai/index.ts';
import { loadConfig } from './config.ts';
import { createLimits } from './limits.ts';
import { createMatcher } from './matching.ts';
import { createGazetteer } from './providers/gazetteer.ts';
import { createGooglePlaces, createGoogleRouting } from './providers/google.ts';
import { createPhoton } from './providers/photon.ts';
import { createValhalla } from './providers/valhalla.ts';

/**
 * The server as a function on a web host such as Vercel. It looks up routes,
 * places and speed limits, and stores nothing. "npm run build:hosted" packs it
 * into one file, with the "data" folder beside it.
 */

const data = resolve(import.meta.dirname, 'data');
const config = loadConfig();
const google = config.profile === 'google' ? config.google : null;

const app = buildApp({
  config,
  store: null,
  routing: google ? createGoogleRouting(google.serverKey) : createValhalla(config.valhallaUrl),
  limits: google ? null : createLimits(config.valhallaUrl, [resolve(data, 'limits-visakhapatnam.json')], null),
  matcher: google ? null : createMatcher(config.valhallaUrl),
  places: google ? createGooglePlaces(google.serverKey) : createPhoton(config.photonUrl, createGazetteer(config.overpassUrl, resolve(data, 'names'))),
  // Anyone can open the address, so a paid language model is never connected here, even if a key is set.
  ai: noAi(),
});

export default async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await app.ready();
  app.server.emit('request', req, res);
}
