import { cumulativeDistances, offsetPoint, type GpsFix, type Incident, type LatLng, type Maneuver, type Route } from '../src/index.ts';

export const START: LatLng = { lat: 16.5, lng: 80.64 };
export const NOW = Date.parse('2026-12-15T06:00:00Z');

/** East 2 km, left, north 1 km, right, east 600 m. One point every 100 m. */
export function lShapedPath(): LatLng[] {
  const path = [START];
  const walk = (bearing: number, meters: number) => {
    for (let d = 0; d < meters; d += 100) path.push(offsetPoint(path.at(-1)!, bearing, 100));
  };
  walk(90, 2000);
  walk(0, 1000);
  walk(90, 600);
  return path;
}

export function makeRoute(over: Partial<Route> = {}): Route {
  const path = over.path ?? lShapedPath();
  const m = (kind: Maneuver['kind'], pathIndex: number, distanceM: number, instruction: string): Maneuver => ({
    kind, pathIndex, distanceM, durationS: distanceM / 10, instruction, spoken: instruction, road: 'NH16', roundaboutExit: null,
  });
  return {
    id: 'r1', provider: 'valhalla', providerRank: 0, isShortestOption: false, path,
    distanceM: cumulativeDistances(path).at(-1)!, durationS: 360, freeFlowS: null, congestion: [],
    maneuvers: [m('depart', 0, 2000, 'Drive east.'), m('left', 20, 1000, 'Turn left onto Station Road.'),
      m('right', 30, 600, 'Turn right onto Ring Road.'), m('arrive', 36, 0, 'You have arrived at your destination.')],
    mainRoads: [], stops: [], hasToll: false, hasFerry: false,
    provenance: { source: 'openstreetmap', asOf: new Date(NOW).toISOString(), freshness: 'typical' },
    ...over,
  };
}

export function makeIncident(over: Partial<Incident> = {}): Incident {
  return {
    id: 'i1', category: 'road_accident', severity: 'high', description: null, location: lShapedPath()[10]!,
    affectedRoad: null, source: 'manual', isSimulated: false, verification: 'verified', resolution: 'active',
    blocksRoad: false, observedAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), ...over,
  };
}

export const fix = (location: LatLng, at: number, over: Partial<GpsFix> = {}): GpsFix =>
  ({ location, at, accuracyM: 8, headingDeg: 90, speedMps: 14, simulated: false, ...over });
