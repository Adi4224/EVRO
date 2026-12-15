import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearingDeg, decodePolyline, distanceM, offsetPoint, type Incident, type LatLng, type Route } from '@evro/core';
import { noAi } from '../src/ai/index.ts';
import { createSpeech, silentWav } from '../src/ai/speech.ts';
import { buildApp } from '../src/app.ts';
import { createLlm } from '../src/assistant.ts';
import { loadConfig } from '../src/config.ts';
import { createLimits, policeLimit, readOrder, readTile } from '../src/limits.ts';
import { openDb, type Db } from '../src/db.ts';
import { createGooglePlaces, createGoogleRouting } from '../src/providers/google.ts';
import { createPhoton } from '../src/providers/photon.ts';
import { looksSpecialist, type PlacesProvider, type RouteRequest, type RoutingProvider } from '../src/providers/types.ts';
import { areasToAvoid, costingFor, createValhalla, roadName, tidyInstruction } from '../src/providers/valhalla.ts';
import { createStore } from '../src/store.ts';
import { spacer, UserError } from '../src/upstream.ts';

const sample = JSON.parse(readFileSync(resolve(import.meta.dirname, 'valhalla-route.json'), 'utf8')) as { trip: { summary: { length: number } }; alternates: unknown[] };
const A = { lat: 16.518, lng: 80.619 };
const B = { lat: 16.5062, lng: 80.648 };
const request: RouteRequest = { origin: A, destination: B, via: [], quick: false, headingDeg: null, language: 'en-IN', avoid: [], trafficDetail: false, vehicle: 'ambulance' };

/** Replaces the network. Each handler answers one address. */
function network(handler: (url: string, init: RequestInit) => unknown) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : {}, headers: init.headers as Record<string, string> });
    const answer = handler(url, init);
    return answer instanceof Response ? answer : Response.json(answer);
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('settings', () => {
  it('uses the OpenStreetMap version when nothing is set', () => {
    expect(loadConfig({})).toMatchObject({ profile: 'open', google: null, llm: null });
  });
  it('explains what is missing for the Google version', () => {
    expect(() => loadConfig({ MAP_PROFILE: 'google', GOOGLE_MAPS_BROWSER_KEY: '' })).toThrow(/MAP_PROFILE=open/);
  });
});

describe('Valhalla routing', () => {
  it('converts a real response', async () => {
    const calls = network((_u, init) => (String(init.body).includes('"shortest":true') ? { trip: sample.trip } : sample));
    const routes = await createValhalla('http://localhost:8002').computeRoutes(request);
    const first = routes[0]!;
    expect(routes.length).toBeGreaterThanOrEqual(2);
    expect(first.distanceM).toBeCloseTo(sample.trip.summary.length * 1000);
    expect(first.maneuvers[0]!.kind).toBe('depart');
    expect(first.maneuvers.at(-1)!.kind).toBe('arrive');
    expect(first.maneuvers.at(-1)!.pathIndex).toBe(first.path.length - 1);
    expect(first.maneuvers.reduce((s, m) => s + m.durationS, 0)).toBeCloseTo(first.durationS, 0);
    expect(first.freeFlowS).toBeNull();
    expect(first.provenance).toMatchObject({ source: 'openstreetmap', freshness: 'typical' });
    expect(routes.filter((r) => r.isShortestOption)).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
  it('sends closures as areas to avoid, in longitude-latitude order', async () => {
    const calls = network(() => sample);
    await createValhalla('http://localhost:8002').computeRoutes({ ...request, avoid: [[A, B, A]] });
    // The square around the area, as longitude and latitude.
    expect(calls[0]!.body.exclude_polygons).toEqual([[[A.lng, B.lat], [B.lng, B.lat], [B.lng, A.lat], [A.lng, A.lat], [A.lng, B.lat]]]);
  });
  it('routes each vehicle by its own rules', async () => {
    expect(costingFor('car').costing).toBe('auto');
    expect(costingFor('ambulance')).toEqual({ costing: 'auto', options: { height: 2.6, width: 2.1 } });
    expect(costingFor('fire_truck')).toMatchObject({ costing: 'truck', options: { height: 3.2, weight: 16, hazmat: false } });
    const calls = network((url) => (url.endsWith('/route') ? sample : { sources_to_targets: [[{ time: 60, distance: 1 }]] }));
    const valhalla = createValhalla('http://localhost:8002');
    await valhalla.computeRoutes({ ...request, vehicle: 'bike' });
    expect(await valhalla.drivingTimes(A, [B], 'fire_truck')).toEqual([{ seconds: 60, meters: 1000 }]);
    expect(calls[0]!.body).toMatchObject({ costing: 'motorcycle', costing_options: { motorcycle: {} } });
    expect(calls.at(-1)!.body).toMatchObject({ costing: 'truck', costing_options: { truck: { width: 2.5 } } });
  });
  it('explains errors in plain words', async () => {
    network(() => Response.json({ error_code: 154, error: 'Path distance exceeds' }, { status: 400 }));
    await expect(createValhalla('http://localhost:8002').computeRoutes(request)).rejects.toThrow(/too far apart/);
  });
  it('reads Indian road numbers', () => {
    expect(roadName(['Eluru Road', 'NH16'])).toBe('NH 16');
    expect(roadName(['AH45', 'NH-65'])).toBe('NH 65');
    expect(roadName(['MDR074', 'MG Road'])).toBe('MG Road');
    expect(roadName(undefined)).toBeNull();
    expect(roadName(['Anakapalli - Visakhapatnam - Anandapuram Road'])).toBe('Anakapalli - Anandapuram Road');
    expect(roadName(['Gajuwaka - Scindia Road'])).toBe('Gajuwaka - Scindia Road');
  });
  it('says one name per road, and finishes the Hindi roundabout sentence', () => {
    const aliases = [['MG Road', 'MDR074', 'Mahatma Gandhi Road']];
    expect(tidyInstruction('Turn left onto MG Road/MDR074/Mahatma Gandhi Road.', aliases)).toBe('Turn left onto MG Road.');
    expect(tidyInstruction('Turn left onto MG Road, MDR074.', aliases)).toBe('Turn left onto MG Road.');
    expect(tidyInstruction('Turn left onto yarada Beach Road.', [['yarada Beach Road']])).toBe('Turn left onto Yarada Beach Road.');
    expect(tidyInstruction('Enter the roundabout and take the 2nd exit onto MG Road/MDR074/Mahatma Gandhi Road.', aliases)).toBe('Enter the roundabout and take the 2nd exit onto MG Road.');
    expect(tidyInstruction('Enter the roundabout and take the दूसरा exit onto Siddartha College Road.', [])).toBe('सर्कल में प्रवेश करें और Siddartha College Road के लिए दूसरा निकास लें.');
  });
});

describe('Google', () => {
  // Shapes follow the Routes API and Places API references. No live key was used.
  const gRoute = {
    distanceMeters: 1200, duration: '240s', staticDuration: '180s', description: 'NH 16',
    polyline: { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
    legs: [{ steps: [
      { distanceMeters: 700, staticDuration: '100s', startLocation: { latLng: { latitude: 38.5, longitude: -120.2 } }, navigationInstruction: { maneuver: 'DEPART', instructions: 'Head north' } },
      { distanceMeters: 500, staticDuration: '80s', startLocation: { latLng: { latitude: 40.7, longitude: -120.95 } }, navigationInstruction: { maneuver: 'TURN_LEFT', instructions: 'Turn left\nToll road' } },
    ] }],
    travelAdvisory: { speedReadingIntervals: [{ endPolylinePointIndex: 1, speed: 'NORMAL' }, { startPolylinePointIndex: 1, endPolylinePointIndex: 2, speed: 'TRAFFIC_JAM' }] },
  };
  it('converts routes, and never marks an instruction as speakable', async () => {
    const calls = network(() => ({ routes: [gRoute] }));
    const [route] = await createGoogleRouting('k').computeRoutes({ ...request, trafficDetail: true });
    expect(route).toMatchObject({ durationS: 240, freeFlowS: 180, provenance: { source: 'google', freshness: 'live' } });
    expect(route!.maneuvers.map((m) => [m.kind, m.pathIndex, m.instruction, m.spoken])).toEqual([
      ['depart', 0, 'Head north', null], ['left', 1, 'Turn left', null], ['arrive', 2, 'You have arrived at your destination.', null]]);
    expect(route!.maneuvers.reduce((s, m) => s + m.durationS, 0)).toBeCloseTo(240);
    expect(route!.congestion).toEqual([{ fromIndex: 0, toIndex: 1, level: 'normal' }, { fromIndex: 1, toIndex: 2, level: 'jam' }]);
    expect(calls[0]!.headers['x-goog-fieldmask']).toContain('speedReadingIntervals');
  });
  it('asks for two-wheeler routes on a bike', async () => {
    const calls = network(() => ({ routes: [gRoute] }));
    await createGoogleRouting('k').computeRoutes({ ...request, vehicle: 'bike' });
    await createGoogleRouting('k').computeRoutes({ ...request, vehicle: 'fire_truck' });
    expect(calls.map((c) => c.body.travelMode)).toEqual(['TWO_WHEELER', 'DRIVE']);
  });
  it('asks for the dearer traffic detail only when told to', async () => {
    const calls = network(() => ({ routes: [gRoute] }));
    await createGoogleRouting('k').computeRoutes(request);
    expect(calls[0]!.body).not.toHaveProperty('extraComputations');
    expect(calls[0]!.headers['x-goog-fieldmask']).not.toContain('speedReading');
  });
  it('recognises a mistyped key', async () => {
    // Google's real answer to an invalid key.
    network(() => Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 }));
    await expect(createGoogleRouting('k').computeRoutes(request)).rejects.toMatchObject({ code: 'key_rejected' });
  });
  it('says so when Google rejects the key', async () => {
    network(() => Response.json({ error: { code: 403, message: 'x', status: 'PERMISSION_DENIED' } }, { status: 403 }));
    await expect(createGoogleRouting('bad').computeRoutes(request)).rejects.toThrow(/rejected the server key/);
    await expect(createGooglePlaces('bad').search('abc', null, 'en-IN', null)).rejects.toThrow(/rejected the server key/);
  });
});

describe('search', () => {
  const feature = (name: string, lat: number, lng: number, extra = {}) =>
    ({ properties: { osm_type: 'N', osm_id: Math.round(lat * 1e6), osm_key: 'amenity', osm_value: 'hospital', name, city: 'Vijayawada', countrycode: 'IN', ...extra }, geometry: { coordinates: [lng, lat] } });
  it('lists labs and shops after hospitals, but not medical colleges', () => {
    expect(['Tenet Diagnostics', 'Sai Scans', 'Apollo Pharmacy', 'Ravi Medicals', 'Maxivision', 'Vennela Mother and Child Hospital', 'Siddhardha Multi Speciality Dental Hospital'].every(looksSpecialist)).toBe(true);
    expect(['Siddhartha Medical College Hospital', 'City Medical Centre', 'Labbipet Hospital', 'Ashraf Maternity ENT & Multi Speciality Hospital'].some(looksSpecialist)).toBe(false);
  });

  it('merges duplicate hospitals and flags specialists', async () => {
    network(() => ({ features: [feature('City Hospital', 16.5, 80.6), feature('City Hospital', 16.5001, 80.6), feature('Sri Eye Hospital', 16.51, 80.6), feature('GGH', 16.52, 80.6), feature('Care', 16.53, 80.6)] }));
    const found = await createPhoton('http://photon.test').nearby('hospital', { lat: 16.5, lng: 80.6 }, 'en-IN', 'ambulance');
    expect(found.map((h) => [h.name, h.specialist])).toEqual([['City Hospital', false], ['Sri Eye Hospital', true], ['GGH', false], ['Care', false]]);
  });
  it('keeps a petrol pump without a name, and asks for bike workshops on a bike', async () => {
    const calls = network(() => ({ features: [feature('', 16.5, 80.6, { name: undefined, street: 'Eluru Road' }), feature('Indian Oil', 16.52, 80.6), feature('Indian Oil', 16.53, 80.6), feature('HP', 16.54, 80.6)] }));
    const photon = createPhoton('http://photon.test');
    const found = await photon.nearby('fuel', { lat: 16.5, lng: 80.6 }, 'en-IN', 'car');
    expect(found.map((p) => [p.name, p.specialist])).toEqual([['Petrol pump', false], ['Indian Oil', false], ['Indian Oil', false], ['HP', false]]);
    expect(found[0]!.detail).toContain('Eluru Road');
    await photon.nearby('mechanic', { lat: 16.5, lng: 80.6 }, 'en-IN', 'bike');
    await photon.nearby('mechanic', { lat: 16.5, lng: 80.6 }, 'en-IN', 'car');
    expect(calls.map((c) => new URL(c.url).searchParams.get('osm_tag'))).toEqual(['amenity:fuel', 'shop:motorcycle_repair', 'shop:car_repair']);
  });
  it('finds places with Google by type, or by words where Google has no type', async () => {
    const calls = network(() => ({ places: [{ id: 'x', displayName: { text: 'Gajuwaka Police Station' }, location: { latitude: 16.51, longitude: 80.6 } }] }));
    const google = createGooglePlaces('k');
    expect((await google.nearby('police', A, 'en-IN', 'car'))[0]).toMatchObject({ name: 'Gajuwaka Police Station', googlePlaceId: 'x', specialist: false });
    await google.nearby('blood_bank', A, 'en-IN', 'car');
    expect(calls[0]).toMatchObject({ url: expect.stringContaining('searchNearby'), body: { includedTypes: ['police'] } });
    expect(calls[1]).toMatchObject({ url: expect.stringContaining('searchText'), body: { textQuery: 'Blood bank' } });
  });
  it.each([['Chaitanya Eye Hospital', true], ['kishore dental care', true], ['Pattana Vaidyasala', true], ['Government General Hospital', false], ['NRI Hospital', false], ['Petlaburj Hospital', false]])(
    '%s specialist: %s', (name, expected) => expect(looksSpecialist(name)).toBe(expected));
});

describe('assistant service', () => {
  it('offers the app commands as tools and reads tool calls', async () => {
    const calls = network(() => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'selectRoute', arguments: '{"option":2}' } }] } }] }));
    const llm = createLlm({ baseUrl: 'http://llm.test/v1', model: 'm', apiKey: 'k' });
    const reply = await llm.complete({ system: 's', messages: [{ role: 'user', content: 'second one' }] });
    expect(reply).toEqual({ text: '', toolCalls: [{ id: 'c1', name: 'selectRoute', input: { option: 2 } }] });
    const tools = calls[0]!.body.tools as { function: { name: string } }[];
    expect(tools.map((t) => t.function.name)).toContain('reportIncident');
  });
});

describe('saved data', () => {
  it('starts again from the last copy when a forced stop has damaged the folder', async () => {
    const dir = resolve(mkdtempSync(resolve(tmpdir(), 'evro-')), 'db');
    const first = await openDb(dir);
    await first.asServer((q) => q.query(`update public.emergency_vehicles set call_sign = 'Kept'`));
    await first.backUp();
    await first.close();
    writeFileSync(resolve(dir, 'global/pg_control'), Buffer.alloc(8192));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const again = await openDb(dir);
    const { rows } = await again.asServer((q) => q.query<{ call_sign: string }>('select call_sign from public.emergency_vehicles'));
    await again.close();
    expect(rows).toEqual([{ call_sign: 'Kept' }]);
    expect(warn.mock.calls[0]![0]).toMatch(/Using the last copy/);
    // The damaged files are still there, and the next start goes straight to the new ones.
    expect(readdirSync(resolve(dir, '..')).filter((f) => /^db(-\d+)?$/.test(f))).toHaveLength(2);
    await (await openDb(dir)).close();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  }, 60_000);
});

describe('speech recognition', () => {
  it('sends the recording with a short list of names, and returns only the words', async () => {
    const calls = network(() => ({ choices: [{ message: { content: 'language English<asr_text>Go to Scindia.' } }] }));
    const names = Array.from({ length: 200 }, (_, i) => `Place ${i}`);
    expect(await createSpeech({ url: 'http://127.0.0.1:1', key: 'secret', pid: 0 }).transcribe(silentWav(1), names)).toBe('Go to Scindia.');
    const [system, user] = calls[0]!.body.messages as { content: unknown }[];
    expect(String(system!.content).split(', ')).toHaveLength(12);
    expect(user!.content).toMatchObject([{ type: 'input_audio', input_audio: { format: 'wav' } }]);
    expect(calls[0]!.headers.authorization).toBe('Bearer secret');
  });
});

describe('roadblocks sent to the routing service', () => {
  it('stays within its limit of 100 points, keeping the nearest ones', () => {
    const circle = (p: LatLng) => Array.from({ length: 33 }, (_, i) => offsetPoint(p, i * 11.25, 10));
    const areas = areasToAvoid(Array.from({ length: 30 }, (_, i) => circle(offsetPoint(A, 90, (30 - i) * 100))), A);
    expect(areas.flat()).toHaveLength(100);
    expect(distanceM({ lng: areas[0]![0]![0], lat: areas[0]![0]![1] }, A)).toBeLessThan(120);
  });
});

describe('speed limits', () => {
  const orderFile = resolve(import.meta.dirname, '../data/limits-visakhapatnam.json');
  const order = readOrder(JSON.parse(readFileSync(orderFile, 'utf8')));
  // The roads around Anandapuram, where the old and the new NH 16 meet.
  const tile = readFileSync(resolve(import.meta.dirname, 'valhalla-tile.mvt'));
  const [X, Y] = [11986, 7363];
  /** A short piece of a stretch, moved to its left. */
  const piece = (name: RegExp, aside = 0) => {
    const file = JSON.parse(readFileSync(orderFile, 'utf8')) as { stretches: { name: string; lines: string[] }[] };
    const line = decodePolyline(file.stretches.find((s) => name.test(s.name))!.lines[0]!, 5);
    const i = Math.floor(line.length / 2);
    const left = bearingDeg(line[i]!, line[i + 1]!) + 270;
    return line.slice(i, i + 2).map((p) => offsetPoint(p, left, aside));
  };

  it('applies the order of the Visakhapatnam police', () => {
    expect(policeLimit(order, piece(/Kurmannapalem/), 2)).toBe(50);
    expect(policeLimit(order, piece(/bypass/), 1)).toBe(80);
    expect(policeLimit(order, piece(/Hanumanthawaka/), 2)).toBe(60);
    // Any other street of the city, but not a road elsewhere and not a national highway.
    const street = (p: LatLng) => [p, offsetPoint(p, 20, 80)];
    expect(policeLimit(order, street({ lat: 17.7231, lng: 83.3013 }), 6)).toBe(40);
    expect(policeLimit(order, street({ lat: 17.448, lng: 78.38 }), 6)).toBeNull();
    expect(policeLimit(order, street({ lat: 17.689, lng: 83.003 }), 6)).toBeNull();
    expect(policeLimit(order, street({ lat: 17.79, lng: 83.17 }), 1)).toBeNull();
  });
  it('gives the service road beside a stretch the limit of the city', () => {
    // Traffic keeps left, so the service road lies to the left of its side.
    expect(policeLimit(order, piece(/Kurmannapalem/, 14), 5)).toBe(40);
  });
  it('reads a real tile, says where each limit is from, and invents none', () => {
    const roads = readTile(tile, X, Y, [order]);
    expect(roads.some((r) => r.kmh === 80 && r.source === 'police' && r.type === 'divided')).toBe(true);
    expect(roads.some((r) => r.kmh === 60 && r.source === 'police')).toBe(true);
    expect(roads.some((r) => r.kmh === null)).toBe(true);
    expect(roads.every((r) => (r.kmh === null) === (r.source === null) && r.path.length > 1)).toBe(true);
    // Without the order, only what the map itself says is left.
    expect(readTile(tile, X, Y, []).every((r) => r.source !== 'police')).toBe(true);
  });
  it('asks the public server once per tile, and explains a failure', async () => {
    const calls = network(() => new Response(new Uint8Array(tile)));
    const folder = mkdtempSync(resolve(tmpdir(), 'evro-limits-'));
    const first = await createLimits('http://localhost:8002', [orderFile], folder).tile(X, Y);
    expect(first.length).toBeGreaterThan(20);
    expect(calls).toHaveLength(1);
    // After a restart they come from the disk.
    network(() => { throw new Error('offline'); });
    expect(await createLimits('http://localhost:8002', [orderFile], folder).tile(X, Y)).toEqual(first);
    await expect(createLimits('http://localhost:8002', [orderFile], folder).tile(X, Y + 1)).rejects.toThrow(/could not be loaded/);
  });
  it('lets routes pass before anything that can wait', async () => {
    const turn = spacer(20);
    const order: string[] = [];
    await Promise.all([turn(true).then(() => order.push('limits 1')), turn(true).then(() => order.push('limits 2')), turn().then(() => order.push('route'))]);
    expect(order[0]).toBe('route');
  });
});

describe('on a web host', () => {
  const asked: RouteRequest[] = [];
  const routing: RoutingProvider = {
    id: 'valhalla', capabilities: { liveTraffic: false, excludeAreas: true, speakableInstructions: true, speedLimits: true, storableRoutes: true },
    computeRoutes: async (r) => { asked.push(r); return []; }, nearestRoad: async (p) => p, drivingTimes: async (_from, to) => to.map(() => null),
  };
  const places: PlacesProvider = { search: async () => [], locate: async () => A, describe: async () => null, namesLike: () => [], nearby: async () => [] };
  const app = buildApp({ config: loadConfig({}), routing, places, ai: noAi(), store: null, limits: { tile: async () => [] } });
  const call = async (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = { 'x-evro-client': 'web' }) =>
    app.inject({ method, url, payload, headers: { host: 'evro.example', ...headers } });
  afterAll(() => app.close());

  it('answers the app at any address, and nothing else', async () => {
    expect((await call('GET', '/api/config')).json()).toMatchObject({ hosted: true, ai: { assistant: 'off', speech: 'off' } });
    expect((await call('GET', '/api/config', undefined, {})).statusCode).toBe(401);
  });
  it('has no way to store or read trips, positions and reports', async () => {
    for (const url of ['/api/events', '/api/incidents']) expect((await call('GET', url)).statusCode, url).toBe(404);
    for (const url of ['/api/incidents', '/api/sessions', '/api/vehicle/position', '/api/open-in-browser']) expect((await call('POST', url, {})).statusCode, url).toBe(404);
  });
  it('leads around the roadblocks that the browser sends, if they are near the trip', async () => {
    const near = offsetPoint(A, 45, 2000);
    const res = await call('POST', '/api/routes', { origin: A, destination: B, blocked: [{ ...near, onRoad: true }, { lat: 28.6, lng: 77.2, onRoad: true }] });
    expect(res.json()).toMatchObject({ closuresAvoided: 1 });
    expect(asked.at(-1)!.avoid).toHaveLength(1);
    expect(distanceM(asked.at(-1)!.avoid[0]![0]!, near)).toBeCloseTo(10, 0);
    expect((await call('POST', '/api/road', { location: near })).json()).toEqual({ road: near });
  });
  it('lets the host keep speed limits', async () => {
    expect((await call('GET', '/api/limits/1/2')).headers['cache-control']).toContain('s-maxage');
  });
});

describe('server', () => {
  let db: Db;
  let app: FastifyInstance;
  const seen: RouteRequest[] = [];
  let failNextWithClosure = false;
  let roadIs: (p: LatLng) => LatLng | null = (p) => p;
  const route = { id: 'r', path: [A, B] } as unknown as Route;
  const routing: RoutingProvider = {
    id: 'valhalla', capabilities: { liveTraffic: false, excludeAreas: true, speakableInstructions: true, speedLimits: true, storableRoutes: true },
    async computeRoutes(r) {
      seen.push(r);
      if (failNextWithClosure && r.avoid.length > 0) throw new UserError(422, 'no_route', 'No driving route connects these places.');
      return [route];
    },
    nearestRoad: async (p) => roadIs(p),
    async drivingTimes(_from, to) { return to.map((p) => ({ seconds: p.lat === 1 ? 900 : 300, meters: 1000 })); },
  };
  const h = (name: string, lat: number, specialist: boolean, distanceM: number) => ({ id: name, name, detail: '', location: { lat, lng: 1 }, distanceM, specialist });
  const places: PlacesProvider = {
    search: async () => [], locate: async () => A, describe: async () => null, namesLike: () => ['Gajuwaka'],
    nearby: async () => [h('Eye', 3, true, 100), h('Near but slow', 1, false, 200), h('Far but fast', 2, false, 900)],
  };
  const heard: { bytes: number; names: string[] }[] = [];
  const ai = { ...noAi(), speech: { transcribe: async (wav: Buffer, names: string[]) => { heard.push({ bytes: wav.length, names }); return 'take me to Gajuwaka'; } } };
  const opened: string[] = [];
  beforeAll(async () => {
    db = await openDb(null);
    app = buildApp({ config: loadConfig({}), routing, places, ai, store: createStore(db), openBrowser: async (url) => { opened.push(url); } });
  }, 90_000);
  afterAll(async () => { await app.close(); await db.close(); });

  const call = async (from: 'web' | null, method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { host: 'localhost:5173', ...(from && { 'x-evro-client': from }) } });
    return { status: res.statusCode, body: res.json() };
  };
  const newReport = (over = {}) => ({ id: randomUUID(), category: 'road_closure', severity: 'high', location: { lat: 16.512, lng: 80.633 }, observedAt: new Date().toISOString(), ...over });
  const plan = { origin: A, destination: B };

  it('answers only requests for this computer, from the app itself', async () => {
    expect((await app.inject({ url: '/api/config', headers: { host: 'evil.example' } })).statusCode).toBe(403);
    expect((await call(null, 'GET', '/api/incidents')).status).toBe(401);
    // Another website must not be able to open windows, and nobody can choose the address.
    expect((await call(null, 'POST', '/api/open-in-browser')).status).toBe(401);
    expect(opened).toEqual([]);
    expect((await app.inject({ method: 'POST', url: '/api/open-in-browser', headers: { 'x-evro-client': 'web' } })).statusCode).toBe(200);
    expect(opened).toEqual(['http://localhost:5173']);
    expect((await call('web', 'GET', '/api/limits/1/2')).status).toBe(404);
    expect((await call('web', 'GET', '/api/limits/1/99999')).status).toBe(400);
    expect((await call(null, 'GET', '/api/config')).body).toMatchObject({ profile: 'open', ai: { assistant: 'off', speech: 'off' } });
  });
  it('saves a report once, however often it is sent', async () => {
    const report = newReport();
    const first = await call('web', 'POST', '/api/incidents', report);
    expect(first).toMatchObject({ status: 201, body: { verification: 'unverified', source: 'manual', isSimulated: false, blocksRoad: false, location: report.location } });
    expect((await call('web', 'POST', '/api/incidents', report)).status).toBe(201);
    const all = (await call('web', 'GET', '/api/incidents')).body as Incident[];
    expect(all.filter((i) => i.id === report.id)).toHaveLength(1);
  });
  it('never stores a claim that a report was checked, and refuses a bad or future one', async () => {
    expect((await call('web', 'POST', '/api/incidents', newReport({ verification: 'verified' }))).body.verification).toBe('unverified');
    expect((await call('web', 'POST', '/api/incidents', newReport({ category: 'x' }))).status).toBe(400);
    expect((await call('web', 'POST', '/api/incidents', newReport({ observedAt: '2099-01-01T00:00:00Z' }))).status).toBe(400);
  });
  it('avoids a reported roadblock at once, until the road is open again', async () => {
    const report = newReport({ blocksRoad: true });
    expect((await call('web', 'POST', '/api/incidents', report)).body).toMatchObject({ verification: 'unverified', blocksRoad: true });
    expect((await call('web', 'POST', '/api/routes', plan)).body).toMatchObject({ closuresAvoided: 1, closuresUnavoidable: false });
    expect(seen.at(-1)!.avoid[0]!.length).toBeGreaterThan(8);

    failNextWithClosure = true;
    expect((await call('web', 'POST', '/api/routes', plan)).body).toMatchObject({ closuresAvoided: 0, closuresUnavoidable: true });
    failNextWithClosure = false;

    const change = (to: string) => call('web', 'POST', `/api/incidents/${report.id}/change`, { to });
    const avoided = async () => (await call('web', 'POST', '/api/routes', plan)).body.closuresAvoided as number;
    expect((await change('open')).body).toMatchObject({ blocksRoad: false, resolution: 'active' });
    expect(await avoided()).toBe(0);
    expect((await change('blocked')).body.blocksRoad).toBe(true);
    expect(await avoided()).toBe(1);
    expect((await change('cleared')).body.resolution).toBe('resolved');
    expect(await avoided()).toBe(0);
    expect((await change('deleted')).status).toBe(400);
  });
  it('moves a roadblock onto its road, and never far away', async () => {
    const block = async (over: Record<string, unknown>) => {
      const report = newReport({ blocksRoad: true, ...over });
      const { location } = (await call('web', 'POST', '/api/incidents', report)).body as Incident;
      await call('web', 'POST', `/api/incidents/${report.id}/change`, { to: 'cleared' });
      return Math.round(distanceM(location, report.location as LatLng));
    };
    roadIs = (p) => offsetPoint(p, 0, 25);
    expect(await block({})).toBe(25);
    expect(await block({ onRoad: true })).toBe(0);
    roadIs = (p) => offsetPoint(p, 0, 400);
    expect(await block({})).toBe(0);
    roadIs = () => null;
    expect(await block({})).toBe(0);
  });
  it('keeps practice roadblocks out of real routes', async () => {
    const report = newReport({ simulated: true, blocksRoad: true });
    expect((await call('web', 'POST', '/api/incidents', report)).body).toMatchObject({ isSimulated: true, source: 'simulation' });
    expect((await call('web', 'POST', '/api/routes', plan)).body.closuresAvoided).toBe(0);
    expect((await call('web', 'POST', '/api/routes', { ...plan, simulated: true })).body.closuresAvoided).toBe(1);
  });
  it('passes the stops on in order, and turns "away from here" into an area to avoid', async () => {
    const via = [{ id: 'x', name: 'Gajuwaka', location: A, area: true }, { id: 'y', name: 'Petrol', location: B, area: false }];
    await call('web', 'POST', '/api/routes', { ...plan, via, quick: true, awayFrom: [A] });
    expect(seen.at(-1)).toMatchObject({ via, quick: true });
    expect(seen.at(-1)!.avoid).toHaveLength(1);
    expect((await call('web', 'POST', '/api/routes', { ...plan, via: Array(9).fill(via[0]) })).status).toBe(400);
  });
  it('recognises speech with the names around the person', async () => {
    const wav = silentWav(1).toString('base64');
    expect((await call('web', 'POST', '/api/speech', { wav, near: A, names: ['Yarada Beach'] })).body).toEqual({ text: 'take me to Gajuwaka' });
    expect(heard.map((x) => x.names)).toEqual([[], ['Gajuwaka']]);
    await call('web', 'POST', '/api/speech', { wav, near: A, quick: true });
    expect(heard).toHaveLength(3);
    expect(heard.at(-1)).toEqual({ bytes: 32_044, names: [] });
    expect((await call(null, 'POST', '/api/speech', { wav })).status).toBe(401);
    expect((await call('web', 'POST', '/api/speech', { wav: 'not base64!' })).status).toBe(400);
  });
  it('lists general hospitals by driving time, specialists last', async () => {
    const { body } = await call('web', 'GET', '/api/places/nearby?kind=hospital&lat=16.5&lng=80.6');
    expect((body as { name: string }[]).map((x) => x.name)).toEqual(['Far but fast', 'Near but slow', 'Eye']);
    expect((await call('web', 'GET', '/api/places/nearby?kind=casino&lat=16.5&lng=80.6')).status).toBe(400);
  });
  it('remembers which vehicle made a trip, and shows it to others', async () => {
    const id = randomUUID();
    const trip = { id, preference: 'fastest', simulated: true, ...plan, destinationPlaceId: null, destinationLabel: null, options: [] };
    expect((await call('web', 'POST', '/api/sessions', { ...trip, vehicle: 'bike' })).status).toBe(201);
    expect((await call('web', 'POST', '/api/sessions', { ...trip, id: randomUUID(), vehicle: 'tank' })).status).toBe(400);
    expect((await db.asServer((q) => q.query('select vehicle_type from public.route_sessions where id = $1', [id]))).rows).toEqual([{ vehicle_type: 'motorcycle' }]);
    await call('web', 'POST', '/api/routes', { ...plan, vehicle: 'fire_truck' });
    expect(seen.at(-1)!.vehicle).toBe('fire_truck');
  });
  it('records a trip, and stores real positions but not practice ones', async () => {
    const id = randomUUID();
    const started = await call('web', 'POST', '/api/sessions', { id, preference: 'fastest', simulated: false, ...plan, destinationPlaceId: null, destinationLabel: 'GGH', options: [{ rank: 0, path: [A, B], distanceM: 10, durationS: 5, score: {} }] });
    expect(started.status).toBe(201);
    const position = { sessionId: id, location: A, accuracyM: 5, headingDeg: 10, speedMps: 3, at: new Date().toISOString(), simulated: false };
    expect((await call('web', 'POST', '/api/vehicle/position', position)).status).toBe(200);
    expect((await call('web', 'POST', '/api/vehicle/position', { ...position, simulated: true, at: new Date(Date.now() + 1).toISOString() })).status).toBe(200);
    expect((await call('web', 'POST', `/api/sessions/${id}/events`, { kind: 'deviated', location: A })).status).toBe(200);
    expect((await call('web', 'POST', `/api/sessions/${id}/end`, { status: 'arrived', distanceM: 10, durationS: 6 })).status).toBe(200);
    const stored = await db.asServer(async (q) => ({
      positions: (await q.query('select 1 from public.vehicle_locations')).rows.length,
      trip: (await q.query('select status, actual_duration_s from public.route_sessions where id = $1', [id])).rows[0],
    }));
    expect(stored).toEqual({ positions: 1, trip: { status: 'arrived', actual_duration_s: 6 } });
  });
  it('says clearly when no language model is connected', async () => {
    expect(await call('web', 'POST', '/api/assistant', { situation: '', messages: [{ role: 'user', content: 'hi' }] })).toMatchObject({ status: 503, body: { error: 'no_llm' } });
  });
});
