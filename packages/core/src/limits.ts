import { bearingDeg, distanceM, locateOnPath } from './geo.ts';
import type { GpsFix, LatLng, VehicleKind } from './types.ts';

/** Speed limits: which one applies where, and how fast a vehicle goes. */

/**
 * `police`: in a published order of the local police. `map`: entered in
 * OpenStreetMap, mostly read off signs. Null: nobody has recorded one, so only
 * the legal maximum for this kind of road is known.
 */
export type LimitSource = 'police' | 'map';
export type RoadType = 'expressway' | 'divided' | 'other';

export interface RoadLimit {
  path: LatLng[];
  kmh: number | null;
  source: LimitSource | null;
  type: RoadType;
  /** 0 for trunk and primary roads, 1 for the next ones, 2 for streets, 3 for service roads. */
  size: 0 | 1 | 2 | 3;
  oneway: boolean;
}

/**
 * The highest speeds the law allows anywhere in India, by the notification
 * S.O. 1522(E) of April 2018. States and cities may set lower ones. An
 * ambulance counts as a vehicle with nine seats or more, the lower of the two
 * groups it could be in.
 */
const LEGAL: Record<VehicleKind, Record<RoadType, number>> = {
  car: { expressway: 120, divided: 100, other: 70 },
  police: { expressway: 120, divided: 100, other: 70 },
  ambulance: { expressway: 100, divided: 90, other: 60 },
  fire_truck: { expressway: 80, divided: 80, other: 60 },
  bike: { expressway: 80, divided: 80, other: 60 },
};

export interface Limit {
  kmh: number;
  /** Null for the legal maximum. */
  source: LimitSource | null;
}

/** What a vehicle may drive on a road. A limit on a sign never allows more than the law does for that vehicle. */
export function limitFor(road: Pick<RoadLimit, 'kmh' | 'source' | 'type'>, vehicle: VehicleKind): Limit {
  const legal = LEGAL[vehicle];
  if (road.kmh === null || road.source === null) return { kmh: legal[road.type], source: null };
  return { kmh: Math.min(road.kmh, legal.expressway), source: road.source };
}

/** Angle between two lines, from 0 to 90. */
export const angleBetween = (a: number, b: number) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };

/**
 * The road under a vehicle: near, and in its direction. `before` is the road it
 * was on, kept while another one is not clearly closer. A service road often
 * runs a few metres beside a highway.
 */
export function roadAt(roads: Iterable<RoadLimit>, at: LatLng, headingDeg: number | null, before: RoadLimit | null = null, withinM = 25): RoadLimit | null {
  const reach = { lat: withinM / 110_000, lng: withinM / (111_000 * Math.cos((at.lat * Math.PI) / 180)) };
  let best: { road: RoadLimit; cost: number } | null = null;
  for (const road of roads) {
    if (road.path.length < 2 || !road.path.some((p, i) => i > 0 && near(road.path[i - 1]!, p, at, reach))) continue;
    const on = locateOnPath(road.path, road.path.map(() => 0), at);
    if (!on || on.offsetM > withinM) continue;
    let cost = on.offsetM;
    if (headingDeg !== null) {
      const direction = bearingDeg(road.path[on.segment]!, road.path[on.segment + 1]!);
      const turned = road.oneway ? Math.abs(((direction - headingDeg + 540) % 360) - 180) : angleBetween(direction, headingDeg);
      if (turned > 45) continue;
      cost += turned / 6;
    }
    if (before && road.kmh === before.kmh && road.type === before.type && road.size === before.size) cost -= 5;
    if (!best || cost < best.cost) best = { road, cost };
  }
  return best?.road ?? null;
}

/** Whether a point lies in the box around a line, made larger by `reach`. */
const near = (a: LatLng, b: LatLng, p: LatLng, reach: { lat: number; lng: number }) =>
  p.lat > Math.min(a.lat, b.lat) - reach.lat && p.lat < Math.max(a.lat, b.lat) + reach.lat
  && p.lng > Math.min(a.lng, b.lng) - reach.lng && p.lng < Math.max(a.lng, b.lng) + reach.lng;

/** Positions worse than this say nothing about speed. */
const CLEAR_M = 30;

/**
 * Speed in metres per second. Devices usually measure it. Where one does not,
 * it follows from how far the vehicle came since an earlier position. Null when
 * that is not certain. `earlier` is in order of time.
 */
export function speedOf(fix: GpsFix, earlier: GpsFix[]): number | null {
  if (fix.speedMps !== null && Number.isFinite(fix.speedMps) && fix.speedMps >= 0) return fix.speedMps;
  if (fix.accuracyM > CLEAR_M) return null;
  const from = earlier.find((f) => fix.at - f.at <= 6000 && fix.at - f.at >= 900 && f.accuracyM <= CLEAR_M);
  if (!from) return null;
  const moved = distanceM(from.location, fix.location);
  // Standing still, a position wanders by a part of its accuracy.
  if (moved < Math.min(8, Math.max(from.accuracyM, fix.accuracyM) / 2)) return 0;
  const speed = moved / ((fix.at - from.at) / 1000);
  return speed < 70 ? speed : null;
}

/** Speedometers read a little high, so one km/h over is not yet over. */
export const isOver = (kmh: number, limit: Limit | null): boolean => limit !== null && kmh > limit.kmh + 1;
