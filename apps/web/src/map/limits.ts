import { decodePolyline, limitFor, roadAt, type LatLng, type Limit, type RoadLimit, type VehicleKind } from '@evro/core';
import { api } from '../services/api.ts';
import { get, set } from '../state.ts';
import { tileAt } from './tiles.ts';

/** Speed limits by map tile, loaded for what is on screen and for the road ahead. */

/** Signs of main roads appear from here on. */
export const LIMITS_FROM_ZOOM = 14;
const loaded = new Map<string, RoadLimit[]>();
const failedAt = new Map<string, number>();
const RETRY_MS = 60_000;
const KEEP = 60;

let busy = 0;
/** What is wanted now, the most urgent first. Tiles that have left the screen before their turn are never asked for. */
const wanted: Record<'road' | 'view', string[]> = { road: [], view: [] };

export function wantLimits(who: 'road' | 'view', keys: string[]): void {
  wanted[who] = keys;
  next();
}

function next(): void {
  if (busy >= 2 || !get().config?.capabilities.speedLimits) return;
  const key = [...wanted.road, ...wanted.view].find((k) => !loaded.has(k) && !asking.has(k) && Date.now() - (failedAt.get(k) ?? -Infinity) > RETRY_MS);
  if (!key) return;
  busy++;
  asking.add(key);
  api.limits(key).then((roads) => {
    loaded.set(key, roads.map(({ line, ...road }) => ({ ...road, path: decodePolyline(line, 6) })));
    for (const old of loaded.keys()) { if (loaded.size <= KEEP) break; if (!wanted.road.includes(old) && !wanted.view.includes(old)) loaded.delete(old); }
    set((s) => ({ limits: s.limits + 1 }));
  }, () => failedAt.set(key, Date.now())).finally(() => { busy--; asking.delete(key); next(); });
  next();
}
const asking = new Set<string>();

/** The tile of a point and, near an edge, the one beside it. */
export function tilesAround({ lat, lng }: LatLng): string[] {
  const keys = new Set<string>();
  for (const [dLat, dLng] of [[0, 0], [0.0004, 0], [-0.0004, 0], [0, 0.0004], [0, -0.0004]] as const) {
    const { x, y } = tileAt({ lat: lat + dLat, lng: lng + dLng });
    keys.add(`${x}/${y}`);
  }
  return [...keys];
}

let last: RoadLimit | null = null;

/** The limit for the vehicle at a point. Null while it is not known which road that is. */
export function limitHere(at: LatLng, headingDeg: number | null, vehicle: VehicleKind): Limit | null {
  last = roadAt(tilesAround(at).flatMap((k) => loaded.get(k) ?? []), at, headingDeg, last);
  return last && limitFor(last, vehicle);
}

/**
 * All loaded limits as lines for the map. A road without a recorded one has a
 * sign only if it is a main road. While driving, side streets have none: the
 * limit of the street the vehicle is on stands beside its speed.
 */
export function limitLines(vehicle: VehicleKind, driving: boolean): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const roads of loaded.values()) {
    for (const road of roads) {
      if (road.size === 3 || (road.size === 2 && (driving || road.kmh === null))) continue;
      // The sign shows what applies to everyone. What this vehicle may drive stands beside its speed.
      const kmh = road.kmh ?? limitFor(road, vehicle).kmh;
      features.push({
        type: 'Feature', properties: { sign: `limit|${kmh}|${road.kmh === null ? 'legal' : 'set'}`, size: road.size, room: driving ? 60 : road.size === 2 ? 34 : 14 },
        geometry: { type: 'LineString', coordinates: road.path.map((p) => [p.lng, p.lat]) },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}
