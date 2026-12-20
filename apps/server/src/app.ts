import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cumulativeDistances, distanceM, locateOnPath, MAX_STOPS, NEARBY_KINDS, offsetPoint, soundsLike, type LatLng, type NearbyPlace } from '@evro/core';
import type { Ai } from './ai/index.ts';
import { systemPrompt } from './assistant.ts';
import type { Config } from './config.ts';
import { LIMITS_ZOOM, type LimitsProvider, type SentLimit } from './limits.ts';
import { addLocalRoutes } from './local.ts';
import type { Matcher } from './matching.ts';
import { LOCAL } from './people.ts';
import { fromApp, language, latLng, parse, queryPoint, vehicle } from './requests.ts';
import type { PlacesProvider, RoutingProvider } from './providers/types.ts';
import type { Store } from './store.ts';
import { UserError } from './upstream.ts';

export interface Services {
  config: Config;
  routing: RoutingProvider;
  /** Null where the map provider does not allow or offer them. */
  limits?: LimitsProvider | null;
  /** Finds the roads under a recorded ride. Null where the map provider cannot. */
  matcher?: Matcher | null;
  places: PlacesProvider;
  ai: Ai;
  /** Null on a web host, where nothing is stored. */
  store: Store | null;
  openBrowser?: (url: string) => Promise<void>;
}

/** The address Capacitor gives the pages inside the Android app. */
const PHONE_APP = 'https://localhost';

/** A 60 m square. Enough to rule out one stretch of road and nothing else. */
const smallSquare = (p: LatLng) => [45, 135, 225, 315, 45].map((bearing) => offsetPoint(p, bearing, 42));

/** Roadblocks that could matter for a trip, as the database would choose them: 50 km around it, closed for 10 m on a road and 30 m beside one. */
function closuresNear(blocked: (LatLng & { onRoad: boolean })[], stops: LatLng[]): LatLng[][] {
  const along = cumulativeDistances(stops);
  return blocked
    .filter((b) => (locateOnPath(stops, along, b)?.offsetM ?? distanceM(stops[0]!, b)) < 50_000)
    .map((b) => [0, 90, 180, 270, 0].map((bearing) => offsetPoint(b, bearing, b.onRoad ? 10 : 30)));
}

export function buildApp({ config, routing, limits = null, matcher = null, places, ai, store, openBrowser }: Services): FastifyInstance {
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 4 * 1024 * 1024 });

  // On your own computer there is no sign-in, so only this computer may use the server. Checking the host name
  // also stops other websites from reaching it through a disguised address.
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'strict-origin-when-cross-origin' });
    // On a web host there is nothing private to reach, but only the app itself may use it.
    if (!store) {
      // The phone app brings its pages along, so for a browser its requests come from elsewhere.
      if (req.headers.origin === PHONE_APP) {
        reply.headers({ 'access-control-allow-origin': PHONE_APP, vary: 'origin' });
        if (req.method === 'OPTIONS') return reply.headers({ 'access-control-allow-headers': 'content-type, x-evro-client', 'access-control-allow-methods': 'GET, POST', 'access-control-max-age': '86400' }).status(204).send();
      }
      return fromApp(req);
    }
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== 'localhost' && host !== '127.0.0.1') throw new UserError(403, 'local_only', 'This server only answers requests from this computer.');
  });

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (error instanceof UserError) return reply.status(error.status).send({ error: error.code, message: error.message });
    if (error.code === '42501') return reply.status(403).send({ error: 'forbidden', message: 'Your role is not allowed to do this.' });
    if (error.statusCode && error.statusCode < 500) return reply.status(error.statusCode).send({ error: 'invalid', message: error.message });
    req.log.error(error);
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong on the server. Its log has the details.' });
  });

  // ---------------------------------------------------------------- Setup

  app.get('/api/config', async () => ({
    profile: config.profile,
    capabilities: routing.capabilities,
    google: config.profile === 'google' && config.google ? { browserKey: config.google.browserKey, mapId: config.google.mapId } : null,
    ai: ai.status,
    hosted: store === null,
    account: config.account,
  }));

  // ---------------------------------------------------------------- Places

  app.get('/api/places/search', async (req) => {
    const q = parse(z.object({
      q: z.string().trim().min(2).max(200), lang: language, session: z.string().max(100).optional(),
      lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(),
    }), req.query);
    const near = q.lat !== undefined && q.lng !== undefined ? { lat: q.lat, lng: q.lng } : null;
    return places.search(q.q, near, q.lang, q.session ?? null);
  });

  app.get('/api/places/locate', async (req) => {
    const q = parse(z.object({ id: z.string().min(1).max(300), session: z.string().max(100).optional() }), req.query);
    return places.locate(q.id, q.session ?? null);
  });

  app.get('/api/places/describe', async (req) => {
    const q = parse(queryPoint, req.query);
    return (await places.describe({ lat: q.lat, lng: q.lng }, q.lang)) ?? { none: true };
  });

  app.get('/api/places/nearby', async (req): Promise<NearbyPlace[]> => {
    const q = parse(queryPoint.extend({ kind: z.enum(NEARBY_KINDS), vehicle }), req.query);
    const here = { lat: q.lat, lng: q.lng };
    const found = await places.nearby(q.kind, here, q.lang, q.vehicle);
    // General hospitals first, then the closest, before asking for driving times.
    const near = found.sort((a, b) => Number(a.specialist) - Number(b.specialist) || a.distanceM - b.distanceM).slice(0, 10);
    const times = await routing.drivingTimes(here, near.map((h) => h.location), q.vehicle).catch(() => near.map(() => null));
    return near
      .map((h, i) => ({ ...h, driveSeconds: times[i]?.seconds ?? null, driveMeters: times[i]?.meters ?? null }))
      .sort((a, b) => Number(a.specialist) - Number(b.specialist)
        || (a.driveSeconds ?? Infinity) - (b.driveSeconds ?? Infinity) || a.distanceM - b.distanceM);
  });

  app.get('/api/limits/:x/:y', async (req, reply): Promise<SentLimit[]> => {
    const index = z.coerce.number().int().min(0).max(2 ** LIMITS_ZOOM - 1);
    const { x, y } = parse(z.object({ x: index, y: index }), req.params);
    if (!limits) throw new UserError(404, 'unavailable', 'This map version has no speed limits.');
    const roads = await limits.tile(x, y);
    // A web host has no folder to keep them in, but its cache can.
    if (!store) reply.header('cache-control', 'public, max-age=3600, s-maxage=2592000');
    return roads;
  });

  // ---------------------------------------------------------------- Routes

  app.post('/api/routes', async (req) => {
    const body = parse(z.object({
      origin: latLng, destination: latLng, headingDeg: z.number().nullable().default(null), language, vehicle,
      via: z.array(z.object({ id: z.string().max(60), name: z.string().max(200), location: latLng, area: z.boolean() })).max(MAX_STOPS).default([]),
      simulated: z.boolean().default(false), trafficDetail: z.boolean().default(false), quick: z.boolean().default(false),
      // Points to stay away from, to find a way that is really different.
      awayFrom: z.array(latLng).max(4).default([]),
      // Answer "no route" instead of routes through a roadblock.
      mustAvoid: z.boolean().default(false),
      // Roadblocks kept in the browser. Used only on a web host, because this computer has its own list.
      blocked: z.array(latLng.extend({ onRoad: z.boolean() })).max(50).default([]),
    }), req.body);
    const { simulated, awayFrom, mustAvoid, blocked, ...rest } = body;
    fromApp(req);
    const stops = [body.origin, ...body.via.map((v) => v.location), body.destination];
    const closures = !routing.capabilities.excludeAreas ? [] : store ? await store.closures(LOCAL.driver, stops, simulated) : closuresNear(blocked, stops);
    const avoid = [...closures, ...(routing.capabilities.excludeAreas ? awayFrom.map(smallSquare) : [])];
    try {
      return { routes: await routing.computeRoutes({ ...rest, avoid }), closuresAvoided: closures.length, closuresUnavoidable: false };
    } catch (error) {
      if (!(error instanceof UserError) || !['no_route', 'no_road'].includes(error.code) || closures.length === 0 || awayFrom.length || mustAvoid) throw error;
      // Every way is closed. Show the routes anyway, so the roadblock can be seen on them.
      return { routes: await routing.computeRoutes({ ...rest, avoid: [] }), closuresAvoided: 0, closuresUnavoidable: true };
    }
  });

  // Where a vehicle on this stretch of road can turn off.
  app.post('/api/junctions', async (req) => {
    fromApp(req);
    const { location } = parse(z.object({ location: latLng }), req.body);
    return { junctions: await routing.junctions?.(location) ?? [] };
  });

  // The roads under a recorded ride. The app sends it in parts and works out the rest itself. Nothing is kept here.
  app.post('/api/rides/match', async (req) => {
    fromApp(req);
    const body = parse(z.object({ part: z.array(latLng).min(2).max(3000), vehicle }), req.body);
    if (!matcher) throw new UserError(404, 'unavailable', 'This map version cannot find the roads under a ride.');
    return matcher(body.part, body.vehicle);
  });

  /** A report must not wait long for this. Without an answer, a wider area is closed. */
  const roadAt = (location: LatLng) => Promise.race([
    routing.nearestRoad?.(location).catch(() => null) ?? null,
    new Promise<null>((r) => { setTimeout(r, 3000, null).unref(); }),
  ]);

  if (store) addLocalRoutes(app, { store, ai, port: config.port, provider: routing.id, roadAt, openBrowser });
  else {
    app.post('/api/road', async (req) => ({ road: await roadAt(parse(z.object({ location: latLng }), req.body).location) }));
  }

  // ---------------------------------------------------------------- Assistant

  app.post('/api/assistant', async (req) => {
    if (!ai.llm) throw new UserError(503, 'no_llm', ai.status.assistant === 'starting' ? 'The language model is still starting.' : 'No language model is connected.');
    const toolCall = z.object({ id: z.string(), name: z.string(), input: z.unknown() });
    const body = parse(z.object({
      situation: z.string().max(4000),
      messages: z.array(z.discriminatedUnion('role', [
        z.object({ role: z.literal('user'), content: z.string().max(2000) }),
        z.object({ role: z.literal('assistant'), content: z.string().max(4000), toolCalls: z.array(toolCall).default([]) }),
        z.object({ role: z.literal('tool'), toolCallId: z.string(), content: z.string().max(8000) }),
      ])).min(1).max(60),
    }), req.body);
    return ai.llm.complete({ system: systemPrompt(body.situation), messages: body.messages });
  });

  app.post('/api/speech', async (req) => {
    fromApp(req);
    if (!ai.speech) throw new UserError(503, 'no_speech', ai.status.speech === 'starting' ? 'Speech recognition is still starting.' : 'Speech recognition is not set up on this computer.');
    const body = parse(z.object({ wav: z.base64().max(2_000_000), near: latLng.nullable().default(null), names: z.array(z.string().max(100)).max(20).default([]), quick: z.boolean().default(false) }), req.body);
    const wav = Buffer.from(body.wav, 'base64');
    // First without hints, so nothing is swapped in. Then again with the names that sound like what was heard.
    const first = await ai.speech.transcribe(wav, []);
    if (body.quick || !first) return { text: first };
    const said = body.names.filter((n) => first.split(/[^\p{L}]+/u).some((w) => w.length > 3 && soundsLike(w, n) >= 0.7));
    const names = [...new Set([...said, ...(body.near ? places.namesLike(first, body.near) : [])])];
    return { text: names.length ? await ai.speech.transcribe(wav, names) || first : first };
  });

  return app;
}
