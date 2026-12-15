import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { INCIDENT_CATEGORIES, SEVERITIES, VEHICLES, type LatLng, type VehiclePosition } from '@evro/core';
import type { Ai } from './ai/index.ts';
import { LOCAL } from './people.ts';
import { fromApp, latLng, parse, uuid, vehicle } from './requests.ts';
import type { Store } from './store.ts';
import { UserError } from './upstream.ts';

/**
 * What only the version on your own computer has, because it needs its database
 * or the computer itself: live updates, stored reports and recorded trips.
 * On a web host, reports stay in the browser and trips are not recorded.
 */

interface Needs {
  store: Store;
  ai: Ai;
  port: number;
  provider: 'google' | 'valhalla';
  roadAt(location: LatLng): Promise<LatLng | null>;
  openBrowser?: (url: string) => Promise<void>;
}

/** There is no sign-in here, so every request acts as the local driver. */
function actor(req: FastifyRequest): string {
  fromApp(req);
  return LOCAL.driver;
}

export function addLocalRoutes(app: FastifyInstance, { store, ai, port, provider, roadAt, openBrowser }: Needs): void {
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

  // Claude's preview window blocks the microphone and GPS, so it offers this. The address is always this app's own.
  app.post('/api/open-in-browser', async (req) => {
    actor(req);
    if (!openBrowser) throw new UserError(501, 'unavailable', 'This server cannot open a browser.');
    await openBrowser(`http://localhost:${port}`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Incidents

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
    await store.startSession(actor(req), { ...body, provider });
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
}
