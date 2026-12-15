import { bearingDeg, cumulativeDistances, distanceM, interpolate, offsetPoint } from './geo.ts';
import type { LatLng } from './types.ts';

/**
 * Heights of flyovers, bridges and their ramps. The map only says that a road
 * is a bridge and on which level, so the heights are worked out: a deck has to
 * clear what it crosses, and roads climb at a normal slope. They show which
 * road is above which. They are not survey data.
 */

export type RoadKind = 'highway' | 'main' | 'street' | 'lane' | 'rail';

/** A stretch of road or railway from the map. */
export interface RoadPiece {
  path: LatLng[];
  kind: RoadKind;
  where: 'ground' | 'bridge' | 'tunnel';
  /** 1 for the first level above the ground, 2 above that. */
  level: number;
  oneway: boolean;
  /** Only wanted as surroundings. Its heights are worked out but not returned. */
  outside?: boolean;
}

/** A raised stretch of road, with a height above the ground for every point. */
export interface Deck {
  path: LatLng[];
  heights: number[];
  kind: RoadKind;
  /** A flyover passes over other roads or railways, a bridge only over water or low ground. A ramp is the slope up to either. */
  type: 'flyover' | 'bridge' | 'ramp';
  oneway: boolean;
}

/** Where a driver can go up a flyover. */
export interface FlyoverEntry { at: LatLng; bearing: number }

export interface Levels { decks: Deck[]; entries: FlyoverEntry[] }

/** Height of the road surface above what passes below. Railways with overhead lines need more. */
const CLEAR_ROAD_M = 6.5;
const CLEAR_RAIL_M = 7.5;
/** How far a road climbs per metre. */
const SLOPE = 0.055;
const STEP_M = 8;
/** A road end this close to another one is the same junction. Tiles round positions to about half a metre. */
const SAME_M = 1.6;
/** Where a higher deck crosses near the end of a lower one, the road has to climb faster. */
const STEEP = 0.07;
const STRAIGHT_ON_DEG = 55;
/** How far after a deck the next one may begin for the road to stay up. */
const LINK_M = 220;
/** Too low to be worth a ramp. */
const LOW_M = 0.4;
/** Flyovers lower than this are only humps in the road. */
const FLYOVER_M = 4;

type XY = [x: number, y: number];
interface Sample { at: XY; value: number; height: number; next: { to: number; m: number }[] }
interface Line { piece: RoadPiece; points: XY[]; samples: number[] }
/** A stretch of ordinary road after a deck, with the piece of map that each step of it belongs to. */
interface Way { points: XY[]; pieces: RoadPiece[]; length: number; other: number | undefined }

/** Local metres around one point, which is exact enough for a few kilometres. */
function plane(origin: LatLng) {
  const ky = 111_320;
  const kx = ky * Math.cos((origin.lat * Math.PI) / 180);
  return {
    to: (p: LatLng): XY => [(p.lng - origin.lng) * kx, (p.lat - origin.lat) * ky],
    from: ([x, y]: XY): LatLng => ({ lat: origin.lat + y / ky, lng: origin.lng + x / kx }),
  };
}

const gap = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const along = (a: XY, b: XY, t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const direction = (a: XY, b: XY) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
export const turnBetween = (a: number, b: number) => Math.abs(((a - b + 540) % 360 + 360) % 360 - 180);

function resample(points: XY[]): XY[] {
  const out: XY[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const n = Math.max(1, Math.ceil(gap(a, b) / STEP_M));
    for (let k = 1; k <= n; k++) out.push(along(a, b, k / n));
  }
  return out;
}

/** Finds things near a place without looking at everything. */
class Grid<T> {
  private readonly cells = new Map<string, T[]>();
  private readonly size: number;
  constructor(size: number) { this.size = size; }
  private cell(v: number) { return Math.floor(v / this.size); }
  add(a: XY, b: XY, item: T): void {
    for (let x = this.cell(Math.min(a[0], b[0])); x <= this.cell(Math.max(a[0], b[0])); x++) {
      for (let y = this.cell(Math.min(a[1], b[1])); y <= this.cell(Math.max(a[1], b[1])); y++) {
        const key = `${x},${y}`;
        const list = this.cells.get(key);
        if (list) list.push(item); else this.cells.set(key, [item]);
      }
    }
  }
  near(a: XY, b: XY, margin = 0): Set<T> {
    const found = new Set<T>();
    for (let x = this.cell(Math.min(a[0], b[0]) - margin); x <= this.cell(Math.max(a[0], b[0]) + margin); x++) {
      for (let y = this.cell(Math.min(a[1], b[1]) - margin); y <= this.cell(Math.max(a[1], b[1]) + margin); y++) {
        for (const item of this.cells.get(`${x},${y}`) ?? []) found.add(item);
      }
    }
    return found;
  }
}

/** Where two straight pieces cross, as a share of the first, or null. */
function crossing(a: XY, b: XY, c: XY, d: XY): { t: number; at: XY } | null {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const det = rx * sy - ry * sx;
  if (Math.abs(det) < 1e-9) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / det;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / det;
  return t < 0 || t > 1 || u < 0 || u > 1 ? null : { t, at: along(a, b, t) };
}

export function raiseRoads(pieces: RoadPiece[]): Levels {
  const start = pieces.find((p) => p.where === 'bridge')?.path[0];
  if (!start) return { decks: [], entries: [] };
  const { to, from } = plane(start);
  const ground: { piece: RoadPiece; points: XY[] }[] = [];
  const bridges: Line[] = [];
  for (const piece of pieces) {
    if (piece.path.length < 2 || piece.where === 'tunnel') continue;
    const points = piece.path.map(to);
    if (piece.where === 'bridge') bridges.push({ piece, points: resample(points), samples: [] });
    else ground.push({ piece, points });
  }

  // ---- One network of points every few metres, joined where bridges meet.
  const samples: Sample[] = [];
  const joints = new Grid<number>(4);
  const jointAt = (p: XY): number | undefined => [...joints.near(p, p, SAME_M)].find((i) => gap(samples[i]!.at, p) <= SAME_M);
  for (const line of bridges) {
    line.points.forEach((p, i) => {
      const isEnd = i === 0 || i === line.points.length - 1;
      const known = isEnd ? jointAt(p) : undefined;
      const id = known ?? samples.push({ at: p, value: 0, height: 0, next: [] }) - 1;
      if (isEnd && known === undefined) joints.add(p, p, id);
      const before = line.samples.at(-1);
      if (before !== undefined && before !== id) {
        const m = gap(samples[before]!.at, p);
        samples[before]!.next.push({ to: id, m });
        samples[id]!.next.push({ to: before, m });
      }
      line.samples.push(id);
    });
  }

  // ---- Parts that belong together, and where they touch the ground.
  const group = new Array<number>(samples.length).fill(-1);
  let groups = 0;
  samples.forEach((_, first) => {
    if (group[first] !== -1) return;
    const todo = [first];
    group[first] = groups;
    while (todo.length) for (const { to: other } of samples[todo.pop()!]!.next) if (group[other] === -1) { group[other] = groups; todo.push(other); }
    groups++;
  });
  const groundEnds = new Grid<{ line: (typeof ground)[number]; atStart: boolean }>(4);
  for (const line of ground) {
    groundEnds.add(line.points[0]!, line.points[0]!, { line, atStart: true });
    groundEnds.add(line.points.at(-1)!, line.points.at(-1)!, { line, atStart: false });
  }
  const groundAt = (p: XY) => [...groundEnds.near(p, p, SAME_M)].filter((e) => gap(p, e.atStart ? e.line.points[0]! : e.line.points.at(-1)!) <= SAME_M);
  // A bridge also ends where the map data does, and on the middle of a road it joins.
  const ends = samples.flatMap((s, i) => (s.next.length <= 1 || groundAt(s.at).some((e) => e.line.piece.kind !== 'rail') ? [i] : []));
  const toEnd = spread(samples, ends.map((i) => [i, 0]), 1);

  // ---- Decks that follow each other closely. The road stays up in between.
  const links: { a: number; b: number; way: Way; line: Line; atStart: boolean }[] = [];
  const linked = new Map<string, number>();
  for (const line of bridges) {
    for (const atStart of [true, false]) {
      const way = walk(line, atStart, LINK_M);
      const a = atStart ? line.samples[0]! : line.samples.at(-1)!;
      if (way?.other === undefined || linked.has(`${way.other}-${a}`) || linked.has(`${a}-${way.other}`)) continue;
      linked.set(`${a}-${way.other}`, links.length);
      links.push({ a, b: way.other, way, line, atStart });
    }
  }

  /** Follows the road on from the end of a deck, straight on at junctions, to the next deck or as far as asked. */
  function walk(line: Line, atStart: boolean, reach: number): Way | null {
    const end = atStart ? line.samples[0]! : line.samples.at(-1)!;
    const points: XY[] = [samples[end]!.at];
    const pieces: RoadPiece[] = [];
    let heading = direction(atStart ? line.points[1]! : line.points.at(-2)!, points[0]!);
    let length = 0;
    let last: (typeof ground)[number] | null = null;
    while (length < reach) {
      const next = groundAt(points.at(-1)!).filter((e) => e.line !== last && (e.line.piece.kind === 'rail') === (line.piece.kind === 'rail'))
        .map((e) => ({ line: e.line, path: e.atStart ? e.line.points : [...e.line.points].reverse() }))
        .map((e) => ({ ...e, turn: turnBetween(direction(e.path[0]!, e.path[1]!), heading) })).sort((x, y) => x.turn - y.turn)[0];
      if (!next || next.turn > STRAIGHT_ON_DEG) break;
      last = next.line;
      for (const p of next.path.slice(1)) {
        const m = gap(points.at(-1)!, p);
        const left = reach - length;
        points.push(m > left ? along(points.at(-1)!, p, left / m) : p);
        pieces.push(last.piece);
        length += Math.min(m, left);
        if (length >= reach) break;
      }
      heading = direction(points.at(-2)!, points.at(-1)!);
      const other = length < reach ? jointAt(points.at(-1)!) : undefined;
      if (other !== undefined && other !== end) return { points, pieces, length, other };
    }
    return last ? { points, pieces, length, other: undefined } : null;
  }

  // ---- What passes below.
  interface Below { sample: number; clear: number; under: [number, number] | null; level: number }
  const crossings: Below[] = [];
  const segments = new Grid<{ a: XY; b: XY; line: Line | (typeof ground)[number]; ids: [number, number] | null }>(40);
  for (const line of ground) for (let i = 1; i < line.points.length; i++) segments.add(line.points[i - 1]!, line.points[i]!, { a: line.points[i - 1]!, b: line.points[i]!, line, ids: null });
  for (const line of bridges) for (let i = 1; i < line.points.length; i++) segments.add(line.points[i - 1]!, line.points[i]!, { a: line.points[i - 1]!, b: line.points[i]!, line, ids: [line.samples[i - 1]!, line.samples[i]!] });
  const flyover = new Array<boolean>(groups).fill(false);
  for (const line of bridges) {
    const own = [line.points[0]!, line.points.at(-1)!];
    for (let i = 1; i < line.points.length; i++) {
      const [a, b] = [line.points[i - 1]!, line.points[i]!];
      for (const other of segments.near(a, b)) {
        if (other.line === line) continue;
        const { piece } = other.line;
        if (piece.where === 'bridge' && piece.level >= line.piece.level) continue;
        const x = crossing(a, b, other.a, other.b);
        // Roads that meet at the end of the bridge do not pass below it.
        if (!x || own.some((e) => gap(e, x.at) < 4)) continue;
        crossings.push({ sample: line.samples[x.t < 0.5 ? i - 1 : i]!, clear: piece.kind === 'rail' ? CLEAR_RAIL_M : CLEAR_ROAD_M, under: other.ids, level: line.piece.level });
        flyover[group[line.samples[0]!]!] = true;
      }
    }
  }

  // ---- Heights: what each level would like to have, then what it must clear.
  const size = new Array<number>(groups).fill(0);
  for (const line of bridges) size[group[line.samples[0]!]!]! += line.points.length * STEP_M;
  for (const line of bridges) {
    const g = group[line.samples[0]!]!;
    // Over water, a deck is a little above its banks.
    const wish = flyover[g] ? CLEAR_ROAD_M * Math.max(1, line.piece.level) : Math.min(5, 0.8 + size[g]! / 100);
    for (const id of line.samples) samples[id]!.value = Math.max(samples[id]!.value, Math.min(wish, (flyover[g] ? 0 : 0.2) + SLOPE * toEnd[id]!));
  }
  for (const { a, b, way } of links) { samples[a]!.next.push({ to: b, m: way.length }); samples[b]!.next.push({ to: a, m: way.length }); }
  const settle = () => { const h = spread(samples, samples.map((s, i) => [i, s.value]), -STEEP); samples.forEach((s, i) => { s.height = Math.max(0, h[i]!); }); };
  settle();
  for (let round = 0; round < 5; round++) {
    let changed = false;
    for (const c of crossings) {
      const need = c.clear + (c.under ? Math.max(samples[c.under[0]]!.height, samples[c.under[1]]!.height) : 0);
      if (samples[c.sample]!.height < need - 0.05) { samples[c.sample]!.value = need; changed = true; }
    }
    if (!changed) break;
    settle();
  }

  const decks: Deck[] = [];
  const tidy = (h: number) => Math.round(Math.max(0, h) * 100) / 100;
  for (const { piece, points, samples: ids } of bridges) {
    if (piece.outside) continue;
    decks.push({ path: points.map(from), heights: ids.map((i) => tidy(samples[i]!.height)), kind: piece.kind, type: flyover[group[ids[0]!]!] ? 'flyover' : 'bridge', oneway: piece.oneway });
  }

  // ---- The road between two close decks, and the ramps down to the ground.
  const joined = new Set<number>();
  const addRamp = (line: Line, way: Way, atStart: boolean, height: (m: number) => number) => {
    const outside = way.pieces.at(-1)!.outside;
    if (outside) return;
    const points = resample(way.points);
    let m = 0;
    const heights = points.map((p, i) => { if (i) m += gap(points[i - 1]!, p); return tidy(height(m)); });
    const path = points.map(from);
    // Kept in the direction of travel.
    decks.push({ ...(atStart ? { path: path.reverse(), heights: heights.reverse() } : { path, heights }), kind: line.piece.kind, type: 'ramp', oneway: line.piece.oneway && way.pieces.every((p) => p.oneway) });
  };
  for (const { a, b, way, line, atStart } of links) {
    const [ha, hb] = [samples[a]!.height, samples[b]!.height];
    // Both slopes reach the ground before they meet: two ordinary ramps.
    if (ha + hb <= STEEP * way.length || Math.max(ha, hb) < LOW_M) continue;
    joined.add(a).add(b);
    addRamp(line, way, atStart, (m) => Math.max(ha - STEEP * m, hb - STEEP * (way.length - m), 0));
  }
  const entries: FlyoverEntry[] = [];
  const highest = new Array<number>(groups).fill(0);
  samples.forEach((s, i) => { highest[group[i]!] = Math.max(highest[group[i]!]!, s.height); });
  for (const line of bridges) {
    for (const atStart of [true, false]) {
      const end = atStart ? line.samples[0]! : line.samples.at(-1)!;
      const tip = samples[end]!;
      // A deck that goes on into another one has no ramp here.
      if (joined.has(end) || tip.next.length > 1) continue;
      const way = walk(line, atStart, Math.max(1, tip.height / SLOPE));
      if (!way) continue;
      const raised = tip.height >= LOW_M;
      if (raised) addRamp(line, way, atStart, (m) => tip.height * (1 - m / way.length));
      // Against a one-way road nobody drives up.
      const g = group[end]!;
      if (line.piece.kind === 'rail' || way.pieces.at(-1)!.outside || !flyover[g] || highest[g]! < FLYOVER_M || (line.piece.oneway && !atStart)) continue;
      const [foot, before] = raised ? [way.points.at(-1)!, way.points.at(-2)!] : [tip.at, atStart ? line.points[1]! : line.points.at(-2)!];
      entries.push({ at: from(foot), bearing: (direction(foot, before) + 360) % 360 });
    }
  }
  return { decks, entries };
}

/**
 * Carries values through the network. With a positive slope it finds the
 * smallest (a distance), with a negative one the largest that is left.
 */
function spread(samples: Sample[], from: [number, number][], slope: number): number[] {
  const sign = slope > 0 ? 1 : -1;
  const best = new Array<number>(samples.length).fill(slope > 0 ? Infinity : -Infinity);
  const heap: [number, number][] = [];
  const push = (i: number, v: number) => {
    if ((v - best[i]!) * sign >= -1e-9) return;
    best[i] = v;
    heap.push([i, v]);
    let k = heap.length - 1;
    while (k > 0) { const p = (k - 1) >> 1; if ((heap[k]![1] - heap[p]![1]) * sign >= 0) break; [heap[k], heap[p]] = [heap[p]!, heap[k]!]; k = p; }
  };
  for (const [i, v] of from) push(i, v);
  while (heap.length) {
    const [i, v] = heap[0]!;
    const tail = heap.pop()!;
    if (heap.length) {
      heap[0] = tail;
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && (heap[c + 1]![1] - heap[c]![1]) * sign < 0) c++;
        if ((heap[c]![1] - heap[k]![1]) * sign >= 0) break;
        [heap[k], heap[c]] = [heap[c]!, heap[k]!];
        k = c;
      }
    }
    if (v !== best[i]) continue;
    for (const { to, m } of samples[i]!.next) push(to, v + m * slope);
  }
  return best;
}

// ---------------------------------------------------------------- Along a route

/** A part of a route that is raised. Heights are given every few metres, with distances along the route. */
export interface RaisedPart { type: 'flyover' | 'bridge'; fromM: number; toM: number; profile: RaisedPoint[] }

/** `at` is the place on the deck: 2.5 is half-way between its third and fourth point. */
export interface RaisedPoint { m: number; heightM: number; deck: Deck; at: number }

const ON_DECK_M = 4;
/** Further apart than this, two raised parts are separate. */
const JOIN_M = 26;

/** Finds the raised parts of a route. A road below a flyover is not on it, so a raised part has to begin at its foot. */
export function raisedParts(path: LatLng[], decks: Deck[]): RaisedPart[] {
  if (path.length < 2 || decks.length === 0) return [];
  const { to } = plane(path[0]!);
  interface Seg { a: XY; b: XY; i: number; bearing: number; deck: Deck }
  const grid = new Grid<Seg>(30);
  for (const deck of decks) {
    if (deck.kind === 'rail') continue;
    const points = deck.path.map(to);
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      if (gap(a, b) > 0.01) grid.add(a, b, { a, b, i: i - 1, bearing: direction(a, b), deck });
    }
  }
  const cumulative = cumulativeDistances(path);
  const points = path.map(to);
  const hits: RaisedPoint[] = [];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const length = gap(a, b);
    if (length < 0.01) continue;
    if (grid.near(a, b, ON_DECK_M).size === 0) continue;
    const heading = direction(a, b);
    const n = Math.max(1, Math.ceil(length / 3));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) {
      const p = along(a, b, k / n);
      let best: { off: number; at: number; deck: Deck } | null = null;
      for (const s of grid.near(p, p, ON_DECK_M)) {
        const turn = turnBetween(heading, s.bearing);
        if (turn > 35 && (s.deck.oneway || turn < 145)) continue;
        const t = Math.max(0, Math.min(1, ((p[0] - s.a[0]) * (s.b[0] - s.a[0]) + (p[1] - s.a[1]) * (s.b[1] - s.a[1])) / gap(s.a, s.b) ** 2));
        const off = gap(p, along(s.a, s.b, t));
        // On a fork, stay on the road the route is already on.
        const score = off - (hits.at(-1)?.deck === s.deck ? 1 : 0);
        if (off <= ON_DECK_M && (!best || score < best.off)) best = { off: score, at: s.i + t, deck: s.deck };
      }
      if (!best) continue;
      const [from, to] = [best.deck.heights[Math.floor(best.at)]!, best.deck.heights[Math.ceil(best.at)]!];
      hits.push({ m: cumulative[i - 1]! + (cumulative[i]! - cumulative[i - 1]!) * (k / n), heightM: from + (to - from) * (best.at % 1), deck: best.deck, at: best.at });
    }
  }
  const parts: (typeof hits)[] = [];
  for (const h of hits) { const part = parts.at(-1); if (part && h.m - part.at(-1)!.m <= JOIN_M) part.push(h); else parts.push([h]); }
  const total = cumulative.at(-1)!;
  return parts.flatMap((part): RaisedPart[] => {
    const [first, last] = [part[0]!, part.at(-1)!];
    if (part.length < 2) return [];
    // Nobody drives onto a deck in mid-air, except where the trip starts or ends on it.
    if ((first.heightM > 3 && first.m > 30) && (last.heightM > 3 && last.m < total - 30)) return [];
    const type = part.some((h) => h.deck.type === 'flyover') ? 'flyover' : 'bridge';
    const profile = [...reachEnd(first, part[1]!, -1), ...part, ...reachEnd(last, part.at(-2)!, 1)];
    return [{ type, fromM: profile[0]!.m, toM: profile.at(-1)!.m, profile }];
  });
}

/** The route's points rarely fall on the very end of a deck. This adds that end when it is close. */
function reachEnd(p: RaisedPoint, inner: RaisedPoint, way: 1 | -1): RaisedPoint[] {
  const { deck, at } = p;
  if (inner.deck !== deck || inner.at === at) return [];
  const end = at > inner.at ? deck.path.length - 1 : 0;
  const [i, j] = [Math.floor(at), Math.ceil(at)];
  const left = distanceM(interpolate(deck.path[i]!, deck.path[j]!, at % 1), deck.path[end]!);
  return left < 0.1 || left > 5 ? [] : [{ m: p.m + way * left, heightM: deck.heights[end]!, deck, at: end }];
}

/** Height above the ground at a distance along the route. */
export function heightAt(parts: RaisedPart[], alongM: number): number {
  const part = parts.find((p) => alongM >= p.fromM && alongM <= p.toM);
  if (!part) return 0;
  const i = part.profile.findIndex((p) => p.m >= alongM);
  const [a, b] = [part.profile[Math.max(0, i - 1)]!, part.profile[i]!];
  return b.m === a.m ? b.heightM : a.heightM + ((b.heightM - a.heightM) * (alongM - a.m)) / (b.m - a.m);
}

/** What a driver has to know where a flyover begins. */
export interface LevelHint { kind: 'up' | 'below'; alongM: number }

/** Places on a route where it goes up a flyover, or stays on the road beside one. */
export function levelHints(path: LatLng[], parts: RaisedPart[], entries: FlyoverEntry[]): LevelHint[] {
  const up = parts.filter((p) => p.type === 'flyover' && p.fromM > 30 && Math.max(...p.profile.map((q) => q.heightM)) >= FLYOVER_M).map((p): LevelHint => ({ kind: 'up', alongM: p.fromM }));
  const cumulative = cumulativeDistances(path);
  const below: LevelHint[] = [];
  for (const e of entries) {
    let best = { off: 32, alongM: -1 };
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1]!, path[i]!];
      if (Math.abs(a.lat - e.at.lat) > 0.01 && Math.abs(b.lat - e.at.lat) > 0.01) continue;
      if (turnBetween(bearingDeg(a, b), e.bearing) > 30) continue;
      const { to } = plane(a);
      const [p, q] = [to(b), to(e.at)];
      const t = Math.max(0, Math.min(1, (p[0] * q[0] + p[1] * q[1]) / (p[0] ** 2 + p[1] ** 2 || 1)));
      const off = gap(along([0, 0], p, t), q);
      if (off < best.off) best = { off, alongM: cumulative[i - 1]! + (cumulative[i]! - cumulative[i - 1]!) * t };
    }
    // Further on, the route must still run beside the flyover. Otherwise there is nothing to mix up.
    if (best.alongM < 0 || parts.some((p) => p.type === 'flyover' && best.alongM > p.fromM - 60 && best.alongM < p.toM + 20)) continue;
    const ahead = offsetPoint(e.at, e.bearing, 70);
    const beside = path.some((p, i) => i > 0 && cumulative[i]! > best.alongM && cumulative[i - 1]! < best.alongM + 160 && segmentGap(path[i - 1]!, p, ahead) < 40);
    if (beside) below.push({ kind: 'below', alongM: best.alongM });
  }
  const sorted = [...up, ...below].sort((a, b) => a.alongM - b.alongM);
  return sorted.filter((h, i) => i === 0 || h.alongM - sorted[i - 1]!.alongM > 60 || h.kind !== sorted[i - 1]!.kind);
}

function segmentGap(a: LatLng, b: LatLng, p: LatLng): number {
  const { to, from } = plane(a);
  const [q, r] = [to(b), to(p)];
  const t = Math.max(0, Math.min(1, (q[0] * r[0] + q[1] * r[1]) / (q[0] ** 2 + q[1] ** 2 || 1)));
  return distanceM(from(along([0, 0], q, t)), p);
}
