import {
  bearingDeg, CATEGORY_LABEL, cumulativeDistances, distanceM, facing, findBetterRoute, formatClock, formatDistance, formatDuration, incidentPenaltyS,
  incidentsOnRoute, isRoadblock, joinPath, locateOnPath, NavigationTracker, offsetPoint, overlapShare, pointAtDistance, scoreRoute, simulatedFix, spokenDistance, tellingRoad, turnRoundFirst,
  type GpsFix, type Incident, type LatLng, type Route, type ScoredRoute,
} from '@evro/core';
import { raisedOn, tilesAlong, wantLevels } from '../map/levels.ts';
import { currentIncidents, get, notify, rankedRoutes, selectedRoute, set, useApp, type NavState, type Suggestion } from '../state.ts';
import { api, ApiError } from './api.ts';
import { locate, onFix } from './location.ts';
import { native, recorder } from './native.ts';
import { measure } from './speed.ts';
import { noteEvent, noteOffer } from './rides.ts';
import { calculateRoutes, isDifferent, setStopFromMap, stopCalculating, viaAhead } from './routing.ts';
import { forget, remember } from './undo.ts';
import { speak } from './voice.ts';

/** Runs a trip: progress, spoken directions, deviation, and better-route suggestions. */

const REFRESH_MS = 180_000;
const SUGGEST_PAUSE_MS = 180_000;
const SHARE_POSITION_MS = 3000;
export const SIMULATION_TICK_MS = 500;

let tracker: NavigationTracker | null = null;
let cleanups: (() => void)[] = [];
let lastFix: GpsFix | null = null;
let drivenM = 0;
let lastShared = 0;
let lastSuggested = 0;
let announcedIncidents = new Set<string>();
let checking = false;
/** Further than this from a route's line, the vehicle has passed the place to turn off. */
const PASSED_M = 35;
/** A roadblock was reported while another check was running. */
let closureWaiting = false;

const patch = (nav: Partial<NavState>) => set((s) => (s.nav ? { nav: { ...s.nav, ...nav } } : {}));
const record = (kind: string, details: Record<string, unknown> = {}, incidentId: string | null = null) => {
  const nav = get().nav;
  // Losing a log entry must never disturb driving.
  if (!nav) return;
  if (!nav.simulated) noteEvent(kind, details);
  void api.sessionEvent(nav.sessionId, { kind, location: nav.progress?.position ?? null, incidentId, details }).catch(() => undefined);
};

const placeSource = () => (get().config?.profile === 'google' ? 'google' as const : 'openstreetmap' as const);
const scoring = () => ({ sirenDelayFactor: 1, now: Date.now() });

/** Throws a readable error when navigation cannot start. */
export async function startNavigation(): Promise<void> {
  const s = get();
  if (s.nav) return;
  const chosen = selectedRoute(s);
  if (!chosen || !s.origin || !s.destination) throw new Error('Choose a start and a destination first.');
  if (!chosen.usable) throw new Error('There is a roadblock on this route. Choose another route.');
  const simulated = s.practice;

  if (!simulated) {
    const fix = await locate();
    const away = distanceM(fix.location, chosen.route.path[0]!);
    if (away > Math.max(150, 2 * fix.accuracyM)) {
      setStopFromMap('origin', fix.location, 'gps');
      throw new Error(`You are ${formatDistance(away)} from the start of that route, so routes now begin at your position. Check them, then start.`);
    }
  }

  const sessionId = crypto.randomUUID();
  drivenM = 0;
  lastFix = null;
  lastShared = lastSuggested = 0;
  announcedIncidents = new Set();
  stopCalculating();
  forget();
  set({
    layersOpen: false, pick: null, sheet: 'low',
    nav: { sessionId, route: chosen.route, original: chosen.route, progress: null, startedAt: Date.now(), simulated, speedFactor: 1, following: true, suggestion: null, arrived: false },
  });
  follow(chosen.route);
  if (!simulated) noteOffer('start', rankedRoutes(s).slice(0, 6).map(({ route }) => ({ route, following: route === chosen.route })));

  void api.startSession({
    id: sessionId, preference: s.preference, simulated, origin: s.origin.location, destination: s.destination.location,
    destinationPlaceId: s.destination.googlePlaceId ?? null,
    // Google names may not be stored, so only our own data keeps its label.
    destinationLabel: chosen.route.provenance.source === 'google' ? null : s.destination.name.slice(0, 200),
    options: chosen.route.provenance.source === 'google' ? [] : rankedRoutes(s).slice(0, 6).map((r, rank) => ({
      rank, path: r.route.path, distanceM: r.route.distanceM, durationS: r.route.durationS, score: r.cost,
    })),
  }).then(() => record('started')).catch(() => notify('This trip could not be recorded. Navigation is not affected.', 'problem'));

  if (simulated) cleanups.push(simulate());
  else {
    cleanups.push(onFix(handleFix));
    const fix = get().gps.fix;
    if (fix) handleFix(fix);
  }
  if (s.config?.capabilities.liveTraffic) {
    const timer = setInterval(() => { if (!document.hidden) void checkForBetterRoute('refresh'); }, REFRESH_MS);
    cleanups.push(() => clearInterval(timer));
  }
  cleanups.push(keepScreenOn());
}

export function stopNavigation(): void {
  const nav = get().nav;
  if (!nav) return;
  if (!nav.arrived) record('cancelled');
  void api.endSession(nav.sessionId, { status: nav.arrived ? 'arrived' : 'cancelled', distanceM: drivenM, durationS: (Date.now() - nav.startedAt) / 1000 }).catch(() => undefined);
  cleanups.forEach((f) => f());
  cleanups = [];
  tracker = null;
  forget();
  const changed = nav.route !== nav.original;
  set((s) => ({ nav: null, sheet: 'mid', via: s.via.map((v) => ({ ...v, done: false })) }));
  // Routes found on the way begin in the middle of the trip, so plan again from the start.
  if (changed && !nav.arrived) void calculateRoutes().catch(() => undefined);
}

function follow(route: Route): void {
  tracker = new NavigationTracker(route, get().language);
  tracker.setLevels(raisedOn(route).hints);
  patch({ route, suggestion: null });
}
// Heights of roads may arrive after the trip has begun.
useApp.subscribe((s, before) => { if (s.levels !== before.levels && s.nav) tracker?.setLevels(raisedOn(s.nav.route).hints); });

function handleFix(fix: GpsFix): void {
  if (!tracker || !get().nav) return;
  if (lastFix && fix.accuracyM < 60) drivenM += distanceM(lastFix.location, fix.location);
  lastFix = fix;
  const { progress, events } = tracker.update(fix);
  patch({ progress });
  measure(fix);

  if (Date.now() - lastShared > SHARE_POSITION_MS) {
    lastShared = Date.now();
    if (get().nav!.route.provenance.source === 'openstreetmap') wantLevels(tilesAlong(tracker.route.path, progress.alongM, progress.alongM + 8000));
    void api.position({
      sessionId: get().nav!.sessionId, location: fix.location, accuracyM: fix.accuracyM, headingDeg: fix.headingDeg,
      speedMps: fix.speedMps, at: new Date().toISOString(), simulated: fix.simulated,
    }).catch(() => undefined);
  }

  // A turn that is due now is said first, and a passed stop after it.
  for (const event of events.sort((a, b) => Number(b.type === 'say') - Number(a.type === 'say'))) {
    if (event.type === 'stop') passStop(event.id, events.some((e) => e.type === 'say'));
    if (event.type === 'say') speak(event.text, [get().nav!.route.provenance.source], undefined, { queue: event.after });
    if (event.type === 'arrived') {
      patch({ arrived: true, suggestion: null });
      record('arrived');
      speak('You have arrived.', ['app'], 'en-IN');
    }
    if (event.type === 'back_on_route' && get().nav!.suggestion?.reason === 'off_route') patch({ suggestion: null });
    if (event.type === 'deviated') {
      record('deviated');
      patch({ suggestion: { reason: 'off_route', title: 'You have left the route', detail: 'Finding a new route from here.', options: [] } });
      void recalculate().then(() => speak('You left the route. Here is a new one.', ['app'], 'en-IN'))
        .catch((e: Error) => { if (get().nav?.progress?.offRoute) patch({ suggestion: { reason: 'off_route', title: 'You have left the route', detail: e.message, options: [] } }); });
    }
  }
  if (!progress.arrived) announceIncidents(progress.alongM);
  dropPassedOptions(progress.position);
}

/** Offered routes whose turning is behind the vehicle are no longer a choice. Ways around a block are then looked for again. */
function dropPassedOptions(position: LatLng): void {
  const suggestion = get().nav?.suggestion;
  if (!suggestion?.options.length || checking) return;
  const open = suggestion.options.filter(({ route }) => {
    const at = locateOnPath(route.path, cumulativeDistances(route.path), position);
    // Turning back is possible at many places, so that offer stays good for longer.
    return !at || at.offsetM <= (turnsRound(route) ? 150 : PASSED_M);
  });
  if (open.length === suggestion.options.length) return;
  if (suggestion.reason === 'closure' && open.length === 0) void checkForBetterRoute('closure');
  else patch({ suggestion: open.length ? suggestionOf(suggestion.reason, open) : null });
}

function passStop(id: string, later: boolean): void {
  const stop = get().via.find((v) => v.id === id);
  if (!stop || stop.done) return;
  set((s) => ({ via: s.via.map((v) => (v.id === id ? { ...v, done: true } : v)) }));
  record('stop_reached', { name: placeSource() === 'google' ? null : stop.name });
  const next = get().via.find((v) => !v.done)?.name ?? get().destination?.name;
  const text = `${stop.area ? 'Passing' : 'You have reached'} ${stop.name}.${next ? ` Next, ${next}.` : ''}`;
  notify(text);
  speak(text, [placeSource()], 'en-IN', { queue: later });
}

function announceIncidents(alongM: number): void {
  const nav = get().nav!;
  for (const { incident, alongM: at } of incidentsOnRoute(nav.route, currentIncidents(get()), alongM)) {
    const ahead = at - alongM;
    if (ahead > 1500 || announcedIncidents.has(incident.id)) continue;
    announcedIncidents.add(incident.id);
    speak(`${CATEGORY_LABEL[incident.category]} reported ahead, in ${spokenDistance(ahead, 'en-IN')}.`, ['report'], 'en-IN');
  }
}

// ---------------------------------------------------------------- Other routes during a trip

/** The part of the current route still to drive. */
function ahead(nav: NavState): Route {
  const along = nav.progress?.alongM ?? 0;
  const from = Math.max(0, cumulativeDistances(nav.route.path).findIndex((d) => d >= along) - 1);
  return { ...nav.route, path: nav.route.path.slice(from) };
}

/** A place on the route ahead of the vehicle. */
export function pointAhead(meters: number): LatLng | null {
  const nav = get().nav;
  if (!nav?.progress) return null;
  const total = cumulativeDistances(nav.route.path);
  return pointAtDistance(nav.route.path, total, Math.min(total.at(-1)!, nav.progress.alongM + meters)).point;
}

const fromHere = (nav: NavState) => ({
  origin: lastFix?.location ?? nav.progress!.position, via: viaAhead(), destination: get().destination!.location,
  headingDeg: nav.progress!.offRoute ? lastFix?.headingDeg ?? null : nav.progress!.headingDeg,
});

/** Usable routes from here that follow other roads, best first. */
async function otherRoutes(nav: NavState): Promise<ScoredRoute[]> {
  const rest = ahead(nav);
  const usable = (routes: Route[]) => routes.filter((r) => isDifferent(r, rest)).map((r) => scoreRoute(r, currentIncidents(get()), scoring())).filter((r) => r.usable)
    .sort((a, b) => a.cost.totalS - b.cost.totalS);
  const found = usable((await api.routes(fromHere(nav))).routes);
  if (found.length || !get().config?.capabilities.excludeAreas) return found;
  // The service sees only one sensible way. Ask for one that leaves out a stretch of it.
  const left = nav.progress!.remainingM;
  const away = [0.25, 0.55].map((share) => pointAhead(Math.max(400, left * share))!);
  for (const point of away) {
    const different = usable((await api.routes({ ...fromHere(nav), awayFrom: [point] }).catch(() => ({ routes: [] as Route[] }))).routes);
    if (different.length) return different;
  }
  return [];
}

/** One open route from the routing service, or null when there is none. Other failures are passed on. */
async function openRoute(from: Pick<ReturnType<typeof fromHere>, 'origin' | 'via' | 'destination' | 'headingDeg'>, awayFrom: LatLng[] = []): Promise<Route | null> {
  try {
    const { routes } = await api.routes({ ...from, awayFrom, quick: true, mustAvoid: true });
    return routes.find((r) => scoreRoute(r, currentIncidents(get()), scoring()).usable) ?? null;
  } catch (error) {
    if (error instanceof ApiError && ['no_route', 'no_road'].includes(error.code)) return null;
    throw error;
  }
}

interface WayRound { back: Route | null; onward: Route; origin: LatLng }
const whole = (way: WayRound) => (way.back ? turnRoundFirst(way.back, way.onward) : way.onward);

/**
 * A way around a block ahead. With no junction left before it, this goes back
 * to the last one first. Every part comes from the routing service.
 */
async function wayRound(nav: NavState): Promise<WayRound | null> {
  const here = fromHere(nav);
  const direct = await openRoute(here);
  if (direct) return { back: null, onward: direct, origin: here.origin };
  const turned = here.headingDeg === null ? null : await openRoute({ ...here, headingDeg: null });
  if (turned) return { back: null, onward: facing(turned, here.headingDeg), origin: here.origin };

  // The vehicle stands on the closed stretch itself, so start from the junction behind it.
  const { position } = nav.progress!;
  const heading = here.headingDeg ?? nav.progress!.headingDeg;
  const { junctions } = await api.junctions(position);
  for (const origin of junctions) {
    if (Math.abs(((bearingDeg(position, origin) - heading + 540) % 360) - 180) < 90) continue;
    const onward = await openRoute({ ...here, origin, headingDeg: null });
    if (!onward) continue;
    const back = (await api.routes({ origin: position, via: [], destination: origin, quick: true })).routes[0];
    // On a one-way road there is no way back, and the service then leads through the block.
    if (back && back.distanceM < 2 * distanceM(position, origin) + 100 && scoreRoute(back, currentIncidents(get()), scoring()).usable) return { back, onward, origin };
  }
  return null;
}

/** Offers ways around a roadblock: the first as soon as it is known, a second one when there is one. */
async function suggestWayRound(nav: NavState): Promise<void> {
  const say = (detail: string) => patch({ suggestion: { reason: 'closure', title: 'Road blocked ahead', detail, options: [] } });
  // When the last offer was passed by, the new one replaces it without a word in between.
  const again = nav.suggestion?.reason === 'closure' && nav.suggestion.options.length > 0;
  const current = () => { const now = get().nav; return now?.sessionId === nav.sessionId && now.route.id === nav.route.id && now.suggestion?.reason === 'closure'; };
  if (!again) say('Finding ways around it.');
  try {
    const first = await wayRound(nav);
    if (!current()) return;
    if (!first) {
      say(again ? 'The turning for the other route is behind you, and no other way was found.' : 'No way around it was found on the map.');
      return speak('The road ahead is blocked, and no way around it was found.', ['report'], 'en-IN');
    }
    lastSuggested = Date.now();
    const best = scoreRoute(whole(first), currentIncidents(get()), scoring());
    offer('closure', withDifference(nav, [best]));
    const { path, distanceM: length } = first.onward;
    const middle = pointAtDistance(path, cumulativeDistances(path), Math.min(length * 0.4, 4000)).point;
    const other = await openRoute({ ...fromHere(nav), origin: first.origin, headingDeg: null }, [middle]).catch(() => null);
    const options = [best, ...(other && isDifferent(other, first.onward) ? [scoreRoute(whole({ ...first, onward: other }), currentIncidents(get()), scoring())] : [])];
    record('alternative_suggested', { why: 'closure', options: options.length });
    // The choice may be made already. The first option keeps its number.
    if (options.length > 1 && current()) {
      noteChoice('closure', withDifference(nav, options));
      patch({ suggestion: suggestionOf('closure', withDifference(nav, options)) });
    }
  } catch (error) {
    if (current()) say(`New routes could not be calculated. ${error instanceof Error ? error.message : ''}`);
  }
}

const withDifference = (nav: NavState, routes: ScoredRoute[]): Suggestion['options'] =>
  routes.slice(0, 3).map(({ route }) => ({ route, differenceS: route.durationS - (get().nav?.progress ?? nav.progress!).remainingS }));

export const differenceText = (seconds: number) => (Math.abs(seconds) < 45 ? 'about the same time' : `${formatDuration(Math.abs(seconds))} ${seconds > 0 ? 'longer' : 'quicker'}`);
export const turnsRound = (route: Route) => route.maneuvers[0]?.kind === 'uturn_right';
/** "via NH 16", naming a road the other routes do not use where there is one. */
export const viaRoad = (route: Route, others: Route[] = []) => { const road = tellingRoad(route, others); return road ? `via ${road}` : 'on local roads'; };
/** The routes a suggested one has to be told apart from. */
export const otherChoices = (nav: NavState) => [nav.route, ...(nav.suggestion?.options ?? []).map((o) => o.route)];

/** Called when an incident appears or changes. */
export function incidentChanged(incident: Incident): void {
  const nav = get().nav;
  if (!nav?.progress || nav.arrived) return;
  const affects = incidentsOnRoute(nav.route, [incident], nav.progress.alongM).length > 0;
  if (affects) {
    if (isRoadblock(incident)) announcedIncidents.add(incident.id); // The suggestion says it.
    void checkForBetterRoute(isRoadblock(incident) ? 'closure' : 'incident');
  } else if (nav.suggestion?.reason === 'closure' && !incidentsOnRoute(nav.route, currentIncidents(get()), nav.progress.alongM).some((i) => isRoadblock(i.incident))) patch({ suggestion: null });
}

/** Compares the rest of this route with fresh ones. Suggests; never switches by itself. */
export async function checkForBetterRoute(why: 'refresh' | 'incident' | 'closure'): Promise<void> {
  const nav = get().nav;
  if (!nav?.progress || !get().destination || nav.suggestion?.reason === 'off_route') return;
  if (checking) { closureWaiting ||= why === 'closure'; return; }
  if (why !== 'closure' && Date.now() - lastSuggested < SUGGEST_PAUSE_MS) return;
  checking = true;
  try {
    if (why === 'closure') await suggestWayRound(nav);
    else await suggestFaster(nav, why);
  } catch { /* Nobody asked for this check, so a failure is not worth a message. */ } finally {
    checking = false;
    if (closureWaiting) {
      closureWaiting = false;
      void checkForBetterRoute('closure');
    }
  }
}

async function suggestFaster(nav: NavState, why: 'refresh' | 'incident'): Promise<void> {
  const { routes } = await api.routes(fromHere(nav));
  const now = get().nav;
  if (!now?.progress || now.sessionId !== nav.sessionId || now.route.id !== nav.route.id || now.suggestion) return;
  const incidents = currentIncidents(get());
  const coming = incidentsOnRoute(now.route, incidents, now.progress.alongM);
  const sameRoad = routes.find((r) => overlapShare(r, ahead(now)) > 0.9);
  if (sameRoad && now.route.provenance.freshness === 'live') {
    // Same roads, fresher traffic: take the new times without asking.
    const change = sameRoad.durationS - now.progress.remainingS;
    set((s) => ({ routes: [sameRoad, ...s.routes.filter((r) => r.id !== now.route.id)], selectedId: sameRoad.id }));
    follow(sameRoad);
    if (Math.abs(change) >= 120) notify(`Arrival time changed to ${formatClock(new Date(Date.now() + sameRoad.durationS * 1000))}.`);
  }
  const candidates = routes.filter((r) => r !== sameRoad).map((r) => scoreRoute(r, incidents, scoring())).filter((r) => r.usable).sort((a, b) => a.cost.totalS - b.cost.totalS);
  const costS = now.progress.remainingS + coming.reduce((sum, i) => sum + incidentPenaltyS(i.incident, Date.now()), 0);
  const better = findBetterRoute({ costS, blocked: false }, candidates)?.option;
  if (!better) return;
  lastSuggested = Date.now();
  record('alternative_suggested', { why, options: 1 });
  offer('faster', withDifference(now, [better]));
}

const suggestionOf = (reason: Suggestion['reason'], options: Suggestion['options']): Suggestion => ({
  reason, options,
  title: reason === 'closure' ? 'Road blocked ahead' : reason === 'faster' ? 'A better route is available' : 'Other routes from here',
  detail: options.length > 1 ? 'Choose one, or say its number.' : 'Choose it, or say yes.',
});

/** The route being followed is kept with the suggested ones, with the time it still needs. */
function noteChoice(why: 'closure' | 'faster' | 'asked', options: Suggestion['options']): void {
  const nav = get().nav;
  if (!nav?.progress || nav.simulated) return;
  const now = { ...nav.route, distanceM: nav.progress.remainingM, durationS: nav.progress.remainingS };
  noteOffer(why, [{ route: now, following: true }, ...options.map(({ route }) => ({ route, following: false }))]);
}

function offer(reason: 'closure' | 'faster' | 'asked', options: Suggestion['options']): void {
  noteChoice(reason, options);
  const best = options[0]!;
  const several = options.length > 1;
  patch({ suggestion: suggestionOf(reason, options) });
  const choice = `${several ? `There are ${options.length} other routes. The quickest goes` : 'Another route goes'} ${turnsRound(best.route) ? 'back the way you came, then ' : ''}${viaRoad(best.route, otherChoices(get().nav!))}, ${differenceText(best.differenceS)}.`;
  speak(`${reason === 'closure' ? 'The road ahead is blocked. ' : reason === 'faster' ? 'An incident is reported on your route. ' : ''}${choice} Say yes to take it${several ? ', or say a number' : ''}.`, ['report', best.route.provenance.source], 'en-IN', { answer: true });
}

/** Shows the other routes from here. Returns how many there are. */
export async function offerOtherRoutes(): Promise<number> {
  const nav = get().nav;
  if (!nav?.progress) return 0;
  const found = await otherRoutes(nav);
  if (found.length && get().nav?.sessionId === nav.sessionId) offer('asked', withDifference(nav, found));
  return found.length;
}

/** Takes one of the suggested routes. Counted from 0, best first. */
export async function acceptSuggestion(index = 0): Promise<Route | null> {
  const nav = get().nav;
  const suggestion = nav?.suggestion;
  if (!nav || !suggestion) return null;
  if (suggestion.options.length === 0) {
    await recalculate();
    return get().nav?.route ?? null;
  }
  const choice = suggestion.options[index];
  if (!choice) throw new Error(`There ${suggestion.options.length === 1 ? 'is only 1 route' : `are only ${suggestion.options.length} routes`} to choose from.`);
  record('alternative_accepted');
  const at = nav.progress && locateOnPath(choice.route.path, cumulativeDistances(choice.route.path), nav.progress.position);
  // The vehicle kept moving. If it has passed the place to turn off, ask again from here.
  if (at && at.offsetM > PASSED_M) await recalculate();
  else switchTo(choice.route);
  return get().nav?.route ?? null;
}

export function declineSuggestion(): void {
  if (!get().nav?.suggestion) return;
  record('alternative_declined');
  patch({ suggestion: null });
}

/** Changes the route in the middle of a trip. Returns the new route and how much longer it takes. */
export async function changeRoute(choice: { option?: number | 'recommended' | 'next' | 'original' | 'fastest' | 'shortest'; via?: string }): Promise<{ route: Route; differenceS: number; before: Route } | string> {
  const nav = get().nav;
  if (!nav?.progress) throw new Error('Waiting for your position. Try again in a moment.');
  const before = nav.progress.remainingS;
  const take = (route: Route) => { switchTo(route); return { route, differenceS: route.durationS - before, before: nav.route }; };

  if (choice.option === 'original') {
    if (nav.route === nav.original) return 'You are already on the original route.';
    const path = nav.original.path;
    const total = cumulativeDistances(path);
    const at = locateOnPath(path, total, nav.progress.position)!;
    if (at.offsetM < 40) { switchTo(nav.original); return { route: nav.original, differenceS: 0, before: nav.route }; }
    // Join it a little further on, then let the rest follow.
    const join = pointAtDistance(path, total, Math.min(total.at(-1)!, at.alongM + 1200)).point;
    const here = fromHere(nav);
    const { routes } = await api.routes({ ...here, via: [{ id: 'rejoin', name: 'the original route', location: join, area: true }, ...here.via], quick: true });
    return take(routes[0]!);
  }

  const waiting = nav.suggestion?.options ?? [];
  if (typeof choice.option === 'number' && waiting.length) {
    const route = await acceptSuggestion(choice.option - 1);
    return route ? { route, differenceS: route.durationS - before, before: nav.route } : 'That route is no longer available.';
  }
  const found = waiting.length && !choice.via ? waiting.map((o) => scoreRoute(o.route, currentIncidents(get()), scoring())) : await otherRoutes(nav);
  if (found.length === 0) return 'No other way was found from here.';
  if (choice.via) {
    const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
    const wanted = plain(choice.via);
    const match = found.find((r) => [...r.route.mainRoads, ...r.route.maneuvers.map((m) => ({ name: m.road ?? '' }))].some((x) => x.name && (plain(x.name).includes(wanted) || (plain(x.name).length > 3 && wanted.includes(plain(x.name))))));
    return match ? take(match.route) : `No route from here uses ${choice.via}.`;
  }
  if (choice.option === 'fastest' || choice.option === 'recommended') {
    return found[0]!.route.durationS < before ? take(found[0]!.route) : 'You are already on the quickest route.';
  }
  if (choice.option === 'shortest') {
    const short = [...found].sort((a, b) => a.route.distanceM - b.route.distanceM)[0]!;
    return short.route.distanceM < nav.progress.remainingM ? take(short.route) : 'You are already on the shortest route.';
  }
  const index = typeof choice.option === 'number' ? Math.max(0, choice.option - 2) : 0; // Route 1 is the one being driven.
  return found[index] ? take(found[index]!.route) : 'There is no route with that number.';
}

/** Fresh routes from the vehicle's position, taking the best one. */
export async function recalculate(): Promise<void> {
  const nav = get().nav;
  if (!nav?.progress || !get().destination) return;
  // Around a block this may mean turning back first, which an ordinary search does not consider.
  const way = await wayRound(nav);
  if (!way) throw new Error('No open route was found from here.');
  if (get().nav?.sessionId !== nav.sessionId) return;
  record('recalculated');
  switchTo(whole(way));
}

/** Follows another route from now on. "Undo" returns to the one before. */
export function switchTo(route: Route): void {
  const before = get().nav?.route;
  set((s) => ({ routes: [route, ...s.routes.filter((r) => r.id !== route.id)], selectedId: route.id }));
  follow(route);
  patch({ following: true });
  record('route_selected', { route: route.id });
  if (before && before !== route) remember('Back on the route from before.', () => { if (get().nav) switchTo(before); });
}

// ---------------------------------------------------------------- Practice drive

let wander = 0;
/** Steers the simulated vehicle off the route, to try out recalculation. */
export const leaveRoute = () => { wander = 1; };

/** Where another route leaves this one, as a distance along it. */
function leavesAt(path: LatLng[], cumulative: number[], from: number, other: Route): number {
  const others = cumulativeDistances(other.path);
  for (let along = from; along < cumulative.at(-1)!; along += 10) {
    const at = locateOnPath(other.path, others, pointAtDistance(path, cumulative, along).point);
    if (at && at.offsetM > 15) return Math.max(from, along - 30);
  }
  return Infinity;
}

function simulate(): () => void {
  let turning = { option: null as Route | null, alongM: Infinity };
  let route: Route | null = null;
  let cumulative: number[] = [];
  let along = 0;
  let clock = Date.now();
  wander = 0;
  const tick = () => {
    const nav = get().nav;
    if (!nav || nav.arrived) return;
    if (route !== nav.route) {
      route = nav.route;
      cumulative = cumulativeDistances(route.path);
      along = nav.progress && lastFix ? (joinPath(route.path, cumulative, lastFix, { withinM: 60 }) ?? locateOnPath(route.path, cumulative, lastFix.location))?.alongM ?? 0 : 0;
      wander = 0;
    }
    // While a way around a block is being chosen, time is not sped up and the vehicle waits before the turning.
    const choosing = nav.suggestion?.reason === 'closure' ? nav.suggestion : null;
    const option = choosing?.options[0]?.route ?? null;
    if (option !== turning.option) turning = { option, alongM: option ? leavesAt(route.path, cumulative, along, option) : Infinity };
    const seconds = (SIMULATION_TICK_MS / 1000) * (choosing ? 1 : nav.speedFactor);
    const leg = route.maneuvers.findLast((m) => cumulative[m.pathIndex]! <= along);
    const speed = leg && leg.durationS > 0 ? Math.min(28, Math.max(5, leg.distanceM / leg.durationS)) : 10;
    // A simulated vehicle waits in front of a roadblock, as a real one would have to.
    const block = incidentsOnRoute(route, currentIncidents(get()), along).find((i) => isRoadblock(i.incident));
    along = Math.max(along, Math.min(cumulative.at(-1)!, along + speed * seconds, block ? block.alongM - 45 : Infinity, turning.alongM));
    clock += seconds * 1000;
    let fix = simulatedFix(route, cumulative, along, speed, clock);
    if (wander > 0) {
      wander = Math.min(140, wander + 30);
      fix = { ...fix, location: offsetPoint(fix.location, fix.headingDeg! + 90, wander) };
    }
    handleFix(fix);
  };
  const timer = setInterval(tick, SIMULATION_TICK_MS);
  tick();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- Screen

function keepScreenOn(): () => void {
  if (native) {
    void recorder.keepScreenOn({ on: true });
    return () => void recorder.keepScreenOn({ on: false });
  }
  let lock: WakeLockSentinel | null = null;
  const acquire = () => {
    if (!document.hidden) void navigator.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => undefined);
  };
  acquire();
  document.addEventListener('visibilitychange', acquire);
  return () => { document.removeEventListener('visibilitychange', acquire); void lock?.release().catch(() => undefined); };
}
