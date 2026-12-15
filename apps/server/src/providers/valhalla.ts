import { randomUUID } from 'node:crypto';
import { bearingDeg, decodePolyline, distanceM, overlapShare, type LatLng, type Maneuver, type ManeuverKind, type RoadSpan, type Route, type VehicleKind, type Via, VEHICLES } from '@evro/core';
import { fetchJson, ShortCache, spacer, UserError } from '../upstream.ts';
import type { RouteRequest, RoutingProvider } from './types.ts';

interface VManeuver {
  type: number;
  instruction: string;
  verbal_transition_alert_instruction?: string;
  verbal_pre_transition_instruction?: string;
  street_names?: string[];
  begin_street_names?: string[];
  length: number;
  time: number;
  begin_shape_index: number;
  roundabout_exit_count?: number;
}
export interface VTrip {
  legs: { shape: string; maneuvers: VManeuver[]; summary: { length: number; time: number } }[];
  summary: { length: number; time: number; has_toll?: boolean; has_ferry?: boolean };
}
interface VRouteResponse {
  trip?: VTrip;
  alternates?: { trip: VTrip }[];
  error_code?: number;
  error?: string;
}

// Maneuver numbers are defined in Valhalla's turn-by-turn API reference.
const KIND: Record<number, ManeuverKind> = {
  1: 'depart', 2: 'depart', 3: 'depart', 4: 'arrive', 5: 'arrive', 6: 'arrive',
  7: 'straight', 8: 'straight', 9: 'slight_right', 10: 'right', 11: 'sharp_right',
  12: 'uturn_right', 13: 'uturn_left', 14: 'sharp_left', 15: 'left', 16: 'slight_left',
  17: 'straight', 18: 'ramp_right', 19: 'ramp_left', 20: 'ramp_right', 21: 'ramp_left',
  22: 'straight', 23: 'slight_right', 24: 'slight_left', 25: 'merge', 26: 'roundabout',
  28: 'ferry', 29: 'ferry', 37: 'merge', 38: 'merge',
};
const ROUNDABOUT_EXIT = 27;

/** Road numbers as they appear in Indian OpenStreetMap data. */
const HIGHWAY = /^(NH|NE|SH)\s?-?(\d+\w?)$/i;
const OTHER_NUMBER = /^(AH|MDR|ODR)\s?-?\d+\w?$/i;

/** The highway number if there is one. Otherwise the name people use, not a district number. */
export function roadName(names: string[] | undefined): string | null {
  if (!names?.length) return null;
  const highway = names.map((n) => n.match(HIGHWAY)).find(Boolean);
  if (highway) return `${highway[1]!.toUpperCase()} ${highway[2]!.toUpperCase()}`;
  let name = names.find((n) => !OTHER_NUMBER.test(n)) ?? names[0]!;
  // "Anakapalli - Visakhapatnam - Anandapuram Road" is known well enough by its two ends.
  const places = name.split(/\s+-\s+/);
  if (places.length > 2) name = `${places[0]} - ${places.at(-1)}`;
  // Some names are entered without a capital, such as "yarada Beach Road".
  return name.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/^[a-z]/, (c) => c.toUpperCase());
}

/**
 * Makes an instruction quick to read and hear: one name per road instead of
 * every alias, and no English left in the service's Hindi roundabouts.
 */
export function tidyInstruction(text: string, aliases: string[][]): string {
  for (const names of aliases) {
    const best = roadName(names)!;
    // Written text joins every alias with "/". Spoken text joins the first few with commas.
    for (let count = names.length; count > 1 || count === names.length; count--) {
      const some = names.slice(0, count);
      text = text.replace(some.join('/'), () => best).replace(some.join(', '), () => best);
    }
  }
  return text.replace(/^Enter the roundabout and take the ([\u0900-\u097F]\S*) exit(?: (?:onto|toward) (.+?))?\.$/,
    (_, nth: string, road?: string) => `सर्कल में प्रवेश करें और ${road ? `${road} के लिए ` : ''}${nth} निकास लें.`);
}

/** Several legs become one route. `via` names the stops between them. */
export function toRoute(trip: VTrip, rank: number, isShortestOption: boolean, via: Via[] = []): Route {
  const path: LatLng[] = [];
  const maneuvers: Maneuver[] = [];
  const stops: Route['stops'] = [];
  const roads = new Map<string, number>();
  trip.legs.forEach((leg, legIndex) => {
    const shape = decodePolyline(leg.shape, 6);
    // Each leg starts where the last one ended, so that point is kept once.
    const offset = legIndex === 0 ? 0 : path.length - 1;
    path.push(...(legIndex === 0 ? shape : shape.slice(1)));
    const ending = via[legIndex];
    if (ending) stops.push({ id: ending.id, pathIndex: path.length - 1 });
    const beginning = legIndex > 0 ? via[legIndex - 1] : undefined;
    const aliases = leg.maneuvers.flatMap((m) => [m.street_names, m.begin_street_names]).filter((n) => n?.length) as string[][];
    for (const m of leg.maneuvers) {
      const road = roadName(m.street_names);
      if (road) roads.set(road, (roads.get(road) ?? 0) + m.length * 1000);
      const previous = maneuvers.at(-1);
      const kind = KIND[m.type] ?? 'straight';
      const grow = () => { previous!.distanceM += m.length * 1000; previous!.durationS += m.time; };
      if (m.type === ROUNDABOUT_EXIT && previous?.kind === 'roundabout') {
        // One roundabout is one instruction to a driver.
        grow();
        previous.road = road ?? previous.road;
        continue;
      }
      if (kind === 'arrive' && ending) {
        // Passing through a town is not an instruction. Reaching an exact place is.
        if (ending.area && previous) { grow(); continue; }
        maneuvers.push({ kind: 'stop', instruction: `Stop at ${ending.name}.`, spoken: ending.name, road: null, roundaboutExit: null, pathIndex: m.begin_shape_index + offset, distanceM: 0, durationS: m.time });
        continue;
      }
      if (kind === 'depart' && beginning?.area && previous) { grow(); continue; }
      maneuvers.push({
        kind: kind === 'depart' && legIndex > 0 ? 'straight' : kind,
        instruction: tidyInstruction(m.instruction, aliases),
        spoken: tidyInstruction(m.verbal_transition_alert_instruction ?? m.verbal_pre_transition_instruction ?? m.instruction, aliases),
        road: road ?? roadName(m.begin_street_names),
        roundaboutExit: m.roundabout_exit_count ?? null,
        pathIndex: m.begin_shape_index + offset,
        distanceM: m.length * 1000,
        durationS: m.time,
      });
    }
  });
  const spans: RoadSpan[] = [...roads].map(([name, distanceM]) => ({ name, distanceM })).sort((a, b) => b.distanceM - a.distanceM);
  // "Service Road" tells nobody which way the route goes.
  const telling = spans.filter((r) => !/^service (road|lane)$/i.test(r.name));
  const mainRoads = (telling.length ? telling : spans).slice(0, 4);
  return {
    id: randomUUID(),
    provider: 'valhalla',
    providerRank: rank,
    isShortestOption,
    path,
    stops,
    distanceM: trip.summary.length * 1000,
    durationS: trip.summary.time,
    freeFlowS: null,
    congestion: [],
    maneuvers,
    mainRoads,
    hasToll: trip.summary.has_toll ?? false,
    hasFerry: trip.summary.has_ferry ?? false,
    provenance: { source: 'openstreetmap', asOf: new Date().toISOString(), freshness: 'typical' },
  };
}

/**
 * The service gives no alternatives for a trip with stops, but it does for each
 * leg. Swapping one leg for its alternative gives another complete, real route.
 */
export function swapLeg(trip: VTrip, index: number, other: VTrip, passing: { before: boolean; after: boolean }): VTrip | null {
  const leg = other.legs[0];
  if (!leg || other.legs.length !== 1) return null;
  const path = decodePolyline(leg.shape, 6);
  const before = trip.legs[index - 1] && decodePolyline(trip.legs[index - 1]!.shape, 6);
  const after = trip.legs[index + 1] && decodePolyline(trip.legs[index + 1]!.shape, 6);
  const meets = (a: LatLng[], b: LatLng[], moving: boolean) => {
    if (distanceM(a.at(-1)!, b[0]!) > 25) return false;
    // Without a stop there, a driver must not be sent back the way they came.
    const turn = Math.abs(((bearingDeg(a.at(-2) ?? a[0]!, a.at(-1)!) - bearingDeg(b[0]!, b[1] ?? b[0]!) + 540) % 360) - 180);
    return !moving || turn < 150;
  };
  if (before && !meets(before, path, passing.before)) return null;
  if (after && !meets(path, after, passing.after)) return null;
  const old = trip.legs[index]!.summary;
  return {
    legs: trip.legs.map((l, i) => (i === index ? leg : l)),
    summary: {
      length: trip.summary.length - old.length + leg.summary.length, time: trip.summary.time - old.time + leg.summary.time,
      has_toll: trip.summary.has_toll || other.summary.has_toll, has_ferry: trip.summary.has_ferry || other.summary.has_ferry,
    },
  };
}

const toV = (p: LatLng) => ({ lat: p.lat, lon: p.lng });

/** The service refuses a request whose areas have more than 100 points together. */
const MAX_AREAS = 20;

/** Closed areas as squares of 5 points. With more than fit, the ones nearest the vehicle matter most. */
export function areasToAvoid(rings: LatLng[][], from: LatLng): [number, number][][] {
  return [...rings].sort((a, b) => distanceM(a[0]!, from) - distanceM(b[0]!, from)).slice(0, MAX_AREAS).map((ring) => {
    const lats = ring.map((p) => p.lat);
    const lngs = ring.map((p) => p.lng);
    const [s, n, w, e] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
    return [[w, s], [e, s], [e, n], [w, n], [w, s]];
  });
}

/** Picks the rules of the road for a vehicle. Limits count only where the map knows them. */
export function costingFor(kind: VehicleKind): { costing: string; options: Record<string, number | boolean> } {
  const v = VEHICLES[kind];
  if (v.wheels === 2) return { costing: 'motorcycle', options: {} };
  const size = { height: v.heightM, width: v.widthM };
  // Only this one also keeps to weight limits on bridges.
  if (v.weightT > 7.5) return { costing: 'truck', options: { ...size, length: v.lengthM, weight: v.weightT, axle_load: Math.ceil(v.weightT * 0.6), hazmat: false } };
  return { costing: 'auto', options: size };
}

const turns = new Map<string, ReturnType<typeof spacer>>();

/** The queue for a server, shared by all that use it. The public one allows about one call a second, a private one has no such limit. */
export function turnsFor(baseUrl: string): ReturnType<typeof spacer> {
  const turn = turns.get(baseUrl) ?? spacer(new URL(baseUrl).hostname.endsWith('openstreetmap.de') ? 1050 : 0);
  turns.set(baseUrl, turn);
  return turn;
}

export function createValhalla(baseUrl: string): RoutingProvider {
  const turn = turnsFor(baseUrl);
  const cache = new ShortCache<VTrip[]>(60_000);

  const post = async <T>(path: string, body: unknown) => {
    await turn();
    return fetchJson<T>(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }, { name: 'The routing service', timeoutMs: 20_000 });
  };

  type Location = Record<string, unknown>;
  const ask = (request: RouteRequest, locations: Location[], options: { shortest?: boolean; alternates?: number }): Promise<VTrip[]> => {
    const { costing, options: limits } = costingFor(request.vehicle);
    const query = {
      locations,
      costing,
      costing_options: { [costing]: { ...limits, shortest: options.shortest ?? false } },
      alternates: options.alternates ?? 0,
      units: 'kilometers',
      language: request.language === 'hi-IN' ? 'hi-IN' : 'en-GB',
      ...(request.avoid.length > 0 && { exclude_polygons: areasToAvoid(request.avoid, request.origin) }),
    };
    return cache.get(JSON.stringify(query), async () => {
      const { status, body } = await post<VRouteResponse>('/route', query);
      if (status !== 200 || !body.trip) throw routeError(body);
      return [body.trip, ...(body.alternates ?? []).map((a) => a.trip)];
    });
  };
  // A town is passed on its nearest proper road, not in the lane at its centre.
  const through = (v: Via): Location => (v.area
    ? { ...toV(v.location), type: 'break_through', search_filter: { min_road_class: 'tertiary' } }
    : { ...toV(v.location), type: 'break' });

  return {
    id: 'valhalla',
    capabilities: { liveTraffic: false, excludeAreas: true, speakableInstructions: true, speedLimits: true, storableRoutes: true },

    async computeRoutes(request) {
      const { via } = request;
      const locations: Location[] = [
        { ...toV(request.origin), ...(request.headingDeg !== null && { heading: Math.round(request.headingDeg) % 360, heading_tolerance: 60 }) },
        ...via.map(through),
        toV(request.destination),
      ];
      // A failure in anything but the main request only costs an extra option.
      const shortest = request.quick ? Promise.resolve([]) : ask(request, locations, { shortest: true }).catch(() => [] as VTrip[]);
      const found = await ask(request, locations, { alternates: via.length ? 0 : 3 });
      const main = found[0]!;
      if (via.length && !request.quick) {
        // Short legs rarely have another sensible way, and each one costs a second.
        const legs = main.legs.map((l, i) => ({ i, time: l.summary.time })).sort((a, b) => b.time - a.time).slice(0, 2);
        const others = await Promise.all(legs.map(async ({ i }) => {
          const trips = await ask(request, [locations[i]!, locations[i + 1]!], { alternates: 2 }).catch(() => [] as VTrip[]);
          return trips.slice(1).map((t) => swapLeg(main, i, t, { before: via[i - 1]?.area ?? false, after: via[i]?.area ?? false }));
        }));
        found.push(...others.flat().filter((t) => t !== null).sort((a, b) => a.summary.time - b.summary.time));
      }

      const routes: Route[] = [];
      for (const trip of found) {
        if (routes.length >= 4) break;
        const route = toRoute(trip, routes.length, false, via);
        if (!routes.some((r) => overlapShare(route, r) > 0.95)) routes.push(route);
      }
      const short = (await shortest)[0];
      if (short) {
        const route = toRoute(short, routes.length, true, via);
        const same = routes.find((r) => overlapShare(route, r) > 0.95);
        if (same) same.isShortestOption = true;
        else if (route.distanceM < Math.min(...routes.map((r) => r.distanceM))) {
          if (routes.length >= 4) routes.pop();
          routes.push(route);
        }
      }
      return routes;
    },

    async junctions(location) {
      const { body } = await post<{ edges?: { distance: number; edge_info?: { shape?: string } }[] | null }[]>('/locate', { locations: [toV(location)], costing: 'auto', verbose: true });
      const edge = (body[0]?.edges ?? []).filter((e) => e.edge_info?.shape).sort((a, b) => a.distance - b.distance)[0];
      const shape = edge ? decodePolyline(edge.edge_info!.shape!, 6) : [];
      return shape.length > 1 ? [shape[0]!, shape.at(-1)!] : [];
    },

    async nearestRoad(location) {
      const { body } = await post<{ edges?: { correlated_lat: number; correlated_lon: number }[] | null }[]>('/locate', { locations: [toV(location)], costing: 'auto' });
      const points = (body[0]?.edges ?? []).map((e) => ({ lat: e.correlated_lat, lng: e.correlated_lon }));
      const nearest = points.sort((a, b) => distanceM(a, location) - distanceM(b, location))[0];
      return nearest && distanceM(nearest, location) <= 60 ? nearest : null;
    },

    async drivingTimes(from, to, vehicle) {
      if (to.length === 0) return [];
      const { costing, options } = costingFor(vehicle);
      const { body } = await post<{ sources_to_targets?: { time: number | null; distance: number | null }[][] }>(
        '/sources_to_targets', { sources: [toV(from)], targets: to.map(toV), costing, costing_options: { [costing]: options }, units: 'kilometers' });
      return to.map((_, i) => {
        const cell = body.sources_to_targets?.[0]?.[i];
        return cell?.time != null && cell.distance != null ? { seconds: cell.time, meters: cell.distance * 1000 } : null;
      });
    },
  };
}

function routeError(body: VRouteResponse): UserError {
  switch (body.error_code) {
    case 154: return new UserError(422, 'too_far', 'These places are too far apart for this routing service. The limit is about 1,500 km.');
    case 170: case 171: return new UserError(422, 'no_road', 'There is no road near one of these places. Move the marker closer to a road.');
    case 442: case 443: return new UserError(422, 'no_route', 'No driving route connects these places.');
    default: return new UserError(502, 'upstream', 'The routing service could not calculate this route.');
  }
}
