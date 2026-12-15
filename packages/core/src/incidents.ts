import { cumulativeDistances, locateOnPath } from './geo.ts';
import type { Incident, IncidentCategory, Route, Severity } from './types.ts';

export const CATEGORY_LABEL: Record<IncidentCategory, string> = {
  traffic_congestion: 'Traffic congestion',
  road_accident: 'Road accident',
  road_closure: 'Road closure',
  construction: 'Construction',
  flooding: 'Flooding',
  fallen_object: 'Fallen object',
  vehicle_obstruction: 'Vehicle obstruction',
  other: 'Other emergency',
};

export const isOpen = (i: Incident) =>
  (i.resolution === 'active' || i.resolution === 'clearing') && i.verification !== 'rejected';

/** Someone has reported that nothing can pass here. Routes avoid it straight away. */
export const isRoadblock = (i: Incident) => isOpen(i) && i.blocksRoad;

/** Kinds of report that close the road unless the person says otherwise. */
export const usuallyBlocks = (category: IncidentCategory) => category === 'road_closure';

/** How long a report counts when nobody closes it, in hours. The database uses the same times. */
export const REPORT_LASTS_H: Record<IncidentCategory, number> = {
  traffic_congestion: 2, vehicle_obstruction: 4, road_accident: 6, flooding: 48, road_closure: 72, construction: 720, fallen_object: 12, other: 12,
};

export interface IncidentOnRoute {
  incident: Incident;
  /** Distance from the start of the route to the incident. */
  alongM: number;
}

/** GPS reports are rarely exactly on the road, so this allows some distance. */
const MATCH_RADIUS_M = 45;
/** A roadblock is placed on its road, so a side street just before it stays open. The database closes 10 m around it. */
const ROADBLOCK_RADIUS_M = 12;

export function incidentsOnRoute(route: Route, incidents: Incident[], fromM = 0): IncidentOnRoute[] {
  if (route.path.length < 2) return [];
  const cumulative = cumulativeDistances(route.path);
  const found: IncidentOnRoute[] = [];
  for (const incident of incidents) {
    if (!isOpen(incident)) continue;
    // Only the part ahead counts: a trip with stops may use the same road twice.
    const at = locateOnPath(route.path, cumulative, incident.location, { fromM, toM: Infinity });
    if (at && at.offsetM <= (incident.blocksRoad ? ROADBLOCK_RADIUS_M : MATCH_RADIUS_M) && at.alongM >= fromM) found.push({ incident, alongM: at.alongM });
  }
  return found.sort((a, b) => a.alongM - b.alongM);
}

/** Expected delay in seconds. Starting values: replace them with measured ones. */
const SEVERITY_PENALTY_S: Record<Severity, number> = { low: 45, moderate: 150, high: 420, critical: 900 };

/** How much to believe a report. Starting values: replace them with measured ones. */
const CONFIDENCE = { unverified: 0.4, corroborated: 0.75, verified: 1, rejected: 0 } as const;

/** Belief in a report falls to about a third after this long without an update. */
const DECAY_MINUTES: Record<IncidentCategory, number> = {
  traffic_congestion: 30,
  road_accident: 90,
  vehicle_obstruction: 60,
  fallen_object: 120,
  flooding: 480,
  road_closure: 720,
  construction: 4320,
  other: 120,
};

export function incidentPenaltyS(incident: Incident, now: number): number {
  const ageMin = Math.max(0, (now - Date.parse(incident.updatedAt)) / 60_000);
  return SEVERITY_PENALTY_S[incident.severity]
    * CONFIDENCE[incident.verification]
    * Math.exp(-ageMin / DECAY_MINUTES[incident.category]);
}
