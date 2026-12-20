import { distanceM } from './geo.ts';
import type { GpsFix, LatLng } from './types.ts';

/**
 * Recorded rides: where one begins and ends, and why it was slow in places.
 * The positions themselves are always kept, so these rules can change later and
 * be applied to every ride again.
 */

export type RidePoint = Omit<GpsFix, 'simulated'>;

// ---------------------------------------------------------------- Where a ride begins and ends

/** Faster than anyone walks. In a jam a vehicle still gets there now and then. */
const DRIVING_MPS = 2.5;
const START_MPS = 3.5;
const START_WITHIN_MS = 30_000;
const START_MOVED_M = 60;
/** Longer than any signal or railway gate should take. */
export const RIDE_OVER_MS = 8 * 60_000;
/** Worse than this, a position says nothing. */
const USELESS_M = 100;
const SHORTEST_M = 500;
const SHORTEST_MS = 120_000;

/** Finds rides in a stream of positions. Give it every position, and it says when a ride has begun or ended. */
export class RideDetector {
  /** The last half minute before a ride, so that its beginning is not lost. */
  private before: RidePoint[] = [];
  private ride: RidePoint[] | null = null;
  /** The last point at which the vehicle was clearly driving. */
  private lastDriven = 0;

  /** Goes on with a ride that was cut off, for example by a reload. */
  resume(points: RidePoint[]): void {
    if (points.length < 2) return;
    this.ride = [...points];
    this.lastDriven = Math.max(0, points.findLastIndex((p) => (p.speedMps ?? 0) >= DRIVING_MPS));
  }

  get current(): readonly RidePoint[] | null { return this.ride; }

  /** `ended` is a ride that is over. Too short ones are dropped, so `ended` is then null as well. */
  add(p: RidePoint): { started: boolean; ended: RidePoint[] | null; over: boolean } {
    const nothing = { started: false, ended: null, over: false };
    if (p.accuracyM > USELESS_M) return nothing;
    if (this.ride) {
      const last = this.ride.at(-1)!;
      if (p.at <= last.at) return nothing;
      if (p.at - this.ride[this.lastDriven]!.at < RIDE_OVER_MS) {
        this.ride.push(p);
        if ((p.speedMps ?? 0) >= DRIVING_MPS && (last.speedMps ?? 0) >= DRIVING_MPS) this.lastDriven = this.ride.length - 1;
        return nothing;
      }
      const ended = this.finish();
      this.before = [p];
      return { started: false, ended, over: true };
    }
    this.before = [...this.before.filter((b) => p.at - b.at < START_WITHIN_MS && b.at < p.at), p];
    const fast = this.before.filter((b) => (b.speedMps ?? 0) >= START_MPS);
    if (fast.length < 3 || distanceM(fast[0]!.location, p.location) < START_MOVED_M) return nothing;
    this.ride = this.before;
    this.lastDriven = this.ride.length - 1;
    this.before = [];
    return { started: true, ended: null, over: false };
  }

  /** Ends the ride now. What came after the last driving, such as walking away, is not part of it. */
  finish(): RidePoint[] | null {
    const ride = this.ride?.slice(0, this.lastDriven + 1) ?? null;
    this.ride = null;
    this.before = [];
    return ride && isWorthKeeping(ride) ? ride : null;
  }
}

const isWorthKeeping = (points: RidePoint[]) => points.length > 10 && points.at(-1)!.at - points[0]!.at >= SHORTEST_MS && rideDistanceM(points) >= SHORTEST_M;

/** Positions far enough apart to tell movement from the trembling of a vehicle at rest. */
export function spacedOut(points: readonly RidePoint[], apartM = 10, accurateToM = 40): RidePoint[] {
  const kept: RidePoint[] = [];
  for (const p of points) {
    if (p.accuracyM <= accurateToM && (!kept.length || distanceM(kept.at(-1)!.location, p.location) >= Math.max(apartM, p.accuracyM / 2))) kept.push(p);
  }
  return kept;
}

export function rideDistanceM(points: readonly RidePoint[]): number {
  // Every small sideways step would make the way longer, so this looks at wider ones.
  const kept = spacedOut(points, 30);
  return kept.reduce((sum, p, i) => (i ? sum + distanceM(kept[i - 1]!.location, p.location) : 0), 0);
}

// ---------------------------------------------------------------- A compact form for storing

/** Every list has one entry for each position. Whole numbers of small steps, so an hour takes about 80 KB. */
export interface PackedTrace {
  v: 1;
  /** Time of the first position, in ms since 1970. */
  start: number;
  /** Tenths of a second since the position before. */
  t: number[];
  /** Millionths of a degree since the position before. The first is counted from zero. */
  lat: number[];
  lng: number[];
  /** Tenths of a metre per second. */
  speed: (number | null)[];
  /** Metres. */
  acc: number[];
  /** Whole degrees. */
  head: (number | null)[];
}

const orNull = (v: number | null, by: number) => (v === null || !Number.isFinite(v) ? null : Math.round(v * by));

export function packTrace(points: readonly RidePoint[]): PackedTrace {
  const start = points[0]?.at ?? 0;
  const steps = (of: (p: RidePoint) => number) => points.map(of).map((v, i, all) => v - (i ? all[i - 1]! : 0));
  return {
    v: 1, start,
    // Differences of rounded values, so that rounding never adds up.
    t: steps((p) => Math.round((p.at - start) / 100)),
    lat: steps((p) => Math.round(p.location.lat * 1e6)),
    lng: steps((p) => Math.round(p.location.lng * 1e6)),
    speed: points.map((p) => orNull(p.speedMps, 10)),
    acc: points.map((p) => Math.round(p.accuracyM)),
    head: points.map((p) => orNull(p.headingDeg, 1)),
  };
}

export function unpackTrace(trace: PackedTrace): RidePoint[] {
  let [t, lat, lng] = [0, 0, 0];
  return trace.t.map((step, i) => {
    t += step;
    lat += trace.lat[i]!;
    lng += trace.lng[i]!;
    const speed = trace.speed[i] ?? null;
    return {
      at: trace.start + t * 100, location: { lat: lat / 1e6, lng: lng / 1e6 }, accuracyM: trace.acc[i]!,
      speedMps: speed === null ? null : speed / 10, headingDeg: trace.head[i] ?? null,
    };
  });
}

const orMissing = (text: string | undefined) => (text ? Number(text) : null);

/** A line of PointLog.java. Strict, because a line that was cut off by an empty battery runs into the next one. */
const LOGGED = /^(\d{13}),(-?\d+\.\d{6}),(-?\d+\.\d{6}),(\d+\.\d),(\d+\.\d\d)?,(\d{1,3})?$/;

/** Reads what the phone app wrote down while it was closed, one position per line. */
export function readPointLog(text: string): RidePoint[] {
  return text.split('\n').flatMap((line): RidePoint[] => {
    const found = LOGGED.exec(line);
    if (!found) return [];
    const [, at, lat, lng, accuracyM, speed, heading] = found;
    return [{ at: Number(at), location: { lat: Number(lat), lng: Number(lng) }, accuracyM: Number(accuracyM), speedMps: orMissing(speed), headingDeg: orMissing(heading) }];
  });
}

// ---------------------------------------------------------------- The roads under a ride

export const ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'service_other'] as const;
export type RoadClass = (typeof ROAD_CLASSES)[number];

/** A stretch of road between two junctions, in the direction it was driven. */
export interface RoadStretch {
  /** The way in OpenStreetMap. */
  wayId: number;
  name: string | null;
  roadClass: RoadClass;
  from: LatLng;
  to: LatLng;
  /** Distances along the driven way. */
  fromM: number;
  toM: number;
  /** What the routing service expects here without knowing the traffic. */
  typicalKmh: number;
  /** A speed limit entered in OpenStreetMap. */
  limitKmh: number | null;
  raised: boolean;
  lanes: number;
  /** How densely built the area is, from 0 to 15. */
  density: number;
  /** What can hold up a vehicle at the end: a mapped signal, or a crossing with a proper road. */
  junction: 'signal' | 'crossing' | null;
  /** Driven from one end to the other. A stretch that was not would give a wrong time. */
  whole: boolean;
}

/** A part of a ride without gaps, on its roads. `along` has the distance of each position that was sent, or null where it fits no road. */
export interface MatchedPart { pieces: RoadStretch[]; along: (number | null)[] }

const GAP_MS = 60_000;
/** The road service takes this many positions at once. */
const MOST_AT_ONCE = 3000;

/** What to ask the road service: positions without gaps between them. */
export function rideParts(points: readonly RidePoint[]): RidePoint[][] {
  const parts: RidePoint[][] = [];
  let last: RidePoint | null = null;
  const spaced = new Set(spacedOut(points));
  for (const p of points) {
    // Standing still is not a gap, so this looks at every position.
    if (!last || p.at - last.at > GAP_MS || parts.at(-1)!.length >= MOST_AT_ONCE) parts.push([]);
    last = p;
    if (spaced.has(p)) parts.at(-1)!.push(p);
  }
  return parts.filter((part) => part.length >= 2);
}

// ---------------------------------------------------------------- Why it was slow

/** Change this with the rules below, so that older rides are worked out again. */
export const SLOW_RULES = 1;

/** What a driver could do on an empty road of this kind in a town, where no limit is known. */
const FREE_KMH: Record<RoadClass, number> = {
  motorway: 80, trunk: 60, primary: 50, secondary: 45, tertiary: 35, unclassified: 25, residential: 25, service_other: 15,
};
/** Below this share of the free speed, something holds the vehicle up. */
const SLOW_SHARE = 0.35;
/** Slowing down for a bend or a bump is over sooner. */
const SLOW_FOR_MS = 15_000;
/** A short spurt does not end a jam. */
const SPURT_MS = 6000;
/** A vehicle that waits at a junction stands this close to it, or has just crossed it. */
const JUNCTION_AHEAD_M = 45;
const JUNCTION_BEHIND_M = 15;
/** A longer wait or a longer queue than one change of a signal explains is traffic, also at a junction. */
const SIGNAL_MS = 180_000;
const SIGNAL_QUEUE_M = 200;
/** Standing this long in one place away from a junction is a stop for fuel or a tea, not a jam. */
const STOP_MS = 240_000;
const STOP_WITHIN_M = 20;
/** Setting off and parking are slow for their own reasons. */
const ENDS_M = 100;

export type SlowCause = 'traffic' | 'signal' | 'stop';

export interface SlowSpot {
  cause: SlowCause;
  from: number;
  seconds: number;
  /** How far the vehicle crept in that time. */
  lengthM: number;
  /** Where it was slowest to begin with. */
  at: LatLng;
  road: string | null;
}

/** One stretch of road as it was driven. This is what a model learns from. */
export interface DrivenPiece extends Omit<RoadStretch, 'fromM' | 'toM' | 'whole'> {
  lengthM: number;
  enteredAt: number;
  seconds: number;
  trafficS: number;
  signalS: number;
  stopS: number;
}

export interface ExplainedRide { rules: number; pieces: DrivenPiece[]; slow: SlowSpot[] }

export const freeKmh = (piece: Pick<RoadStretch, 'limitKmh' | 'roadClass'>) => piece.limitKmh ?? FREE_KMH[piece.roadClass];
const slowBelowMps = (piece: RoadStretch) => Math.min(20, Math.max(7, freeKmh(piece) * SLOW_SHARE)) / 3.6;

interface Moment { at: number; alongM: number; mps: number; location: LatLng }

/** Puts every position of a part at its distance along the roads, also those that were not sent. */
function moments(points: readonly RidePoint[], sent: readonly RidePoint[], along: MatchedPart['along']): Moment[] {
  const known: { at: number; m: number }[] = [];
  for (const [i, p] of sent.entries()) {
    const m = along[i];
    // Positions tremble, vehicles do not drive backwards.
    if (m != null) known.push({ at: p.at, m: Math.max(m, known.at(-1)?.m ?? 0) });
  }
  if (known.length < 2) return [];
  const list: Moment[] = [];
  let k = 0;
  for (const p of points) {
    if (p.at < known[0]!.at || p.at > known.at(-1)!.at) continue;
    while (k < known.length - 2 && known[k + 1]!.at <= p.at) k++;
    const [a, b] = [known[k]!, known[k + 1]!];
    const alongM = a.m + (b.m - a.m) * ((p.at - a.at) / Math.max(1, b.at - a.at));
    list.push({ at: p.at, alongM, mps: p.speedMps ?? (b.m - a.m) / Math.max(1, (b.at - a.at) / 1000), location: p.location });
  }
  return list;
}

const timeAt = (list: Moment[], m: number): number | null => {
  const i = list.findIndex((x) => x.alongM >= m);
  if (i < 0) return null;
  if (i === 0) return list[0]!.alongM - m < 15 ? list[0]!.at : null;
  const [a, b] = [list[i - 1]!, list[i]!];
  return b.alongM === a.alongM ? b.at : a.at + (b.at - a.at) * ((m - a.alongM) / (b.alongM - a.alongM));
};

interface SlowRun { from: Moment; to: Moment; cause: SlowCause; road: string | null }

/** Times at which the vehicle was much slower than the road allows, with the reason. */
function slowRuns(list: Moment[], pieces: RoadStretch[], rideM: { from: number; to: number }): SlowRun[] {
  const pieceAt = (m: number) => pieces.find((p) => m < p.toM) ?? pieces.at(-1)!;
  const runs: { from: Moment; to: Moment }[] = [];
  let run: { from: Moment; to: Moment } | null = null;
  for (const now of list) {
    if (now.mps < slowBelowMps(pieceAt(now.alongM))) {
      if (run) run.to = now;
      else { run = { from: now, to: now }; runs.push(run); }
    } else if (run && now.at - run.to.at > SPURT_MS) run = null;
  }
  return runs.flatMap(({ from, to }): SlowRun[] => {
    const ms = to.at - from.at;
    if (ms < SLOW_FOR_MS || to.alongM < rideM.from + ENDS_M || from.alongM > rideM.to - ENDS_M) return [];
    const held = pieces.findLast((p) => p.junction && p.toM >= from.alongM - JUNCTION_BEHIND_M && p.toM <= to.alongM + JUNCTION_AHEAD_M);
    const creptM = to.alongM - from.alongM;
    const cause: SlowCause = held && ms <= SIGNAL_MS && held.toM - from.alongM <= SIGNAL_QUEUE_M ? 'signal'
      : !held && ms >= STOP_MS && creptM < STOP_WITHIN_M ? 'stop' : 'traffic';
    return [{ from, to, cause, road: pieceAt(from.alongM).name }];
  });
}

/** Works out the time on every stretch of road, and what the slow parts were. `matched` belongs to `rideParts(points)`. */
export function explainRide(points: readonly RidePoint[], matched: readonly MatchedPart[]): ExplainedRide {
  const result: ExplainedRide = { rules: SLOW_RULES, pieces: [], slow: [] };
  const parts = rideParts(points);
  parts.forEach((sent, index) => {
    const part = matched[index];
    if (!part?.pieces.length) return;
    const inside = points.filter((p) => p.at >= sent[0]!.at && p.at <= sent.at(-1)!.at);
    const list = moments(inside, sent, part.along);
    if (list.length < 2) return;
    // Only the first and last part of a ride touch its ends.
    const runs = slowRuns(list, part.pieces, {
      from: index === 0 ? list[0]!.alongM : -Infinity, to: index === parts.length - 1 ? list.at(-1)!.alongM : Infinity,
    });
    for (const r of runs) {
      result.slow.push({ cause: r.cause, from: r.from.at, seconds: Math.round((r.to.at - r.from.at) / 1000), lengthM: Math.round(r.to.alongM - r.from.alongM), at: r.from.location, road: r.road });
    }
    for (const { fromM, toM, whole, ...piece } of part.pieces) {
      if (!whole || fromM < list[0]!.alongM - 15 || toM > list.at(-1)!.alongM + 15) continue;
      const entered = timeAt(list, fromM);
      const left = timeAt(list, Math.min(toM, list.at(-1)!.alongM));
      if (entered === null || left === null || left <= entered) continue;
      const within = (cause: SlowCause) => round1(runs.filter((r) => r.cause === cause)
        .reduce((sum, r) => sum + Math.max(0, Math.min(left, r.to.at) - Math.max(entered, r.from.at)), 0) / 1000);
      result.pieces.push({ ...piece, lengthM: round1(toM - fromM), enteredAt: Math.round(entered), seconds: round1((left - entered) / 1000), trafficS: within('traffic'), signalS: within('signal'), stopS: within('stop') });
    }
  });
  return result;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------- What the rider says

/** What held a ride up, according to someone who was there. "other" is for example a speed breaker or a broken road. */
export type AnsweredCause = SlowCause | 'other';

/** It names a time instead of a slow spot, because other rules may draw the spots a little differently. */
export interface RiderAnswer { from: number; to: number; cause: AnsweredCause; answeredAt: number }

/** An answer belongs to a spot if they share at least half of the longer one. An answer about a short wait says nothing about a long jam around it. */
export function answerFor(spot: Pick<SlowSpot, 'from' | 'seconds'>, answers: readonly RiderAnswer[]): RiderAnswer | null {
  const ms = spot.seconds * 1000;
  const sharedMs = (a: RiderAnswer) => Math.min(spot.from + ms, a.to) - Math.max(spot.from, a.from);
  return answers.filter((a) => sharedMs(a) * 2 >= Math.max(ms, a.to - a.from)).sort((a, b) => sharedMs(b) - sharedMs(a))[0] ?? null;
}

/** Gives a spot this answer in place of an earlier one. Null takes the answer back. */
export function withAnswer(answers: readonly RiderAnswer[], spot: Pick<SlowSpot, 'from' | 'seconds'>, cause: AnsweredCause | null, answeredAt: number): RiderAnswer[] {
  const others = answers.filter((a) => !answerFor(spot, [a]));
  return cause ? [...others, { from: spot.from, to: spot.from + spot.seconds * 1000, cause, answeredAt }].sort((a, b) => a.from - b.from) : others;
}

/** Puts the answers given on this device since `before` on top of those given elsewhere. */
export function mergeAnswers(before: readonly RiderAnswer[], here: readonly RiderAnswer[], elsewhere: readonly RiderAnswer[]): RiderAnswer[] {
  const without = (list: readonly RiderAnswer[], other: readonly RiderAnswer[]) => list.filter((a) => !other.some((b) => sameAnswers([a], [b])));
  return without(here, before).reduce<RiderAnswer[]>(
    (all, a) => withAnswer(all, { from: a.from, seconds: (a.to - a.from) / 1000 }, a.cause, a.answeredAt),
    without(elsewhere, without(before, here)),
  );
}

export const sameAnswers = (a: readonly RiderAnswer[], b: readonly RiderAnswer[]) =>
  a.length === b.length && a.every((x, i) => x.from === b[i]!.from && x.to === b[i]!.to && x.cause === b[i]!.cause);

/** How many slow spots were answered, and for how many of those the rule had said the same. */
export function judgeRules(slow: readonly SlowSpot[], answers: readonly RiderAnswer[]): { answered: number; right: number } {
  const pairs = slow.flatMap((s) => { const a = answerFor(s, answers); return a ? [a.cause === s.cause] : []; });
  return { answered: pairs.length, right: pairs.filter(Boolean).length };
}

/** Seconds a ride lost to one cause. The rider's answer counts before the rule's. */
export const lostTo = (slow: readonly SlowSpot[], cause: SlowCause, answers: readonly RiderAnswer[] = []) =>
  slow.reduce((sum, s) => ((answerFor(s, answers)?.cause ?? s.cause) === cause ? sum + s.seconds : sum), 0);
