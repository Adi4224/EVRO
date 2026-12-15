import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { angleBetween, bearingDeg, decodePolyline, encodePolyline, locateOnPath, type LatLng, type LimitSource, type RoadLimit, type RoadType } from '@evro/core';
import { turnsFor } from './providers/valhalla.ts';
import { ShortCache, UserError } from './upstream.ts';

/**
 * Speed limits of the roads in one map tile. They come from the roads of the
 * routing service, which carry the limits in OpenStreetMap, and from orders of
 * the police kept in "data". Where neither has one, the road says so.
 */

/** A road as sent to the app. `line` is an encoded path with 6 decimals. */
export type SentLimit = Omit<RoadLimit, 'path'> & { line: string };

export interface LimitsProvider { tile(x: number, y: number): Promise<SentLimit[]> }

export const LIMITS_ZOOM = 14;
const KEEP_MS = 30 * 24 * 3600_000;
/** Change this when the work below gives other results, so that kept tiles are made again. */
const VERSION = 1;

interface PoliceFile { authority: string; cityRoads: number; area: string[]; stretches: { name: string; kmh: number; lines: string[] }[] }
interface PoliceOrder { cityRoads: number; area: LatLng[][]; stretches: { kmh: number; lines: { path: LatLng[]; box: Box }[] }[] }
type Box = { s: number; w: number; n: number; e: number };

const boxOf = (path: LatLng[], marginDeg: number): Box => ({
  s: Math.min(...path.map((p) => p.lat)) - marginDeg, n: Math.max(...path.map((p) => p.lat)) + marginDeg,
  w: Math.min(...path.map((p) => p.lng)) - marginDeg, e: Math.max(...path.map((p) => p.lng)) + marginDeg,
});
const inBox = (p: LatLng, b: Box) => p.lat > b.s && p.lat < b.n && p.lng > b.w && p.lng < b.e;

export function readOrder(file: PoliceFile): PoliceOrder {
  return {
    cityRoads: file.cityRoads, area: file.area.map((a) => decodePolyline(a, 5)),
    stretches: file.stretches.map(({ kmh, lines }) => ({ kmh, lines: lines.map((l) => { const path = decodePolyline(l, 5); return { path, box: boxOf(path, 0.0002) }; }) })),
  };
}

function isInside(p: LatLng, ring: LatLng[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i]!, ring[j]!];
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

/** The stretches follow the same map, so a road of one lies within metres of its line. A service road beside it does not. */
const ON_LINE_M = 8;
/** Bus lanes lie in the middle of a stretch, and streets right beside it. */
const ON_LINE_SMALL_M = 4;

/** The limit of the police for a road, if they set one. */
export function policeLimit(order: PoliceOrder, path: LatLng[], roadClass: number): number | null {
  const middle = path[Math.floor(path.length / 2)]!;
  const points = path.length > 2 ? [path[0]!, middle, path.at(-1)!] : [path[0]!, { lat: (path[0]!.lat + path.at(-1)!.lat) / 2, lng: (path[0]!.lng + path.at(-1)!.lng) / 2 }, path.at(-1)!];
  const direction = bearingDeg(path[0]!, path.at(-1)!);
  const within = roadClass <= 2 ? ON_LINE_M : ON_LINE_SMALL_M;
  for (const { kmh, lines } of order.stretches) {
    for (const { path: line, box } of lines) {
      if (!points.some((p) => inBox(p, box))) continue;
      const on = points.map((p) => locateOnPath(line, line.map(() => 0), p));
      const middleOn = on[1];
      if (!middleOn || middleOn.offsetM > within || on.filter((o) => o && o.offsetM < within).length < 2) continue;
      if (path.length > 6 || angleBetween(direction, bearingDeg(line[middleOn.segment]!, line[middleOn.segment + 1]!)) < 35) return kmh;
    }
  }
  // Trunk roads and expressways are not municipal roads.
  return roadClass > 1 && order.area.length > 0 && order.area.every((ring) => isInside(middle, ring)) ? order.cityRoads : null;
}

const ATTRIBUTES = ['edge.use', 'edge.speed_limit', 'edge.lanecount_forward', 'edge.lanecount_backward', 'edge.access_forward', 'edge.access_backward', 'edge.layer'];
/** Roads, ramps, turn channels, culs-de-sac, living streets and service roads. The others are driveways, car parks and paths. */
const USES = new Set([0, 1, 2, 9, 10, 11]);
const BY_CAR = 1;

type Piece = RoadLimit & { group: string };

export function readTile(data: Uint8Array, x: number, y: number, orders: PoliceOrder[]): RoadLimit[] {
  const layer = new VectorTile(new PbfReader(data)).layers.edges;
  const pieces: Piece[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const p = feature.properties as Record<string, number>;
    const forward = ((p['access:fwd'] ?? 0) & BY_CAR) > 0;
    const backward = ((p['access:bwd'] ?? 0) & BY_CAR) > 0;
    if (!USES.has(p.use ?? 0) || (!forward && !backward)) continue;
    const { geometry } = feature.toGeoJSON(x, y, LIMITS_ZOOM);
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
    const roadClass = p.road_class ?? 7;
    const oneway = forward !== backward;
    const lanes = Math.max(forward ? p['lanecount:fwd'] ?? 1 : 0, backward ? p['lanecount:bwd'] ?? 1 : 0);
    const type: RoadType = roadClass === 0 ? 'expressway' : oneway && roadClass <= 2 && lanes >= 2 && p.use === 0 ? 'divided' : 'other';
    const size = roadClass <= 2 ? 0 : roadClass <= 4 ? 1 : p.use === 11 || roadClass >= 7 ? 3 : 2;
    for (const coordinates of lines) {
      let path = coordinates.map(([lng, lat]) => ({ lat: lat!, lng: lng! }));
      if (path.length < 2) continue;
      if (!forward) path = path.reverse();
      const mapped = p.speed_limit ? p.speed_limit : null;
      let kmh = mapped;
      let source: LimitSource | null = mapped === null ? null : 'map';
      for (const order of orders) {
        const set = policeLimit(order, path, roadClass);
        if (set === null) continue;
        // A lower sign, such as at a school, counts on roads that the order does not name.
        if (set === order.cityRoads && mapped !== null && mapped < set) continue;
        kmh = set;
        source = 'police';
      }
      pieces.push({ path, kmh, source, type, size, oneway, group: [kmh, source, type, size, oneway, p.layer ?? 0].join() });
    }
  }
  return join(pieces);
}

const key = (p: LatLng, group: string) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)},${group}`;

/** Joins pieces that continue one another, so that signs can stand at even distances. */
function join(pieces: Piece[]): RoadLimit[] {
  const at = new Map<string, Piece[]>();
  const add = (k: string, p: Piece) => at.set(k, [...at.get(k) ?? [], p]);
  for (const p of pieces) { add(key(p.path[0]!, p.group), p); if (!p.oneway) add(key(p.path.at(-1)!, p.group), p); }
  const used = new Set<Piece>();
  const onward = (path: LatLng[], group: string): LatLng[] => {
    for (;;) {
      const end = path.at(-1)!;
      const heading = bearingDeg(path.at(-2)!, end);
      let best: { piece: Piece; path: LatLng[]; turn: number } | null = null;
      for (const piece of at.get(key(end, group)) ?? []) {
        if (used.has(piece)) continue;
        const next = key(piece.path[0]!, group) === key(end, group) ? piece.path : [...piece.path].reverse();
        const turn = Math.abs(((bearingDeg(next[0]!, next[1]!) - heading + 540) % 360) - 180);
        if (turn < 50 && (!best || turn < best.turn)) best = { piece, path: next, turn };
      }
      if (!best) return path;
      used.add(best.piece);
      path = [...path, ...best.path.slice(1)];
    }
  };
  const roads: RoadLimit[] = [];
  for (const piece of pieces) {
    if (used.has(piece)) continue;
    used.add(piece);
    let path = onward(piece.path, piece.group);
    if (!piece.oneway) path = onward([...path].reverse(), piece.group);
    const { group: _group, ...road } = piece;
    roads.push({ ...road, path });
  }
  return roads;
}

export function createLimits(valhallaUrl: string, orderFiles: string[], keepIn: string | null): LimitsProvider {
  const texts = orderFiles.map((f) => readFileSync(f, 'utf8'));
  const orders = texts.map((t) => readOrder(JSON.parse(t) as PoliceFile));
  const made = `${VERSION}-${createHash('sha256').update(texts.join()).digest('hex').slice(0, 12)}`;
  const recent = new ShortCache<SentLimit[]>(3600_000, 100);
  const turn = turnsFor(valhallaUrl);

  async function load(x: number, y: number): Promise<SentLimit[]> {
    const file = keepIn && resolve(keepIn, `${x}-${y}.json`);
    const kept = file ? await readFile(file, 'utf8').then((t) => JSON.parse(t) as { made: string; at: number; roads: SentLimit[] }, () => null) : null;
    if (kept?.made === made && Date.now() - kept.at < KEEP_MS) return kept.roads;

    const query = { tile: { z: LIMITS_ZOOM, x, y }, filters: { action: 'include', attributes: ATTRIBUTES }, tile_options: { exclude_layers: ['nodes', 'shortcuts'] } };
    // Routes always go first at the shared server.
    await turn(true);
    const res = await fetch(`${valhallaUrl}/tile?json=${encodeURIComponent(JSON.stringify(query))}`, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'emergency-nav-prototype/0.1' } }).catch(() => null);
    if (!res?.ok) {
      // Better an older answer than none.
      if (kept) return kept.roads;
      throw new UserError(502, 'upstream', 'Speed limits could not be loaded right now.');
    }
    const roads = readTile(new Uint8Array(await res.arrayBuffer()), x, y, orders).map(({ path, ...road }) => ({ ...road, line: encodePolyline(path, 6) }));
    if (file) await mkdir(keepIn!, { recursive: true }).then(() => writeFile(file, JSON.stringify({ made, at: Date.now(), roads }))).catch((e: Error) => console.warn(`Speed limits were not kept: ${e.message}`));
    return roads;
  }

  return { tile: (x, y) => recent.get(`${x}/${y}`, () => load(x, y)) };
}
