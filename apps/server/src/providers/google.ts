import { randomUUID } from 'node:crypto';
import { decodePolyline, distanceM, NEARBY, type CongestionLevel, type LatLng, type Maneuver, type ManeuverKind, type NearbyKind, type Route, type VehicleKind, type Via } from '@evro/core';
import { fetchJson, UserError } from '../upstream.ts';
import { looksSpecialist, type PlacesProvider, type RoutingProvider } from './types.ts';

/**
 * Google Maps Platform. Two rules from its terms shape this file:
 * nothing is cached or stored, and no instruction is marked as speakable.
 */

interface GStep {
  distanceMeters?: number;
  staticDuration?: string;
  startLocation?: { latLng: { latitude: number; longitude: number } };
  navigationInstruction?: { maneuver?: string; instructions?: string };
}
export interface GRoute {
  routeLabels?: string[];
  distanceMeters?: number;
  duration?: string;
  staticDuration?: string;
  description?: string;
  polyline?: { encodedPolyline?: string };
  legs?: { steps?: GStep[] }[];
  travelAdvisory?: {
    speedReadingIntervals?: { startPolylinePointIndex?: number; endPolylinePointIndex?: number; speed?: string }[];
  };
}
interface GError { error?: { code: number; message: string; status: string; details?: { reason?: string }[] } }

const KIND: Record<string, ManeuverKind> = {
  DEPART: 'depart', STRAIGHT: 'straight', NAME_CHANGE: 'straight',
  TURN_SLIGHT_LEFT: 'slight_left', TURN_LEFT: 'left', TURN_SHARP_LEFT: 'sharp_left', UTURN_LEFT: 'uturn_left',
  TURN_SLIGHT_RIGHT: 'slight_right', TURN_RIGHT: 'right', TURN_SHARP_RIGHT: 'sharp_right', UTURN_RIGHT: 'uturn_right',
  RAMP_LEFT: 'ramp_left', RAMP_RIGHT: 'ramp_right', FORK_LEFT: 'slight_left', FORK_RIGHT: 'slight_right',
  MERGE: 'merge', ROUNDABOUT_LEFT: 'roundabout', ROUNDABOUT_RIGHT: 'roundabout', FERRY: 'ferry', FERRY_TRAIN: 'ferry',
};
const SPEED: Record<string, CongestionLevel> = { NORMAL: 'normal', SLOW: 'slow', TRAFFIC_JAM: 'jam' };

const seconds = (d: string | undefined) => (d ? Number(d.replace(/s$/, '')) : 0);
const toG = (p: LatLng) => ({ latLng: { latitude: p.lat, longitude: p.lng } });

export function toRoute(g: GRoute, rank: number, via: Via[] = []): Route {
  const path = decodePolyline(g.polyline?.encodedPolyline ?? '', 5);
  const durationS = seconds(g.duration);
  const freeFlowS = seconds(g.staticDuration) || durationS;
  const scale = freeFlowS ? durationS / freeFlowS : 1;
  const steps = (g.legs ?? []).flatMap((l) => l.steps ?? []);

  // Steps give a start location, not an index. Search forward so that a road
  // used twice is matched in the right order.
  let from = 0;
  const indexOf = (step: GStep) => {
    const at = step.startLocation?.latLng;
    if (!at) return from;
    const p = { lat: at.latitude, lng: at.longitude };
    let best = from;
    let bestM = Infinity;
    for (let i = from; i < path.length; i++) {
      const d = distanceM(path[i]!, p);
      if (d < bestM) { bestM = d; best = i; }
      if (d < 3) break;
    }
    from = best;
    return best;
  };

  const maneuvers: Maneuver[] = steps.map((s, i) => ({
    kind: i === 0 ? 'depart' : KIND[s.navigationInstruction?.maneuver ?? ''] ?? 'straight',
    instruction: (s.navigationInstruction?.instructions ?? 'Continue').split('\n')[0]!,
    spoken: null,
    road: null,
    roundaboutExit: null,
    pathIndex: indexOf(s),
    distanceM: s.distanceMeters ?? 0,
    durationS: seconds(s.staticDuration) * scale,
  }));
  maneuvers.push({
    kind: 'arrive', instruction: 'You have arrived at your destination.', spoken: null, road: null,
    roundaboutExit: null, pathIndex: Math.max(0, path.length - 1), distanceM: 0, durationS: 0,
  });

  // Stops are found on the line in order, because a via point does not split the route.
  let after = 0;
  const stops = via.map((v) => {
    let best = after;
    for (let i = after; i < path.length; i++) if (distanceM(path[i]!, v.location) < distanceM(path[best]!, v.location)) best = i;
    after = best;
    return { id: v.id, pathIndex: best };
  });

  return {
    id: randomUUID(),
    provider: 'google',
    providerRank: rank,
    isShortestOption: false,
    path,
    stops,
    distanceM: g.distanceMeters ?? 0,
    durationS,
    freeFlowS,
    congestion: (g.travelAdvisory?.speedReadingIntervals ?? []).map((i) => ({
      fromIndex: i.startPolylinePointIndex ?? 0,
      toIndex: i.endPolylinePointIndex ?? path.length - 1,
      level: SPEED[i.speed ?? 'NORMAL'] ?? 'normal',
    })),
    maneuvers,
    mainRoads: g.description ? [{ name: g.description, distanceM: g.distanceMeters ?? 0 }] : [],
    hasToll: false,
    hasFerry: maneuvers.some((m) => m.kind === 'ferry'),
    provenance: { source: 'google', asOf: new Date().toISOString(), freshness: 'live' },
  };
}

function check(status: number, body: GError, name: string): void {
  if (status === 200 && !body.error) return;
  // A mistyped key comes back as 400. A key without permission comes back as 403.
  const badKey = body.error?.details?.some((d) => d.reason === 'API_KEY_INVALID') || /api key not valid/i.test(body.error?.message ?? '');
  if (badKey || status === 403 || status === 401 || body.error?.status === 'PERMISSION_DENIED') {
    throw new UserError(502, 'key_rejected', `Google rejected the server key for ${name}. Check that the API is enabled and the key allows it.`);
  }
  throw new UserError(502, 'upstream', `Google could not complete the ${name} request.`);
}

/** Google knows cars and two-wheelers (at a dearer price level), but no size or weight of a vehicle. */
const travelMode = (vehicle: VehicleKind) => (vehicle === 'bike' ? 'TWO_WHEELER' : 'DRIVE');

export function createGoogleRouting(key: string): RoutingProvider {
  return {
    id: 'google',
    capabilities: { liveTraffic: true, excludeAreas: false, speakableInstructions: false, speedLimits: false, storableRoutes: false },

    async computeRoutes(request) {
      const fields = ['routeLabels', 'distanceMeters', 'duration', 'staticDuration', 'description', 'polyline.encodedPolyline',
        'legs.steps.distanceMeters', 'legs.steps.staticDuration', 'legs.steps.startLocation', 'legs.steps.navigationInstruction',
        ...(request.trafficDetail ? ['travelAdvisory.speedReadingIntervals'] : [])];
      const { status, body } = await fetchJson<{ routes?: GRoute[] } & GError>(
        'https://routes.googleapis.com/directions/v2:computeRoutes', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key, 'x-goog-fieldmask': fields.map((f) => `routes.${f}`).join(',') },
          body: JSON.stringify({
            origin: { location: { ...toG(request.origin), ...(request.headingDeg !== null && { heading: Math.round(request.headingDeg) % 360 }) } },
            destination: { location: toG(request.destination) },
            travelMode: travelMode(request.vehicle),
            routingPreference: 'TRAFFIC_AWARE',
            ...(request.via.length > 0 && { intermediates: request.via.map((v) => ({ location: toG(v.location), via: v.area })) }),
            // Google gives no alternatives for a trip with stops.
            computeAlternativeRoutes: request.via.length === 0 && !request.quick,
            polylineQuality: 'HIGH_QUALITY',
            languageCode: request.language,
            units: 'METRIC',
            // Moves the request to a dearer price level, so only on demand.
            ...(request.trafficDetail && { extraComputations: ['TRAFFIC_ON_POLYLINE'] }),
          }),
        }, { name: 'Google Routes' });
      check(status, body, 'Routes API');
      if (!body.routes?.length) throw new UserError(422, 'no_route', 'No driving route connects these places.');
      return body.routes.map((r, i) => toRoute(r, i, request.via));
    },

    async drivingTimes(from, to, vehicle) {
      if (to.length === 0) return [];
      const { status, body } = await fetchJson<{ destinationIndex?: number; duration?: string; distanceMeters?: number; condition?: string }[] & GError>(
        'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key, 'x-goog-fieldmask': 'destinationIndex,duration,distanceMeters,condition' },
          body: JSON.stringify({
            origins: [{ waypoint: { location: toG(from) } }],
            destinations: to.map((p) => ({ waypoint: { location: toG(p) } })),
            travelMode: travelMode(vehicle), routingPreference: 'TRAFFIC_AWARE',
          }),
        }, { name: 'Google Routes' });
      check(status, body, 'Routes API');
      const out: ({ seconds: number; meters: number } | null)[] = to.map(() => null);
      for (const cell of body) {
        if (cell.condition === 'ROUTE_EXISTS') out[cell.destinationIndex ?? 0] = { seconds: seconds(cell.duration), meters: cell.distanceMeters ?? 0 };
      }
      return out;
    },
  };
}

interface GPlace { id: string; displayName?: { text: string }; shortFormattedAddress?: string; location?: { latitude: number; longitude: number } }

/** Google's own names for these kinds. The rest are found by their words. */
const PLACE_TYPE: Partial<Record<NearbyKind, string>> = {
  hospital: 'hospital', police: 'police', fire_station: 'fire_station', fuel: 'gas_station', pharmacy: 'pharmacy', mechanic: 'car_repair',
  ev_charging: 'electric_vehicle_charging_station', atm: 'atm', toilets: 'public_bathroom', food: 'restaurant',
};

export function createGooglePlaces(key: string): PlacesProvider {
  const headers = (mask: string) => ({ 'content-type': 'application/json', 'x-goog-api-key': key, 'x-goog-fieldmask': mask });
  return {
    // Google's terms do not allow keeping a list of its place names.
    namesLike: () => [],

    async search(input, near, language, session) {
      const { status, body } = await fetchJson<{
        suggestions?: { placePrediction?: { placeId: string; structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } }; text?: { text: string } } }[];
      } & GError>('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        headers: headers('suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat'),
        body: JSON.stringify({
          input, languageCode: language,
          ...(session && { sessionToken: session }),
          ...(near && { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 50_000 } } }),
        }),
      }, { name: 'Google Places' });
      check(status, body, 'Places API (New)');
      return (body.suggestions ?? []).flatMap(({ placePrediction: p }) => p ? [{
        id: `google:${p.placeId}`, googlePlaceId: p.placeId,
        name: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
        detail: p.structuredFormat?.secondaryText?.text ?? '',
        location: null,
      }] : []);
    },

    async locate(id, session) {
      const placeId = id.replace(/^google:/, '');
      const query = session ? `?sessionToken=${encodeURIComponent(session)}` : '';
      const { status, body } = await fetchJson<GPlace & GError>(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}${query}`, { headers: headers('id,location') }, { name: 'Google Places' });
      check(status, body, 'Places API (New)');
      if (!body.location) throw new UserError(404, 'not_found', 'Google has no location for that place.');
      return { lat: body.location.latitude, lng: body.location.longitude };
    },

    async describe(location, language) {
      const params = new URLSearchParams({ latlng: `${location.lat},${location.lng}`, language, key });
      const { status, body } = await fetchJson<{ status: string; results?: { place_id: string; formatted_address: string }[] } & GError>(
        `https://maps.googleapis.com/maps/api/geocode/json?${params}`, {}, { name: 'Google Geocoding' });
      if (body.status === 'ZERO_RESULTS') return null;
      check(body.status === 'OK' ? status : 403, body, 'Geocoding API');
      const first = body.results?.[0];
      if (!first) return null;
      const [name, ...rest] = first.formatted_address.split(', ');
      return { id: `google:${first.place_id}`, googlePlaceId: first.place_id, name: name!, detail: rest.join(', '), location };
    },

    async nearby(kind, near, language, vehicle) {
      const type = kind === 'mechanic' && vehicle === 'bike' ? undefined : PLACE_TYPE[kind];
      const circle = { center: { latitude: near.lat, longitude: near.lng }, radius: 30_000 };
      const { status, body } = await fetchJson<{ places?: GPlace[] } & GError>(`https://places.googleapis.com/v1/places:${type ? 'searchNearby' : 'searchText'}`, {
        method: 'POST',
        headers: headers('places.id,places.displayName,places.shortFormattedAddress,places.location'),
        body: JSON.stringify({
          languageCode: language, rankPreference: 'DISTANCE',
          ...(type ? { includedTypes: [type], maxResultCount: 15, locationRestriction: { circle } }
            : { textQuery: kind === 'mechanic' ? 'motorcycle repair' : NEARBY[kind].label, pageSize: 15, locationBias: { circle } }),
        }),
      }, { name: 'Google Places' });
      check(status, body, 'Places API (New)');
      return (body.places ?? []).flatMap((p) => {
        if (!p.location) return [];
        const location = { lat: p.location.latitude, lng: p.location.longitude };
        const name = p.displayName?.text ?? NEARBY[kind].label;
        return [{ id: `google:${p.id}`, googlePlaceId: p.id, name, detail: p.shortFormattedAddress ?? '', location,
          distanceM: distanceM(near, location), specialist: kind === 'hospital' && looksSpecialist(name) }];
      });
    },
  };
}
