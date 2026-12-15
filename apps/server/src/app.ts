import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { INCIDENT_CATEGORIES, MAX_STOPS, NEARBY_KINDS, offsetPoint, SEVERITIES, soundsLike, VEHICLE_KINDS, VEHICLES, type LatLng, type NearbyPlace, type VehiclePosition } from '@evro/core';
import type { Ai } from './ai/index.ts';
import { systemPrompt } from './assistant.ts';
import type { Config } from './config.ts';
import { LIMITS_ZOOM, type LimitsProvider, type SentLimit } from './limits.ts';
import { LOCAL } from './db.ts';
import type { PlacesProvider, RoutingProvider } from './providers/types.ts';
import type { Store } from './store.ts';
import { UserError } from './upstream.ts';

export interface Services {
  config: Config;
  routing: RoutingProvider;
  /** Null where the map provider does not allow or offer them. */
  limits?: LimitsProvider | null;
  places: PlacesProvider;
  ai: Ai;
  store: Store;
  openBrowser?: (url: string) => Promise<void>;
}

const latLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const language = z.enum(['en-IN', 'hi-IN']).default('en-IN');
/** Older pages that are still open do not say what is driven. */
const vehicle = z.enum(VEHICLE_KINDS).default('ambulance');
const queryPoint = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), lang: language });
const uuid = z.uuid();

/** A 60 m square. Enough to rule out one stretch of road and nothing else. */
const smallSquare = (p: LatLng) => [45, 135, 225, 315, 45].map((bearing) => offsetPoint(p, bearing, 42));

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new UserError(400, 'invalid', result.error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '));
}

/**
 * Local mode has no sign-in, so every request acts as the local driver. Other
 * websites cannot send this header, so they cannot use the server.
 */
function actor(req: FastifyRequest): string {
  if (req.headers['x-evro-client'] === 'web') return LOCAL.driver;
  throw new UserError(401, 'unknown_client', 'This request did not come from the EVRO app.');
}

export function buildApp({ config, routing, limits = null, places, ai, store, openBrowser }: Services): FastifyInstance {
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 4 * 1024 * 1024 });

  // Without sign-in, only this computer may use the server. Checking the host name
  // also stops other websites from reaching it through a disguised address.
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'strict-origin-when-cross-origin' });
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

  // ---------------------------------------------------------------- Live updates

  const listeners = new Set<(event: string, data: unknown) => void>();
  const broadcast = (event: string, data: unknown) => listeners.forEach((send) => send(event, data));
  const vehicles = new Map<string, VehiclePosition>();

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('ready', {});
    send('ai', ai.status);
    for (const v of vehicles.values()) if (Date.now() - Date.parse(v.at) < 60_000) send('vehicle', v);
    listeners.add(send);
    const beat = setInterval(() => reply.raw.write(': still here\n\n'), 20_000);
    req.raw.on('close', () => { clearInterval(beat); listeners.delete(send); });
  });
  app.addHook('preClose', async () => listeners.clear());
  ai.onChange((status) => broadcast('ai', status));

  // ---------------------------------------------------------------- Setup

  // Claude's preview window blocks the microphone and GPS, so it offers this. The address is always this app's own.
  app.post('/api/open-in-browser', async (req) => {
    actor(req);
    if (!openBrowser) throw new UserError(501, 'unavailable', 'This server cannot open a browser.');
    await openBrowser(`http://localhost:${config.port}`);
    return { ok: true };
  });

  app.get('/api/config', async () => ({
    profile: config.profile,
    capabilities: routing.capabilities,
    google: config.profile === 'google' && config.google ? { browserKey: config.google.browserKey, mapId: config.google.mapId } : null,
    ai: ai.status,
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

  app.get('/api/limits/:x/:y', async (req): Promise<SentLimit[]> => {
    const index = z.coerce.number().int().min(0).max(2 ** LIMITS_ZOOM - 1);
    const { x, y } = parse(z.object({ x: index, y: index }), req.params);
    if (!limits) throw new UserError(404, 'unavailable', 'This map version has no speed limits.');
    return limits.tile(x, y);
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
    }), req.body);
    const { simulated, awayFrom, mustAvoid, ...rest } = body;
    const closures = routing.capabilities.excludeAreas
      ? await store.closures(actor(req), [body.origin, ...body.via.map((v) => v.location), body.destination], simulated) : [];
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
    actor(req);
    const { location } = parse(z.object({ location: latLng }), req.body);
    return { junctions: await routing.junctions?.(location) ?? [] };
  });

  // ---------------------------------------------------------------- Incidents

  /** A report must not wait long for this. Without an answer, a wider area is closed. */
  const roadAt = (location: LatLng) => Promise.race([
    routing.nearestRoad?.(location).catch(() => null) ?? null,
    new Promise<null>((r) => { setTimeout(r, 3000, null).unref(); }),
  ]);

  app.get('/api/incidents', async (req) => store.incidents(actor(req)));

  app.post('/api/incidents', async (req, reply) => {
    const body = parse(z.object({
      id: uuid, category: z.enum(INCIDENT_CATEGORIES), severity: z.enum(SEVERITIES).default('moderate'),
      description: z.string().trim().max(1000).nullable().default(null), location: latLng,
      affectedRoad: z.string().trim().max(200).nullable().default(null), simulated: z.boolean().default(false), blocksRoad: z.boolean().default(false),
      // The place was taken from a route, so it is on a road already.
      onRoad: z.boolean().default(false),
      observedAt: z.iso.datetime().refine((t) => Date.parse(t) < Date.now() + 60_000, 'must not be in the future'),
    }), req.body);
    const { onRoad, ...report } = body;
    const incident = await store.report(actor(req), { ...report, road: !body.blocksRoad ? null : onRoad ? body.location : await roadAt(body.location) });
    broadcast('incident', incident);
    return reply.status(201).send(incident);
  });

  app.post('/api/incidents/:id/change', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const { to } = parse(z.object({ to: z.enum(['blocked', 'open', 'cleared']) }), req.body);
    const there = to === 'blocked' ? (await store.incidents(actor(req))).find((i) => i.id === id)?.location : undefined;
    const incident = await store.change(actor(req), id, to, there ? await roadAt(there) : null);
    if (!incident) throw new UserError(404, 'not_found', 'That incident no longer exists.');
    broadcast('incident', incident);
    return incident;
  });

  // ---------------------------------------------------------------- Trips

  app.post('/api/sessions', async (req, reply) => {
    const body = parse(z.object({
      id: uuid, preference: z.enum(['fastest', 'shortest', 'least_congested', 'most_reliable', 'emergency_priority']),
      simulated: z.boolean(), vehicle, origin: latLng, destination: latLng,
      destinationPlaceId: z.string().max(300).nullable(), destinationLabel: z.string().max(200).nullable(),
      options: z.array(z.object({
        rank: z.number().int().min(0), path: z.array(latLng).min(2), distanceM: z.number().min(0), durationS: z.number().min(0), score: z.unknown(),
      })).max(6),
    }), req.body);
    await store.startSession(actor(req), { ...body, provider: routing.id });
    return reply.status(201).send({ id: body.id });
  });

  app.post('/api/sessions/:id/events', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({
      kind: z.enum(['started', 'route_selected', 'deviated', 'recalculated', 'alternative_suggested', 'alternative_accepted', 'alternative_declined', 'stop_reached', 'stops_changed', 'arrived', 'cancelled']),
      location: latLng.nullable().default(null), incidentId: uuid.nullable().default(null), details: z.record(z.string(), z.unknown()).default({}),
    }), req.body);
    await store.logEvent(actor(req), id, body);
    return { ok: true };
  });

  // A last position can arrive after the end of its trip. It must not bring the vehicle back.
  const ended = new Set<string>();
  app.post('/api/sessions/:id/end', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(z.object({ status: z.enum(['arrived', 'cancelled']), distanceM: z.number().min(0), durationS: z.number().min(0) }), req.body);
    await store.endSession(actor(req), id, body);
    ended.add(id);
    vehicles.delete(LOCAL.vehicle);
    broadcast('vehicle_gone', { vehicleId: LOCAL.vehicle });
    return { ok: true };
  });

  app.post('/api/vehicle/position', async (req) => {
    const body = parse(z.object({
      sessionId: uuid.nullable(), location: latLng, accuracyM: z.number().min(0), headingDeg: z.number().min(0).lt(360).nullable(),
      speedMps: z.number().min(0).nullable(), at: z.iso.datetime(), simulated: z.boolean(), vehicle,
    }), req.body);
    const user = actor(req);
    if (body.sessionId && ended.has(body.sessionId)) return { ok: true };
    // Practice positions are shown live but never stored with real ones.
    if (!body.simulated) await store.savePosition(user, body);
    const position: VehiclePosition = {
      vehicleId: LOCAL.vehicle, callSign: `${VEHICLES[body.vehicle].label} 1`, kind: body.vehicle, location: body.location, headingDeg: body.headingDeg,
      speedMps: body.speedMps, at: body.at, simulated: body.simulated,
    };
    vehicles.set(position.vehicleId, position);
    broadcast('vehicle', position);
    return { ok: true };
  });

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
    actor(req);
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
