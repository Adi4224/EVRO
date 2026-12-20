import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { offsetPoint, packTrace, type PackedTrace, type RidePoint } from '@evro/core';
import { noAi } from '../src/ai/index.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb, type Db } from '../src/db.ts';
import { createMatcher, readMatch } from '../src/matching.ts';
import { LOCAL } from '../src/people.ts';
import type { PlacesProvider, RoutingProvider } from '../src/providers/types.ts';

afterEach(() => vi.unstubAllGlobals());

describe('settings for accounts', () => {
  const url = 'https://abc.supabase.co';
  const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.y`;
  it('takes a publishable key, new or old', () => {
    expect(loadConfig({}).account).toBeNull();
    expect(loadConfig({ SUPABASE_URL: `${url}/`, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_1' }).account).toEqual({ url, key: 'sb_publishable_1' });
    expect(loadConfig({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: jwt('anon') }).account?.url).toBe(url);
  });
  it('refuses to start with a secret key, which the app would hand to everyone', () => {
    for (const key of ['sb_secret_1', jwt('service_role'), 'something']) {
      expect(() => loadConfig({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key })).toThrow(/publishable key/);
    }
    expect(() => loadConfig({ SUPABASE_URL: url })).toThrow(/both/);
  });
});

describe('the roads under a ride', () => {
  const edge = (over: object) => ({ way_id: 1, names: ['Beach Road'], road_class: 'primary', length: 0.1, speed: 22, begin_shape_index: 0, end_shape_index: 1, end_heading: 0, ...over });
  const crossing = (heading: number, road_class: string, driveability = 'both') => ({ intersecting_edges: [{ begin_heading: heading, road_class, driveability }] });
  const read = (...edges: object[]) => readMatch({ shape: '', edges: edges as never, matched_points: [] });

  it('puts each position at its distance along the ride', () => {
    const { pieces, along } = readMatch({
      shape: '', edges: [edge({ length: 0.05, source_percent_along: 0.5 }), edge({ length: 0.2, speed_limit: 50 })] as never,
      matched_points: [
        { type: 'matched', edge_index: 0, distance_along_edge: 0.5 }, { type: 'matched', edge_index: 0, distance_along_edge: 0.75 },
        { type: 'unmatched' }, { type: 'interpolated', edge_index: 1, distance_along_edge: 0.5 },
      ],
    });
    expect(along).toEqual([0, 25, null, 150]);
    expect(pieces.map((p) => p.whole)).toEqual([false, true]);
    expect(pieces.map((p) => p.limitKmh)).toEqual([null, 50]);
  });
  it('does not count a stretch at a break in the trace as driven', () => {
    const { pieces } = readMatch({ shape: '', edges: [edge({}), edge({}), edge({})] as never, matched_points: [{ type: 'matched', edge_index: 1, distance_along_edge: 1, begin_route_discontinuity: true }] });
    expect(pieces.map((p) => p.whole)).toEqual([true, false, true]);
  });
  it('knows signals and real crossings, but not small lanes, slip roads or what passes under a flyover', () => {
    expect(read(edge({ traffic_signal: true })).pieces[0]!.junction).toBe('signal');
    expect(read(edge({ end_node: { traffic_signal: true } })).pieces[0]!.junction).toBe('signal');
    expect(read(edge({ end_node: crossing(90, 'tertiary') })).pieces[0]!.junction).toBe('crossing');
    expect(read(edge({ end_node: crossing(90, 'residential') })).pieces[0]!.junction).toBeNull();
    expect(read(edge({ end_node: crossing(12, 'secondary') })).pieces[0]!.junction).toBeNull();
    expect(read(edge({ end_node: crossing(90, 'secondary', 'none') })).pieces[0]!.junction).toBeNull();
    expect(read(edge({ bridge: true, end_node: crossing(90, 'primary') })).pieces[0]!.junction).toBeNull();
  });
  it('treats a place without roads as an answer, and a broken service as a reason to try again', async () => {
    const part = [{ lat: 17.7, lng: 83.2 }, { lat: 17.71, lng: 83.2 }];
    const answer = (status: number, body: object) => vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status })));
    answer(400, { error_code: 444 });
    expect(await createMatcher('http://localhost:8002')(part, 'bike')).toEqual({ pieces: [], along: [null, null] });
    answer(400, { error_code: 153 });
    await expect(createMatcher('http://localhost:8002')(part, 'bike')).rejects.toThrow(/tried again/);
  });
  it('is open to the app only, and accepts nothing but positions', async () => {
    const matcher = vi.fn(async () => ({ pieces: [], along: [] }));
    const app = buildApp({ config: loadConfig({}), routing: {} as RoutingProvider, places: {} as PlacesProvider, ai: noAi(), store: null, matcher });
    const send = (payload: object, headers = {}) => app.inject({ method: 'POST', url: '/api/rides/match', payload, headers });
    const part = [{ lat: 17.7, lng: 83.2 }, { lat: 17.71, lng: 83.2 }];
    expect((await send({ part, vehicle: 'car' })).statusCode).toBe(401);
    expect((await send({ part, vehicle: 'car' }, { 'x-evro-client': 'web' })).statusCode).toBe(200);
    expect((await send({ part: [part[0]], vehicle: 'car' }, { 'x-evro-client': 'web' })).statusCode).toBe(400);
    expect(matcher).toHaveBeenCalledTimes(1);
    await app.close();
  });
});

describe('the phone app', () => {
  const origin = 'https://localhost';
  it('may use the web host, and other websites may not', async () => {
    const app = buildApp({ config: loadConfig({}), routing: {} as RoutingProvider, places: {} as PlacesProvider, ai: noAi(), store: null });
    const asked = await app.inject({ method: 'OPTIONS', url: '/api/rides/match', headers: { origin, 'access-control-request-method': 'POST' } });
    expect(asked.statusCode).toBe(204);
    expect(asked.headers['access-control-allow-headers']).toContain('x-evro-client');
    const answer = await app.inject({ method: 'GET', url: '/api/config', headers: { origin, 'x-evro-client': 'web' } });
    expect(answer.headers['access-control-allow-origin']).toBe(origin);
    const other = await app.inject({ method: 'OPTIONS', url: '/api/rides/match', headers: { origin: 'https://example.com' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    expect(other.statusCode).toBe(401);
    await app.close();
  });
});

describe('rides in the database', () => {
  let db: Db;
  // The dispatcher sees everyone's trips and positions, but not their rides.
  const [ann, ben] = [LOCAL.driver, LOCAL.dispatcher];
  beforeAll(async () => { db = await openDb(null); }, 90_000);
  afterAll(() => db.close());

  const start = Date.UTC(2026, 11, 20, 12);
  const points: RidePoint[] = Array.from({ length: 200 }, (_, i) => ({ at: start + i * 1000, location: offsetPoint({ lat: 17.74, lng: 83.23 }, 0, i * 9), accuracyM: 5, speedMps: 9, headingDeg: 0 }));
  const stretch = { wayId: 548321323, name: 'Beach Road', roadClass: 'primary', typicalKmh: 22, limitKmh: null, raised: true, lanes: 2, density: 9, junction: 'signal', lengthM: 120.5, enteredAt: start + 5000, seconds: 42.5, trafficS: 0, signalS: 31, stopS: 0 };
  const add = (who: string, id = randomUUID(), over: { trace?: PackedTrace | object; ended?: number } = {}) => db.asUser(who, async (q) => {
    await q.query(`insert into public.rides (id, vehicle, started_at, ended_at, distance_m, trace, offers, events, rules, stretches, slow) values ($1, 'car', $2, $3, 1791, $4, '[]', '[]', null, null, null) on conflict (id) do nothing`,
      [id, new Date(start).toISOString(), new Date(over.ended ?? start + 199_000).toISOString(), JSON.stringify(over.trace ?? packTrace(points))]);
    return id;
  });
  const count = (who: string, what = 'rides') => db.asUser(who, async (q) => (await q.query(`select 1 from public.${what}`)).rows.length);

  it('keeps every account apart, also from a dispatcher', async () => {
    const id = await add(ann);
    expect([await count(ann), await count(ben)]).toEqual([1, 0]);
    await db.asUser(ben, (q) => q.query(`delete from public.rides where id = $1`, [id]));
    await db.asUser(ben, (q) => q.query(`update public.rides set vehicle = 'bike' where id = $1`, [id]));
    expect(await db.asUser(ann, async (q) => (await q.query('select vehicle, owner from public.rides')).rows)).toEqual([{ vehicle: 'car', owner: ann }]);
  });
  it('stores a ride once, however often it is sent', async () => {
    const id = await add(ben);
    await add(ben, id);
    expect(await count(ben)).toBe(1);
  });
  it('does not let anyone choose the owner or change what was measured', async () => {
    const refused = (sql: string) => expect(db.asUser(ben, (q) => q.query(sql))).rejects.toThrow(/permission denied/);
    await refused(`insert into public.rides (id, owner, vehicle, started_at, ended_at, distance_m, trace) values ('${randomUUID()}', '${ann}', 'car', now(), now(), 1, '{}')`);
    await refused(`update public.rides set trace = '{}'`);
    await refused(`update public.rides set owner = '${ann}'`);
  });
  it('refuses what cannot be a ride', async () => {
    await expect(add(ben, randomUUID(), { ended: start })).rejects.toThrow(/check/);
    await expect(add(ben, randomUUID(), { trace: { t: [1] } })).rejects.toThrow(/check/);
  });
  it('shows the driven stretches as rows, to their owner only', async () => {
    await db.asUser(ann, (q) => q.query(`update public.rides set rules = 1, stretches = $1, slow = '[]'`, [JSON.stringify([stretch, { ...stretch, limitKmh: 50 }])]));
    const rows = await db.asUser(ann, async (q) => (await q.query('select way_id, road, seconds, limit_kmh, raised, junction, entered_at from public.ride_stretches order by position')).rows);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ road: 'Beach Road', seconds: 42.5, limit_kmh: null, raised: true, junction: 'signal', entered_at: new Date(start + 5000) });
    expect(await count(ben, 'ride_stretches')).toBe(0);
  });
  it('takes corrections from the owner only, next to what the rule said', async () => {
    const correct = (who: string, answers: unknown) => db.asUser(who, (q) => q.query('update public.rides set answers = $1', [JSON.stringify(answers)]));
    await correct(ann, [{ from: start, to: start + 60_000, cause: 'signal', answeredAt: start }]);
    await correct(ben, []);
    const [row] = await db.asUser(ann, async (q) => (await q.query<{ answers: object[]; slow: object[] }>('select answers, slow from public.rides')).rows);
    expect(row).toMatchObject({ answers: [{ cause: 'signal' }], slow: [] });
    await expect(correct(ann, { cause: 'signal' })).rejects.toThrow(/check/);
  });
  it('keeps rides through the clean-up of old positions', async () => {
    await db.asServer((q) => q.query('select public.run_retention()'));
    expect(await count(ann)).toBe(1);
  });
  it('lets the owner delete a ride', async () => {
    await db.asUser(ben, (q) => q.query('delete from public.rides'));
    expect(await count(ben)).toBe(0);
  });
});
