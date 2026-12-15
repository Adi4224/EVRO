import { bearingDeg } from './geo.ts';
import type { Maneuver, Route } from './types.ts';

const turnRoundStep = (first: Maneuver): Maneuver => ({ ...first, kind: 'uturn_right', instruction: 'Turn round.', spoken: first.spoken === null ? null : 'Turn round.' });

/** Says "Turn round" first when a route starts against the direction the vehicle is facing. */
export function facing(route: Route, headingDeg: number | null): Route {
  const [first, ...rest] = route.maneuvers;
  if (headingDeg === null || !first || route.path.length < 2) return route;
  const turn = Math.abs(((bearingDeg(route.path[0]!, route.path[1]!) - headingDeg + 540) % 360) - 180);
  return turn > 120 ? { ...route, maneuvers: [turnRoundStep(first), ...rest] } : route;
}

/**
 * Going back along the road just driven, then on by another route. Used when a
 * road is blocked and there is no junction left before the block.
 */
export function turnRoundFirst(back: Route, onward: Route): Route {
  const shift = back.path.length - 1;
  const returning = back.maneuvers.filter((m) => m.kind !== 'arrive');
  const [first, ...rest] = returning;
  return {
    ...onward,
    id: `${onward.id}-back`,
    path: [...back.path, ...onward.path.slice(1)],
    distanceM: back.distanceM + onward.distanceM,
    durationS: back.durationS + onward.durationS,
    freeFlowS: back.freeFlowS !== null && onward.freeFlowS !== null ? back.freeFlowS + onward.freeFlowS : null,
    congestion: [...back.congestion, ...onward.congestion.map((c) => ({ ...c, fromIndex: c.fromIndex + shift, toIndex: c.toIndex + shift }))],
    stops: onward.stops.map((s) => ({ ...s, pathIndex: s.pathIndex + shift })),
    maneuvers: [
      ...(first ? [turnRoundStep(first)] : []),
      ...rest,
      ...onward.maneuvers.map((m, i) => ({ ...m, ...(i === 0 && m.kind === 'depart' && { kind: 'straight' as const }), pathIndex: m.pathIndex + shift })),
    ],
  };
}

/** Shorter stretches than this do not tell a driver which way a route goes. */
const TELLING_M = 400;

/** The road that tells a route apart from others. Its main road when they share every road. */
export function tellingRoad(route: Route, others: Route[] = []): string | null {
  const shared = new Set(others.filter((o) => o !== route).flatMap((o) => o.maneuvers.map((m) => m.road)));
  const own = new Map<string, number>();
  for (const m of route.maneuvers) {
    if (m.road && !shared.has(m.road) && !/^service (road|lane)$/i.test(m.road)) own.set(m.road, (own.get(m.road) ?? 0) + m.distanceM);
  }
  const best = [...own].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= TELLING_M ? best[0] : route.mainRoads[0]?.name ?? null;
}
