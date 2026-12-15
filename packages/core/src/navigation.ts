import { cumulativeDistances, joinPath, locateOnPath, pointAtDistance } from './geo.ts';
import { spokenAhead, spokenContinue, spokenLevel, type Language } from './format.ts';
import type { LevelHint } from './levels.ts';
import type { GpsFix, LatLng, Maneuver, Route } from './types.ts';

export interface NavProgress {
  alongM: number;
  remainingM: number;
  remainingS: number;
  /** Position moved onto the route, for drawing. The real fix when off-route. */
  position: LatLng;
  headingDeg: number;
  next: Maneuver | null;
  nextInM: number;
  /** The maneuver after the next one, when it follows closely. */
  then: Maneuver | null;
  currentRoad: string | null;
  /** A flyover that begins soon: whether to take it or to stay below it. */
  level: { kind: LevelHint['kind']; inM: number } | null;
  offRoute: boolean;
  arrived: boolean;
}

export type NavEvent =
  /** `after` waits for what is being said, instead of replacing it. */
  | { type: 'say'; text: string; after?: boolean }
  | { type: 'deviated' }
  | { type: 'back_on_route' }
  | { type: 'stop'; id: string }
  | { type: 'arrived' };

const OFF_ROUTE_M = 50;
const OFF_ROUTE_FIXES = 3;
const ARRIVAL_M = 30;
/** Passing this close to a stop counts as reaching it. */
const STOP_M = 35;
/** How early a flyover is shown on the sign. */
const LEVEL_SHOWN_M = 450;

/** Follows one route. Give it GPS fixes; it returns progress and things to announce. */
export class NavigationTracker {
  readonly route: Route;
  readonly totalM: number;
  private readonly cumulative: number[];
  private readonly maneuverAt: number[];
  private stops: { id: string; at: number }[];
  private readonly language: Language;
  private lastAlong = 0;
  private lastAt: number | null = null;
  private offCount = 0;
  private offRoute = false;
  private arrived = false;
  private readonly announced = new Set<string>();
  private lastPassed = 0;
  private hints: LevelHint[] = [];

  constructor(route: Route, language: Language) {
    this.route = route;
    this.language = language;
    this.cumulative = cumulativeDistances(route.path);
    this.totalM = this.cumulative.at(-1) ?? 0;
    const along = (pathIndex: number) => this.cumulative[Math.min(pathIndex, this.cumulative.length - 1)] ?? 0;
    this.maneuverAt = route.maneuvers.map((m) => along(m.pathIndex));
    this.stops = route.stops.map((s) => ({ id: s.id, at: along(s.pathIndex) }));
  }

  /** Flyovers on this route. They come from the map and may arrive after the trip has begun. */
  setLevels(hints: LevelHint[]): void { this.hints = hints; }

  update(fix: GpsFix): { progress: NavProgress; events: NavEvent[] } {
    const events: NavEvent[] = [];
    const limit = Math.max(OFF_ROUTE_M, 2 * fix.accuracyM);
    const elapsedS = this.lastAt === null ? 0 : Math.max(0, (fix.at - this.lastAt) / 1000);
    const reach = Math.max(250, (fix.speedMps ?? 15) * elapsedS * 2);

    // Search near the last position first. Search everywhere only when that fails,
    // and then only believe a close match.
    let at = this.lastAt === null ? null
      : locateOnPath(this.route.path, this.cumulative, fix.location, { fromM: this.lastAlong - 100, toM: this.lastAlong + reach });
    if (!at || at.offsetM > limit) {
      const heading = (fix.speedMps ?? 0) > 2 ? fix.headingDeg : null;
      const anywhere = joinPath(this.route.path, this.cumulative, { location: fix.location, headingDeg: heading }, { withinM: at ? 25 : limit, fromM: this.lastAlong })
        ?? locateOnPath(this.route.path, this.cumulative, fix.location);
      if (anywhere && (!at || anywhere.offsetM <= 25)) at = anywhere;
    }
    this.lastAt = fix.at;

    const offNow = !at || at.offsetM > limit;
    if (offNow) {
      this.offCount++;
      if (this.offCount >= OFF_ROUTE_FIXES && !this.offRoute) {
        this.offRoute = true;
        events.push({ type: 'deviated' });
      }
    } else {
      this.offCount = 0;
      if (this.offRoute) {
        this.offRoute = false;
        events.push({ type: 'back_on_route' });
      }
      this.lastAlong = at!.alongM;
    }

    const along = this.lastAlong;
    while (!offNow && this.stops[0] && along >= this.stops[0].at - STOP_M) events.push({ type: 'stop', id: this.stops.shift()!.id });
    const remainingM = Math.max(0, this.totalM - along);
    const nextIndex = this.maneuverAt.findIndex((d, i) => i > 0 && d > along + 5);
    const next = nextIndex === -1 ? null : this.route.maneuvers[nextIndex]!;
    const nextInM = next ? this.maneuverAt[nextIndex]! - along : remainingM;
    const after = nextIndex === -1 ? null : this.route.maneuvers[nextIndex + 1] ?? null;
    const currentIndex = nextIndex === -1 ? this.route.maneuvers.length - 1 : nextIndex - 1;

    if (!this.arrived && !offNow && remainingM <= ARRIVAL_M) {
      this.arrived = true;
      events.push({ type: 'arrived' });
    }
    if (!this.arrived && !this.offRoute && !offNow && next) {
      const text = this.announcement(nextIndex, nextInM, fix.speedMps ?? 10, currentIndex);
      if (text) events.push({ type: 'say', text });
    }
    const hint = offNow ? undefined : this.hints.find((h) => h.alongM > along - 10);
    const level = hint && hint.alongM - along < LEVEL_SHOWN_M ? { kind: hint.kind, inM: Math.max(0, hint.alongM - along) } : null;
    if (level && !this.arrived && level.inM < Math.max(130, (fix.speedMps ?? 10) * 11)) {
      const key = `level:${Math.round(hint!.alongM / 50)}`;
      if (!this.announced.has(key)) {
        this.announced.add(key);
        events.push({ type: 'say', text: spokenLevel(level.kind, this.language), after: true });
      }
    }

    return {
      events,
      progress: {
        alongM: along,
        remainingM,
        remainingS: this.remainingSeconds(along, currentIndex),
        position: offNow || !at ? fix.location : at.point,
        headingDeg: offNow ? fix.headingDeg ?? 0 : pointAtDistance(this.route.path, this.cumulative, along).headingDeg,
        next,
        nextInM,
        then: next && after && next.distanceM < 200 ? after : null,
        level,
        currentRoad: this.route.maneuvers[Math.max(0, currentIndex)]?.road ?? null,
        offRoute: this.offRoute,
        arrived: this.arrived,
      },
    };
  }

  private remainingSeconds(along: number, currentIndex: number): number {
    const i = Math.max(0, currentIndex);
    const current = this.route.maneuvers[i];
    if (!current) return this.totalM ? this.route.durationS * (1 - along / this.totalM) : 0;
    const start = this.maneuverAt[i]!;
    const length = (this.maneuverAt[i + 1] ?? this.totalM) - start;
    const left = length > 0 ? Math.max(0, Math.min(1, 1 - (along - start) / length)) : 0;
    let seconds = current.durationS * left;
    for (let k = i + 1; k < this.route.maneuvers.length; k++) seconds += this.route.maneuvers[k]!.durationS;
    return seconds;
  }

  private announcement(index: number, inM: number, speed: number, currentIndex: number): string | null {
    const maneuver = this.route.maneuvers[index]!;
    if (!maneuver.spoken) return null;
    const nearM = Math.max(90, speed * 8);
    const farM = Math.max(400, speed * 30);
    const once = (stage: string) => {
      const key = `${index}:${stage}`;
      if (this.announced.has(key)) return false;
      this.announced.add(key);
      return true;
    };
    if (inM <= nearM) {
      this.announced.add(`${index}:far`);
      // Reaching a stop or the destination is announced by its own event.
      return maneuver.kind !== 'arrive' && maneuver.kind !== 'stop' && once('near') ? maneuver.spoken : null;
    }
    if (inM <= farM && inM > nearM * 1.4) {
      return once('far') ? spokenAhead(inM, maneuver.spoken, maneuver.kind, this.language) : null;
    }
    // Just passed a turn and the next one is a long way off.
    if (currentIndex > this.lastPassed) {
      this.lastPassed = currentIndex;
      if (inM > Math.max(1000, farM * 1.2)) return spokenContinue(inM, this.language);
    }
    return null;
  }
}

/** A made-up GPS fix part-way along a route. Always marked as simulated. */
export function simulatedFix(route: Route, cumulative: number[], alongM: number, speedMps: number, at: number): GpsFix {
  const { point, headingDeg } = pointAtDistance(route.path, cumulative, alongM);
  return { location: point, accuracyM: 5, headingDeg, speedMps, at, simulated: true };
}
