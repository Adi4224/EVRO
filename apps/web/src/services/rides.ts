import {
  encodePolyline, explainRide, mergeAnswers, packTrace, RIDE_OVER_MS, RideDetector, rideDistanceM, rideParts, sameAnswers, SLOW_RULES, speedOf, unpackTrace, withAnswer,
  type AnsweredCause, type ExplainedRide, type GpsFix, type MatchedPart, type RiderAnswer, type RidePoint, type Route, type SlowSpot, type VehicleKind,
} from '@evro/core';
import { get, notify, set, useApp, type RideSummary } from '../state.ts';
import { database } from './account.ts';
import { api, ApiError } from './api.ts';
import { onFix } from './location.ts';
import { native, phonePoints, recorder } from './native.ts';
import * as store from './rideStore.ts';
import type { KeptRide, RouteOffer } from './rideStore.ts';

/**
 * Records every ride by itself, keeps it on this device, and sends it to the
 * team's database once someone is signed in and there is a connection.
 * Nothing here may ever disturb navigation.
 */

const SAVE_MS = 10_000;
/** A trip may be planned this long before the vehicle sets off. */
const PLANNED_MS = 20 * 60_000;

const detector = new RideDetector();
/** How many positions of the ride under way are saved already. */
let savedPoints = 0;
let earlier: GpsFix[] = [];
/** Saving happens strictly one after the other. */
let queue: Promise<unknown> = Promise.resolve();
const inTurn = (work: () => Promise<unknown>) => { queue = queue.then(work).catch((e: unknown) => console.warn('Rides:', e)); return queue; };

/** Once there are accounts, only rides of someone who is signed in are recorded. Others just look at the map. */
const mayRecord = () => get().recordRides && (!get().config?.account || get().person !== null);

// ---------------------------------------------------------------- Recording

/** Takes positions in order of time. They may be older than now. */
export function takePoints(points: RidePoint[]): void {
  for (const p of points) {
    const { started, ended, over } = detector.add(p);
    if (started) { savedPoints = 0; void navigator.storage?.persist?.(); }
    if (over) close(ended);
  }
  showRecording();
}

function showRecording(): void {
  const since = detector.current?.[0]?.at ?? null;
  if (get().rides.recordingSince !== since) set((s) => ({ rides: { ...s.rides, recordingSince: since } }));
}

function save(): void {
  const points = detector.current?.slice(savedPoints);
  if (!points?.length) return;
  savedPoints += points.length;
  void inTurn(() => store.addLive({ points }));
}

function close(points: RidePoint[] | null, owner = get().person?.id ?? null): void {
  savedPoints = 0;
  const { vehicle } = get();
  void inTurn(async () => {
    const live = await store.readLive();
    // The next trip is often planned before this ride counts as over.
    const after = (time: number) => live.filter((l) => ('offer' in l && l.offer.at > time) || ('event' in l && l.event.at > time));
    if (!points) return store.closeLive(null, after(Date.now() - PLANNED_MS));
    const [startedAt, endedAt] = [points[0]!.at, points.at(-1)!.at];
    const during = (x: { at: number }) => x.at > startedAt - PLANNED_MS && x.at <= endedAt;
    await store.closeLive({
      id: crypto.randomUUID(), owner, vehicle, startedAt, endedAt, distanceM: Math.round(rideDistanceM(points)), trace: packTrace(points),
      offers: live.flatMap((l) => ('offer' in l && during(l.offer) ? [l.offer] : [])), events: live.flatMap((l) => ('event' in l && during(l.event) ? [l.event] : [])),
      explained: null, sent: null,
    }, after(endedAt));
    await refresh();
  }).then(() => { if (points) void catchUp(); });
}

/** Ends a ride whose positions stopped coming, for example because location was turned off. */
function closeIfOver(): void {
  const last = detector.current?.at(-1);
  if (last && Date.now() - last.at > RIDE_OVER_MS) { close(detector.finish()); showRecording(); }
}

/** Remembers the routes there were to choose from. Only routes whose terms allow it are kept. */
export function noteOffer(why: RouteOffer['why'], routes: { route: Route; following: boolean }[]): void {
  const own = routes.filter(({ route }) => route.provenance.source === 'openstreetmap');
  if (!own.length || !mayRecord()) return;
  const offer = { at: Date.now(), why, routes: own.map(({ route: r, following }) => ({ id: r.id, line: encodePolyline(r.path, 5), distanceM: Math.round(r.distanceM), durationS: Math.round(r.durationS), following })) };
  void inTurn(() => store.addLive({ offer }));
}

export function noteEvent(kind: string, details: Record<string, unknown>): void {
  if (mayRecord()) void inTurn(() => store.addLive({ event: { at: Date.now(), kind, details } }));
}

/** Positions up to this time were taken over from the phone already. */
const TAKEN = 'evro.takenUntil';

/** Takes what the phone app recorded by itself. True once it is saved here, false if it has to wait for someone to sign in. */
async function takeFromPhone(points: RidePoint[]): Promise<boolean> {
  if (!mayRecord()) return false;
  // A wrong clock must not make the app skip everything that follows.
  const until = Math.min(Date.now(), Number(localStorage.getItem(TAKEN) ?? 0));
  const fresh = points.filter((p) => p.at > until);
  takePoints(fresh);
  save();
  await queue;
  if (fresh.length) localStorage.setItem(TAKEN, String(fresh.at(-1)!.at));
  return true;
}

/** The phone only measures while rides may be recorded at all. */
function tellPhone(): void {
  if (native) void recorder.set({ on: mayRecord() }).catch((e: unknown) => console.warn('Rides:', e));
}

/** Starts recording. */
export function recordRides(): void {
  void refresh();
  tellPhone();
  // With two tabs open, only one records.
  void navigator.locks.request('evro.rides', async () => {
    const live = await store.readLive().catch(() => []);
    const points = live.flatMap((l) => ('points' in l ? l.points : []));
    detector.resume(points);
    savedPoints = points.length;
    showRecording();
    // In the phone app, more of the ride may be waiting, so only an empty list there shows that it is over.
    if (native) phonePoints(takeFromPhone, closeIfOver);
    else {
      closeIfOver();
      onFix((fix) => {
        if (!mayRecord()) return;
        // Some devices do not measure speed. It then follows from the positions.
        const { simulated: _, ...point } = { ...fix, speedMps: speedOf(fix, earlier) };
        earlier = [...earlier.filter((f) => fix.at - f.at < 6000), fix];
        takePoints([point]);
      });
    }
    setInterval(() => { if (!native) closeIfOver(); save(); }, SAVE_MS);
    addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
    await new Promise(() => undefined);
  });
  addEventListener('online', () => void catchUp());
  useApp.subscribe((s, before) => {
    if (s.person?.id !== before.person?.id || s.recordRides !== before.recordRides) tellPhone();
    // A ride belongs to whoever was signed in while driving, not to the next person.
    if (before.person && s.person?.id !== before.person.id) { close(detector.finish(), before.person.id); showRecording(); }
    if (s.person?.id !== before.person?.id) void refresh().then(catchUp);
    if (s.recordRides !== before.recordRides && !s.recordRides) { close(detector.finish()); showRecording(); }
  });
  void catchUp();
}

// ---------------------------------------------------------------- Working out and sending

const rowOf = (r: KeptRide) => ({
  id: r.id, vehicle: r.vehicle, started_at: new Date(r.startedAt).toISOString(), ended_at: new Date(r.endedAt).toISOString(), distance_m: r.distanceM,
  trace: r.trace, offers: r.offers, events: r.events, ...explanationOf(r),
});
const explanationOf = (r: KeptRide) => ({ rules: r.explained?.rules ?? null, stretches: r.explained?.pieces ?? null, slow: r.explained?.slow ?? null });

async function explain(ride: KeptRide): Promise<ExplainedRide> {
  const points = unpackTrace(ride.trace);
  const matched: MatchedPart[] = [];
  for (const part of rideParts(points)) matched.push(await api.matchRide(part.map((p) => p.location), ride.vehicle));
  return explainRide(points, matched);
}

const mine = (r: KeptRide) => r.owner === null || r.owner === get().person?.id;

let busy = false;
let again = false;

/** Does whatever is left to do for the rides on this device. Anything that fails is tried again next time. */
export async function catchUp(): Promise<void> {
  if (busy) { again = true; return; }
  busy = true;
  try {
    for (const { id } of await store.allRides()) {
      let ride = await store.getRide(id);
      if (!ride || !mine(ride)) continue;
      if (ride.explained?.rules !== SLOW_RULES) {
        try {
          const explained = await explain(ride);
          await store.changeRide(id, (r) => ({ ...r, explained }));
        } catch (e) { if (e instanceof ApiError && e.code === 'offline') return; }
        ride = await store.getRide(id);
        if (!ride) continue;
      }
      await send(ride);
    }
    set((s) => ({ rides: { ...s.rides, problem: null } }));
  } catch (error) {
    set((s) => ({ rides: { ...s.rides, problem: error instanceof Error ? error.message : 'Rides could not be sent.' } }));
  } finally {
    busy = false;
    await refresh();
    if (again) { again = false; void catchUp(); }
  }
}

async function send(ride: KeptRide): Promise<void> {
  const { person } = get();
  const db = person && await database();
  if (!db) return;
  const rules = ride.explained?.rules ?? null;
  const answers = ride.answers ?? [];
  const done = async ({ error }: { error: { message: string } | null }, sent: KeptRide['sent']) => {
    if (error) throw new Error(navigator.onLine ? `Rides could not be sent. ${error.message}` : 'Rides are sent when the connection returns.');
    await store.changeRide(ride.id, (r) => ({ ...r, owner: person.id, sent }));
  };
  let { sent } = ride;
  if (!sent) await done(await db.from('rides').upsert(rowOf(ride), { onConflict: 'id', ignoreDuplicates: true }), sent = { rules });
  if (sent.rules !== rules) await done(await db.from('rides').update(explanationOf(ride)).eq('id', ride.id), sent = { ...sent, rules });
  const before = sent.answers ?? [];
  if (sameAnswers(before, answers)) return;
  // Others may have been given on another device since.
  const there = await db.from('rides').select('answers').eq('id', ride.id).maybeSingle();
  await done(there, sent);
  const all = mergeAnswers(before, answers, (there.data as Pick<Row, 'answers'> | null)?.answers ?? []);
  await done(await db.from('rides').update({ answers: all }).eq('id', ride.id), sent);
  // An answer given while this was on its way stays, and is sent next.
  await store.changeRide(ride.id, (r) => ({ ...r, answers: mergeAnswers(answers, r.answers ?? [], all), sent: { rules, answers: all } }));
}

// ---------------------------------------------------------------- The list

/** The rides on this device, and those this account recorded on other devices. */
export async function refresh(): Promise<void> {
  const here = (await store.allRides().catch(() => [] as KeptRide[])).filter(mine).map((r): RideSummary => ({
    id: r.id, vehicle: r.vehicle, startedAt: r.startedAt, endedAt: r.endedAt, distanceM: r.distanceM, slow: r.explained?.slow ?? null, answers: r.answers ?? [], sent: r.sent !== null,
  }));
  const known = new Set(here.map((r) => r.id));
  // Without a person there are no other devices to know about.
  const elsewhere = get().person ? get().rides.list.filter((r) => r.elsewhere && !known.has(r.id)) : [];
  set((s) => ({ rides: { ...s.rides, list: [...here, ...elsewhere].sort((a, b) => b.startedAt - a.startedAt) } }));
}

interface Row { id: string; vehicle: VehicleKind; started_at: string; ended_at: string; distance_m: number; slow: RideSummary['slow']; answers: RiderAnswer[] }

export async function loadOtherRides(): Promise<void> {
  const db = get().person && await database();
  if (!db) return;
  const before = await store.allRides().catch(() => [] as KeptRide[]);
  const { data } = await db.from('rides').select('id, vehicle, started_at, ended_at, distance_m, slow, answers').order('started_at', { ascending: false }).limit(500);
  if (!data) return;
  // A ride with the phone may have been corrected on a computer. Answers that were given here in the meantime are newer and stay.
  for (const old of before) {
    const row = (data as Row[]).find((r) => r.id === old.id);
    if (!row || !old.sent || (sameAnswers(old.answers ?? [], row.answers) && old.vehicle === row.vehicle)) continue;
    await store.changeRide(old.id, (r) => (r.sent && sameAnswers(r.answers ?? [], r.sent.answers ?? []) && sameAnswers(r.answers ?? [], old.answers ?? []) && r.vehicle === old.vehicle
      ? { ...r, vehicle: row.vehicle, answers: row.answers, sent: { ...r.sent, answers: row.answers } } : r));
  }
  set((s) => ({ rides: { ...s.rides, list: (data as Row[]).map((r) => ({ id: r.id, vehicle: r.vehicle, startedAt: Date.parse(r.started_at), endedAt: Date.parse(r.ended_at), distanceM: r.distance_m, slow: r.slow, answers: r.answers, sent: true, elsewhere: true })) } }));
  await refresh();
}

const needsDatabase = async () => {
  const db = get().person && await database();
  if (!db) throw new Error('Sign in first, because this ride is in the team database.');
  return db;
};

export async function deleteRide(ride: RideSummary): Promise<void> {
  if (ride.sent) {
    const { error } = await (await needsDatabase()).from('rides').delete().eq('id', ride.id);
    if (error) throw new Error('The ride could not be deleted. Check your connection, then try again.');
  }
  await store.removeRide(ride.id);
  set((s) => ({ rides: { ...s.rides, list: s.rides.list.filter((r) => r.id !== ride.id) } }));
  notify('The ride is deleted.');
}

export async function setRideVehicle(ride: RideSummary, vehicle: VehicleKind): Promise<void> {
  if (ride.sent) {
    const { error } = await (await needsDatabase()).from('rides').update({ vehicle }).eq('id', ride.id);
    if (error) throw new Error('The vehicle could not be changed. Check your connection, then try again.');
  }
  await store.changeRide(ride.id, (r) => ({ ...r, vehicle }));
  set((s) => ({ rides: { ...s.rides, list: s.rides.list.map((r) => (r.id === ride.id ? { ...r, vehicle } : r)) } }));
}

/** Keeps what the rider says held them up here. Null takes it back. Without a connection it is sent later. */
export async function answerSlowSpot(ride: RideSummary, spot: SlowSpot, cause: AnsweredCause | null): Promise<void> {
  const change = (answers: RiderAnswer[]) => withAnswer(answers, spot, cause, Date.now());
  if (!ride.elsewhere) {
    await store.changeRide(ride.id, (r) => ({ ...r, answers: change(r.answers ?? []) }));
    await refresh();
    void catchUp();
    return;
  }
  const rides = (await needsDatabase()).from('rides');
  const { data } = await rides.select('answers').eq('id', ride.id).single();
  const answers = data && change((data as Row).answers);
  if (!answers || (await rides.update({ answers }).eq('id', ride.id)).error) throw new Error('Your answer could not be saved. Check your connection, then try again.');
  set((s) => ({ rides: { ...s.rides, list: s.rides.list.map((r) => (r.id === ride.id ? { ...r, answers } : r)) } }));
}
