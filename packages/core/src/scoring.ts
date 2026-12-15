import { incidentPenaltyS, incidentsOnRoute, isRoadblock, type IncidentOnRoute } from './incidents.ts';
import type { Incident, ProviderCapabilities, Route, RoutePreference } from './types.ts';

export interface ScoreSettings {
  /**
   * Share of the traffic delay that an emergency vehicle really suffers. 1 means
   * no advantage over an ordinary car. Lower it only when you have measured it.
   */
  sirenDelayFactor: number;
  now: number;
}

export interface ScoredRoute {
  route: Route;
  incidents: IncidentOnRoute[];
  /** Roadblocks on this route. If there are any, it cannot be used. */
  closures: IncidentOnRoute[];
  usable: boolean;
  /** Emergency cost in seconds, with the parts that make it up. */
  cost: { drivingS: number; incidentsS: number; totalS: number };
  /** Live traffic time divided by free-flow time. Null without live traffic. */
  congestionRatio: number | null;
}

export function scoreRoute(route: Route, incidents: Incident[], settings: ScoreSettings): ScoredRoute {
  const onRoute = incidentsOnRoute(route, incidents);
  const closures = onRoute.filter((i) => isRoadblock(i.incident));
  const free = route.freeFlowS ?? route.durationS;
  const drivingS = free + settings.sirenDelayFactor * (route.durationS - free);
  const incidentsS = onRoute.reduce((sum, i) => sum + incidentPenaltyS(i.incident, settings.now), 0);
  return {
    route,
    incidents: onRoute,
    closures,
    usable: closures.length === 0,
    cost: { drivingS, incidentsS, totalS: drivingS + incidentsS },
    congestionRatio: route.freeFlowS ? route.durationS / route.freeFlowS : null,
  };
}

/** Reason a preference cannot be used, or null when it can. */
export function preferenceBlocker(preference: RoutePreference, capabilities: ProviderCapabilities, emergencyVehicle = true): string | null {
  if (preference === 'emergency_priority' && !emergencyVehicle) return 'It is for ambulances, fire trucks and police.';
  if (preference === 'least_congested' && !capabilities.liveTraffic) {
    return 'Needs live traffic, which this map version does not have.';
  }
  if (preference === 'most_reliable') {
    return 'Needs a history of recorded trips on these roads. There are not enough yet.';
  }
  return null;
}

export function rankRoutes(routes: ScoredRoute[], preference: RoutePreference): ScoredRoute[] {
  const value = (s: ScoredRoute): number => {
    switch (preference) {
      case 'shortest': return s.route.distanceM;
      case 'least_congested': return s.congestionRatio ?? Infinity;
      case 'emergency_priority': return s.cost.totalS;
      case 'fastest':
      case 'most_reliable': return s.route.durationS;
    }
  };
  return [...routes].sort((a, b) =>
    Number(b.usable) - Number(a.usable)
    || value(a) - value(b)
    || a.route.durationS - b.route.durationS);
}

export interface SuggestionSettings { minSavingS: number; minSavingShare: number }
export const DEFAULT_SUGGESTION: SuggestionSettings = { minSavingS: 120, minSavingShare: 0.1 };

/** Decides whether a fresh route is enough better to be worth interrupting the driver. */
export function findBetterRoute(
  remaining: { costS: number; blocked: boolean },
  candidates: ScoredRoute[],
  settings: SuggestionSettings = DEFAULT_SUGGESTION,
): { option: ScoredRoute; savingS: number } | null {
  const best = rankRoutes(candidates, 'emergency_priority')[0];
  if (!best?.usable) return null;
  const savingS = remaining.costS - best.cost.totalS;
  if (remaining.blocked) return { option: best, savingS };
  const enough = savingS >= settings.minSavingS && savingS >= remaining.costS * settings.minSavingShare;
  return enough ? { option: best, savingS } : null;
}

/** Share of one route's length that runs along another. Used to drop near-duplicates. */
export function overlapShare(a: Route, b: Route): number {
  const key = (p: { lat: number; lng: number }) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
  const other = new Set(b.path.map(key));
  const own = new Set(a.path.map(key));
  if (own.size === 0) return 1;
  let shared = 0;
  for (const k of own) if (other.has(k)) shared++;
  return shared / own.size;
}
