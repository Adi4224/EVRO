import { bearingDeg, decodePolyline, ROAD_CLASSES, VEHICLES, type LatLng, type MatchedPart, type RoadClass, type RoadStretch, type VehicleKind } from '@evro/core';
import { roadName, turnsFor } from './providers/valhalla.ts';
import { fetchJson, UserError } from './upstream.ts';

/** Finds the roads under a recorded ride, with the crossings and signals on them. */
export type Matcher = (part: LatLng[], vehicle: VehicleKind) => Promise<MatchedPart>;

interface VEdge {
  way_id: number; names?: string[]; road_class: string; length: number; speed: number; speed_limit?: number | string;
  bridge?: boolean; lane_count?: number; density?: number; traffic_signal?: boolean;
  begin_shape_index: number; end_shape_index: number; begin_heading?: number; end_heading?: number;
  source_percent_along?: number; target_percent_along?: number;
  end_node?: { traffic_signal?: boolean; intersecting_edges?: { begin_heading: number; road_class: string; driveability: string }[] };
}
interface VMatch {
  shape?: string; edges?: VEdge[];
  matched_points?: { type: string; edge_index?: number; distance_along_edge?: number; begin_route_discontinuity?: boolean; end_route_discontinuity?: boolean }[];
  error_code?: number;
}

const ATTRIBUTES = [
  'edge.way_id', 'edge.names', 'edge.road_class', 'edge.length', 'edge.speed', 'edge.speed_limit', 'edge.bridge', 'edge.lane_count', 'edge.density', 'edge.traffic_signal',
  'edge.begin_shape_index', 'edge.end_shape_index', 'edge.begin_heading', 'edge.end_heading', 'node.traffic_signal',
  'node.intersecting_edge.begin_heading', 'node.intersecting_edge.road_class', 'node.intersecting_edge.driveability',
  'matched.type', 'matched.edge_index', 'matched.distance_along_edge', 'matched.begin_route_discontinuity', 'matched.end_route_discontinuity', 'shape',
];
/** Nothing near these positions is a road. */
const NO_MATCH = [171, 442, 443, 444];
const PROPER = new Set<string>(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

const between = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * What can stop a vehicle at the end of this stretch. Few signals here are on the
 * map, so any crossing with a proper road counts. A lane that only joins or leaves
 * at a narrow angle does not, and neither does anything on a flyover.
 */
function junctionAt(edge: VEdge, headingDeg: number): RoadStretch['junction'] {
  if (edge.traffic_signal || edge.end_node?.traffic_signal) return 'signal';
  if (edge.bridge) return null;
  const crosses = edge.end_node?.intersecting_edges?.some((e) => {
    const turn = between(e.begin_heading, headingDeg);
    return PROPER.has(e.road_class) && e.driveability !== 'none' && turn > 35 && turn < 145;
  });
  return crosses ? 'crossing' : null;
}

export function readMatch(body: VMatch): MatchedPart {
  const edges = body.edges ?? [];
  const shape = body.shape ? decodePolyline(body.shape, 6) : [];
  const points = body.matched_points ?? [];
  // Where the trace jumps from one road to another, neither stretch was driven to its end.
  const broken = new Set(points.filter((p) => p.begin_route_discontinuity || p.end_route_discontinuity).map((p) => p.edge_index));
  const pieces: RoadStretch[] = [];
  const shares: { from: number; to: number }[] = [];
  let alongM = 0;
  for (const [i, e] of edges.entries()) {
    const [from, to] = [shape[e.begin_shape_index], shape[e.end_shape_index]];
    const share = { from: e.source_percent_along ?? 0, to: e.target_percent_along ?? 1 };
    shares.push(share);
    const lengthM = e.length * 1000;
    const before = shape[e.end_shape_index - 1];
    const roadClass = (ROAD_CLASSES as readonly string[]).includes(e.road_class) ? e.road_class as RoadClass : 'service_other';
    pieces.push({
      wayId: e.way_id, name: roadName(e.names), roadClass, from: from ?? shape[0]!, to: to ?? shape.at(-1)!, fromM: alongM, toM: alongM + lengthM,
      typicalKmh: e.speed, limitKmh: typeof e.speed_limit === 'number' && e.speed_limit > 0 ? e.speed_limit : null,
      raised: e.bridge ?? false, lanes: e.lane_count ?? 1, density: e.density ?? 0,
      junction: junctionAt(e, e.end_heading ?? (before && to ? bearingDeg(before, to) : 0)),
      whole: share.from === 0 && share.to === 1 && !broken.has(i),
    });
    alongM += lengthM;
  }
  return {
    pieces,
    along: points.map((p) => {
      const [piece, share] = [pieces[p.edge_index ?? -1], shares[p.edge_index ?? -1]];
      if (p.type === 'unmatched' || !piece || !share || p.distance_along_edge === undefined) return null;
      const part = (p.distance_along_edge - share.from) / Math.max(1e-6, share.to - share.from);
      return piece.fromM + (piece.toM - piece.fromM) * Math.min(1, Math.max(0, part));
    }),
  };
}

export function createMatcher(baseUrl: string): Matcher {
  const turn = turnsFor(baseUrl);
  return async (part, vehicle) => {
    await turn();
    const { status, body } = await fetchJson<VMatch>(`${baseUrl}/trace_attributes`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        shape: part.map((p) => ({ lat: p.lat, lon: p.lng })), shape_match: 'map_snap',
        // A ride may have used a road that the rules for its vehicle leave out, so only two and four wheels are told apart.
        costing: VEHICLES[vehicle].wheels === 2 ? 'motorcycle' : 'auto',
        trace_options: { search_radius: 35, gps_accuracy: 10 },
        filters: { action: 'include', attributes: ATTRIBUTES },
      }),
    }, { name: 'The routing service', timeoutMs: 30_000 });
    if (status === 200 && body.edges) return readMatch(body);
    if (body.error_code && NO_MATCH.includes(body.error_code)) return { pieces: [], along: part.map(() => null) };
    throw new UserError(502, 'upstream', 'The roads under this ride could not be looked up. It will be tried again later.');
  };
}
