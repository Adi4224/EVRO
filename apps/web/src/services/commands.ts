import {
  CATEGORY_LABEL, cheapestPosition, cumulativeDistances, distanceM, formatClock, formatDistance, formatDuration, isRoadblock, isOpen, incidentsOnRoute, kindWord, MAX_STOPS, NEARBY, needsConfirmation, parseCoordinates,
  PREFERENCE_LABEL, SOUNDS_SAME, soundsLike, usuallyBlocks, type Command, type CommandInput, type LatLng, type NearbyKind, type NearbyPlace, type PlaceSuggestion, type Provenance, type ScoredRoute, VEHICLES,
} from '@evro/core';
import { currentIncidents, get, rankedRoutes, saveVehicle, selectedRoute, set, setTheme, type State, type Stop, type ViaStop } from '../state.ts';
import { mapControl } from '../map/control.ts';
import { limitHere } from '../map/limits.ts';
import { api } from './api.ts';
import { changeIncident, reportIncident } from './incidents.ts';
import { bestPosition, locate } from './location.ts';
import { changeRoute, differenceText, offerOtherRoutes, otherChoices, pointAhead, recalculate, startNavigation, stopNavigation, switchTo, viaRoad } from './navigation.ts';
import { calculateRoutes, clearRoutes, coordinateText, newVia, routesSettled, searchPlaces, setPreference, setStopFromMap, toStop, viaFromMap } from './routing.ts';
import { remember, undoLast } from './undo.ts';

/**
 * The only way to act on the app. Buttons, voice and the assistant all come
 * through here, so they share the same checks, confirmations and wording.
 */

export interface Result {
  ok: boolean;
  /** What happened, written from real data and never by a language model. */
  text: string;
  /** Where the facts in `text` came from. Decides whether it may be spoken. */
  sources: Provenance['source'][];
  choices?: PlaceSuggestion[];
  /** What choosing one of `choices` should set. */
  choosing?: Choosing;
  nearby?: { kind: NearbyKind; places: NearbyPlace[] };
  awaitingConfirmation?: boolean;
  /** The change can be taken back with "undo". */
  canUndo?: boolean;
}
export type Choosing = 'origin' | 'destination' | 'via';

const done = (text: string, sources: Result['sources'] = ['app'], extra: Partial<Result> = {}): Result => ({ ok: true, text, sources, ...extra });
const problem = (text: string): Result => ({ ok: false, text, sources: ['app'] });

export async function run(command: Command, options: { confirmed?: boolean } = {}): Promise<Result> {
  try {
    if (!options.confirmed && needsConfirmation(command, { navigating: get().nav !== null && !get().nav!.arrived })) {
      return await askFirst(command);
    }
    return await execute(command);
  } catch (error) {
    return problem(error instanceof Error ? error.message : 'That did not work.');
  }
}

export async function answerConfirmation(yes: boolean): Promise<Result> {
  const pending = get().confirm;
  set({ confirm: null });
  if (!pending) return problem('There is nothing to confirm.');
  return yes ? run(pending.command, { confirmed: true }) : done('Cancelled. Nothing was changed.');
}

async function askFirst(command: Command): Promise<Result> {
  let question = 'Do you want to do this?';
  let yes = 'Yes';
  switch (command.name) {
    case 'stopNavigation': question = 'Stop navigation?'; yes = 'Stop navigation'; break;
    default: question = 'This ends the current navigation. Continue?'; yes = 'End navigation'; break;
  }
  set({ confirm: { command, question, yes } });
  return done(question, ['app'], { awaitingConfirmation: true });
}

async function execute(command: Command): Promise<Result> {
  const s = get();
  switch (command.name) {
    // ---------------------------------------------------------------- Places
    case 'searchLocation': {
      const places = await searchPlaces(command.input.query);
      if (places.length === 0) return problem(nothingFound(command.input.query));
      return done(places.length === 1 ? 'I found one match. Choose it to go there.' : `I found ${places.length} matches. Choose one to go there.`, ['app'], { choices: places, choosing: 'destination' });
    }
    case 'setOrigin': return setStop('origin', command.input);
    case 'setDestination': return setStop('destination', command.input);
    case 'planTrip': return planTrip(command.input);
    case 'addStops': return addStops(command.input);
    case 'removeStop': return removeStop(command.input.place);
    case 'swapEnds': {
      if (!s.origin && !s.destination) return problem('There is no start or destination to swap yet.');
      endTripIfAny();
      set((x) => ({ origin: x.destination, via: [...x.via].reverse(), destination: x.origin }));
      await routesSettled();
      return done('Start and destination swapped.');
    }
    case 'clearRoute':
      endTripIfAny();
      set({ origin: null, via: [], destination: null, nearby: null });
      clearRoutes();
      return done('Cleared.');
    case 'getCurrentLocation': {
      const position = bestPosition() ?? (await locate()).location;
      mapControl.current?.focus(position, 16);
      const place = await api.describe(position).catch(() => null);
      return done(place ? `You are near ${place.name}${place.detail ? `, ${place.detail}` : ''}.` : `You are at ${coordinateText(position)}.`, [placeSource()]);
    }
    case 'findNearby': return findNearby(command.input);
    case 'setVehicle': {
      const before = s.vehicle;
      const name = (v: typeof before) => `the ${VEHICLES[v].label.toLowerCase()}`;
      if (command.input.vehicle === before) return done(`You are already driving ${name(before)}.`);
      const route = s.nav?.route;
      saveVehicle(command.input.vehicle);
      if (driving()) {
        const changed = await recalculate().then(() => true, () => false);
        remember(`Back to ${name(before)}.`, () => { saveVehicle(before); if (get().nav && route) switchTo(route); });
        return done(`Now driving ${name(command.input.vehicle)}. ${changed ? 'The route is worked out again for it.' : 'No better route was found for it, so this one stays.'}`, ['app'], { canUndo: true });
      }
      await routesSettled();
      const now = get();
      if (now.routeError) return problem(`Vehicle changed to ${name(now.vehicle)}. ${now.routeError}`);
      return done(`Vehicle changed to ${name(now.vehicle)}.${now.routes.length ? ' The routes are worked out again for it.' : ''}`);
    }

    // ---------------------------------------------------------------- Routes
    case 'calculateRoutes': {
      const missing = missingStops();
      if (missing) return problem(missing);
      await calculateRoutes();
      return done(routeCountText(), [routeSource()]);
    }
    case 'recalculateRoute': {
      if (s.nav) {
        await recalculate();
        return done('Routes are recalculated from your position.');
      }
      const missing = missingStops();
      if (missing) return problem(missing);
      await calculateRoutes();
      return done(routeCountText(), [routeSource()]);
    }
    case 'selectRoute': {
      if (driving()) {
        const result = await changeRoute({ option: command.input.option ?? (command.input.via ? undefined : 'next'), via: command.input.via });
        if (typeof result === 'string') return problem(result);
        const { route, differenceS, before } = result;
        return done(`Changed to the route ${viaRoad(route, [before])}, ${differenceText(differenceS)}. ${formatDuration(route.durationS)} to go.`, [routeSource()], { canUndo: true });
      }
      if (s.routes.length === 0) return problem(missingStops() ?? 'There are no routes yet.');
      const target = command.input.via ? findRouteVia(command.input.via) : findRoute(command.input.option ?? 'next');
      if (!target) return problem(command.input.via ? `None of these routes uses ${command.input.via}.` : noSuchRoute());
      if (!target.scored.usable) return problem(`Route ${target.position} is blocked, so it cannot be used.`);
      set({ selectedId: target.scored.route.id, lastMentionedRoute: target.position });
      return done(`Route ${target.position}${viaText(target.scored)} is selected. ${timeText(target.scored)}`, [routeSource()]);
    }
    case 'setPreference': {
      const blocked = setPreference(command.input.preference);
      if (blocked) return problem(blocked);
      const chosen = selectedRoute(get());
      const label = PREFERENCE_LABEL[command.input.preference];
      if (!chosen) return done(`Routes will be ordered by "${label}".`);
      return done(`Ordered by "${label}". Route 1${viaText(chosen)} comes first. ${timeText(chosen)}`, [routeSource()]);
    }
    case 'compareRoutes': {
      if (!driving()) return compareRoutes();
      const count = await offerOtherRoutes();
      if (!count) return problem('No other way was found from here.');
      const options = get().nav?.suggestion?.options ?? [];
      return done(`From here you can also go ${options.map((o, i) => `${options.length > 1 ? `${i + 1}: ` : ''}${viaRoad(o.route, otherChoices(get().nav!))}, ${differenceText(o.differenceS)}`).join('. ')}. Say yes to take ${options.length > 1 ? 'the first, or say a number' : 'it'}.`, [routeSource()]);
    }
    case 'getRouteInformation': {
      if (s.nav?.progress) {
        const p = s.nav.progress;
        const next = s.via.find((v) => !v.done);
        const at = next && s.nav.route.stops.find((x) => x.id === next.id);
        const nextText = at ? `Next is ${next.name}, in ${formatDistance(Math.max(0, cumulativeDistances(s.nav.route.path)[at.pathIndex]! - p.alongM))}. ` : '';
        return done(`${nextText}${formatDuration(p.remainingS)} and ${formatDistance(p.remainingM)} to go. Arrival at about ${formatClock(new Date(Date.now() + p.remainingS * 1000))}.${trafficCaveat()}`, [routeSource()]);
      }
      const chosen = selectedRoute(s);
      if (!chosen) return problem(missingStops() ?? 'There is no route yet.');
      return done(`${timeText(chosen)} Leaving now, you would arrive at about ${formatClock(new Date(Date.now() + chosen.route.durationS * 1000))}.${trafficCaveat()}`, [routeSource()]);
    }
    case 'getSpeed': {
      const at = bestPosition();
      if (!at) return problem(s.config?.capabilities.speedLimits ? 'I do not know where you are yet. Speed and limits need GPS or a running trip.' : 'I do not know your speed yet. It needs GPS or a running trip.');
      const limit = s.speed?.limit ?? limitHere(at, null, s.vehicle);
      const vehicle = VEHICLES[s.vehicle].label.toLowerCase();
      const speed = s.speed?.kmh != null ? `You are going ${s.speed.kmh} km/h.` : 'Your device does not give your speed right now.';
      const rule = !s.config?.capabilities.speedLimits ? 'This map version has no speed limits.' : !limit ? 'The limit of this road is not known yet.'
        : limit.source === null ? `No speed limit is recorded for this road. The law allows the ${vehicle} at most ${limit.kmh} km/h on a road like this.`
          : `The limit here is ${limit.kmh} km/h${limit.source === 'police' ? ', set by the city police' : ', according to OpenStreetMap'}.`;
      return done(`${speed} ${rule}${s.speed?.over ? ` You are ${s.speed.kmh! - s.speed.limit!.kmh} over it.` : ''}`, [limit ? placeSource() : 'app']);
    }
    case 'getTrafficInformation': {
      const chosen = selectedRoute(s);
      if (!chosen) return problem(missingStops() ?? 'There is no route yet.');
      const route = s.nav?.route ?? chosen.route;
      const ahead = incidentsOnRoute(route, currentIncidents(s), s.nav?.progress?.alongM ?? 0);
      const reported = ahead.length === 0 ? 'No incidents are reported on this route.'
        : `Reported on this route: ${ahead.slice(0, 3).map(({ incident }) => `${CATEGORY_LABEL[incident.category].toLowerCase()} ${isRoadblock(incident) ? ' (road blocked)' : ''}`).join(', ')}.`;
      const delay = route.freeFlowS === null ? 'This map version has no live traffic, so I cannot tell how busy the roads are.'
        : route.durationS - route.freeFlowS > 60 ? `Traffic adds about ${formatDuration(route.durationS - route.freeFlowS)}. The traffic data does not say why.` : 'Traffic is not adding a noticeable delay.';
      return done(`${reported} ${delay}`, route.freeFlowS === null ? ['report'] : ['report', routeSource()]);
    }

    // ---------------------------------------------------------------- Incidents
    case 'listIncidents': {
      const open = currentIncidents(s).filter(isOpen);
      const list = command.input.onlyRoadblocks ? open.filter((i) => ['road_closure', 'vehicle_obstruction', 'fallen_object'].includes(i.category) || i.blocksRoad) : open;
      set((x) => ({ overlays: { ...x.overlays, incidents: true, closures: true }, tab: 'incidents' }));
      if (list.length === 0) return done(command.input.onlyRoadblocks ? 'No roadblocks are reported.' : 'No incidents are reported.', ['report']);
      mapControl.current?.fit(list.map((i) => i.location));
      const blocked = list.filter(isRoadblock).length;
      const noun = command.input.onlyRoadblocks ? 'roadblock' : 'incident';
      return done(`${list.length} ${noun}${list.length === 1 ? '' : 's'} reported${command.input.onlyRoadblocks || !blocked ? '' : `, ${blocked} blocking the road`}. ${list.length === 1 ? 'It is' : 'They are'} shown on the map.`, ['report']);
    }
    case 'reportIncident': {
      const { category, severity = 'moderate', description = '' } = command.input;
      const blocksRoad = command.input.blocksRoad ?? usuallyBlocks(category);
      // Someone who says "there is a roadblock" while driving means the road in front.
      const onRoute = command.input.coordinates || !driving() ? null : pointAhead(Math.max(60, command.input.aheadM ?? 250));
      const location = command.input.coordinates ?? onRoute
        ?? bestPosition() ?? (await locate().catch(() => null))?.location ?? (s.practice ? s.origin?.location : null) ?? null;
      if (!location) {
        set({ tab: 'incidents', sheet: 'high', draft: { category, severity, description, blocksRoad, location: null } });
        return problem('I do not know your position. Choose the place on the map, then send the report.');
      }
      const sent = await reportIncident({ category, severity, description, location, blocksRoad, onRoad: onRoute !== null });
      set((now) => ({ draft: null, ...(now.nav && now.sheet === 'high' && { sheet: 'low' as const }) })); // Back to the road.
      if (!sent) return done('No connection. The report is saved here and will be sent automatically.');
      remember('The report is removed.', () => changeIncident(sent, 'cleared'));
      const what = CATEGORY_LABEL[category];
      if (!blocksRoad) return done(`${what} reported.`, ['app'], { canUndo: true });
      return done(driving() ? `Roadblock added ${command.input.coordinates ? 'on the map' : 'ahead of you'}. Looking for ways around it.` : 'Roadblock added. Routes now avoid it.', ['app'], { canUndo: true });
    }
    case 'clearIncident': {
      const open = currentIncidents(s).filter(isOpen);
      const target = open.find((i) => i.id === s.focusedIncidentId) ?? open.filter(isRoadblock).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
        ?? [...open].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      if (!target) return problem('No incidents are reported.');
      await changeIncident(target, 'cleared');
      return done(`${CATEGORY_LABEL[target.category]} removed. Routes may use that road again.`);
    }
    case 'undo': {
      const text = await undoLast();
      return text ? done(text) : problem('There is nothing to undo.');
    }

    // ---------------------------------------------------------------- Map
    case 'setBaseStyle': set({ base: command.input.style }); return done(`Map changed to ${command.input.style === 'roadmap' ? 'the road map' : command.input.style}.`);
    case 'setMapLayer': {
      const { layer, visible } = command.input;
      if (layer === 'traffic' && visible && !s.config?.capabilities.liveTraffic) return problem('This map version has no live traffic. It needs the Google version.');
      set((x) => ({ overlays: { ...x.overlays, [layer]: visible } }));
      if ((layer === 'places' || layer === 'speed_limits') && s.config?.profile === 'google') return problem(layer === 'places' ? 'Google draws its own places on this map version.' : 'This map version has no speed limits. They need the OpenStreetMap version.');
      return done(`${layer.charAt(0).toUpperCase()}${layer.slice(1).replace('_', ' ')} layer is ${visible ? 'on' : 'off'}.`);
    }
    case 'setTheme': setTheme(command.input.theme); return done(command.input.theme === 'system' ? 'Colours now follow your device.' : `${command.input.theme === 'dark' ? 'Dark' : 'Light'} mode is on.`);
    case 'zoomMap': mapControl.current?.zoom(command.input.direction === 'in' ? 1 : -1); return done(`Zoomed ${command.input.direction}.`);
    case 'showRouteOverview': {
      const route = s.nav?.route ?? selectedRoute(s)?.route;
      if (!route) return problem('There is no route to show yet.');
      if (s.nav) set({ nav: { ...s.nav, following: false } });
      mapControl.current?.fit(route.path);
      return done('Showing the whole route.');
    }

    // ---------------------------------------------------------------- Navigation
    case 'startNavigation':
      if (s.nav) return done('Navigation is already running.');
      await startNavigation();
      return done(get().practice ? 'Practice drive started.' : 'Navigation started.');
    case 'stopNavigation':
      if (!s.nav) return problem('Navigation is not running.');
      stopNavigation();
      return done('Navigation stopped.');
  }
}

// ---------------------------------------------------------------- Wording and lookups

const placeSource = (): Provenance['source'] => (get().config?.profile === 'google' ? 'google' : 'openstreetmap');
const routeSource = placeSource;
const trafficCaveat = () => (get().config?.capabilities.liveTraffic ? '' : ' This uses typical speeds, not live traffic.');
const nothingFound = (query: string) => `Nothing was found for "${query}". Check the spelling, add the town, or choose the place on the map.`;
const timeText = (r: ScoredRoute) => `${formatDuration(r.route.durationS)}, ${formatDistance(r.route.distanceM)}.`;
const viaText = (r: ScoredRoute) => (r.route.mainRoads[0] ? ` via ${r.route.mainRoads[0].name}` : '');

function missingStops(): string | null {
  const { origin, destination } = get();
  if (!origin && !destination) return 'Choose a start and a destination first.';
  if (!origin) return 'Choose a start first.';
  return destination ? null : 'Choose a destination first.';
}

function noSuchRoute(): string {
  const n = get().routes.length;
  return n <= 1 ? 'There is only one route.' : `There are ${n} routes. Say a number from 1 to ${n}.`;
}

function findRouteVia(road: string): { scored: ScoredRoute; position: number } | null {
  const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
  const index = rankedRoutes(get()).findIndex((r) => r.route.mainRoads.some((m) => plain(m.name).includes(plain(road))));
  return index < 0 ? null : { scored: rankedRoutes(get())[index]!, position: index + 1 };
}

function routeCountText(): string {
  const n = get().routes.length;
  return n === 1 ? 'I found one route.' : `I found ${n} routes.`;
}

function findRoute(option: number | 'recommended' | 'next' | 'original' | 'fastest' | 'shortest'): { scored: ScoredRoute; position: number } | null {
  const s = get();
  const list = rankedRoutes(s);
  const by = (score: (r: ScoredRoute) => number) => list.reduce((best, r, i) => (score(r) < score(list[best]!) ? i : best), 0);
  const index = typeof option === 'number' ? option - 1
    : option === 'recommended' ? 0
    : option === 'next' ? (list.findIndex((r) => r.route.id === s.selectedId) + 1) % Math.max(1, list.length)
    : option === 'original' ? list.findIndex((r) => r.route.id === s.originalId)
    : option === 'fastest' ? by((r) => r.route.durationS)
    : by((r) => r.route.distanceM);
  const scored = list[index];
  return scored ? { scored, position: index + 1 } : null;
}

function compareRoutes(): Result {
  const s = get();
  const list = rankedRoutes(s);
  const current = selectedRoute(s);
  if (!current) return problem(missingStops() ?? s.routeError ?? 'There are no routes yet.');
  set({ tab: 'route' });
  const others = list.map((scored, i) => ({ scored, position: i + 1 })).filter((r) => r.scored !== current && r.scored.usable);
  if (others.length === 0) return done('There is no other usable route between these places.', [routeSource()]);
  const best = others[0]!;
  set({ lastMentionedRoute: best.position });
  const describe = ({ scored, position }: (typeof others)[number]) => {
    const diff = scored.route.durationS - current.route.durationS;
    const compared = Math.abs(diff) < 45 ? 'about the same time' : `${formatDuration(Math.abs(diff))} ${diff > 0 ? 'longer' : 'quicker'}`;
    return `Route ${position}${viaText(scored)} takes ${formatDuration(scored.route.durationS)} for ${formatDistance(scored.route.distanceM)}, ${compared}.`;
  };
  return done(`Yes, there ${others.length === 1 ? 'is 1 other route' : `are ${others.length} other routes`}. ${others.map(describe).join(' ')}`, [routeSource()]);
}

// ---------------------------------------------------------------- Places and stops

const driving = () => get().nav !== null && !get().nav!.arrived;
const places = () => { const { origin, via, destination } = get(); return { origin, via, destination }; };
const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Where the person is: the vehicle, then GPS, then in practice mode the chosen start. */
async function whereIAm(): Promise<Stop | null> {
  const s = get();
  const known = s.nav?.progress?.position ?? s.gps.fix?.location ?? null;
  if (!known && s.practice && s.origin) return s.origin;
  const fix = known ?? (await locate().catch((e: Error) => { if (s.origin) return null; throw e; }))?.location;
  return fix ? { name: 'Current location', detail: coordinateText(fix), location: fix, kind: 'gps' } : s.origin;
}

/** Finds a named place. `sure` is false when several different places fit. */
async function find(query: string, near: LatLng | null): Promise<{ stop: Stop; others: PlaceSuggestion[]; sure: boolean }> {
  const point = parseCoordinates(query);
  if (point) return { stop: { name: coordinateText(point), detail: '', location: point, kind: 'pin' }, others: [], sure: true };
  const found = await searchPlaces(query, undefined, near);
  if (found.length === 0) throw new Error(nothingFound(query));
  // A misheard name can match a town at the other end of the country. Going there would surprise anyone.
  const best = found[0]!;
  const away = near && best.location ? distanceM(near, best.location) : 0;
  if (away > 150_000 && !sharesAName(query, `${best.name} ${best.detail}`)) {
    throw new Error(`I could not find ${query} around here. The closest match is ${best.name}, ${formatDistance(away)} away. Say the name again, or type it.`);
  }
  const same = found.filter((p) => soundsLike(p.name, query) >= 0.97);
  // Towns come first in the results. "The beach" means the nearest one.
  const sure = found.length === 1 || kindWord(query) !== null || same.length === 1 || (same[0]?.area ?? false) || (found[0]!.area === true && soundsLike(found[0]!.name, query) > 0.8);
  return { stop: await toStop(found[0]!), others: found.slice(1), sure };
}

const sharesAName = (query: string, found: string) => {
  const words = (t: string) => t.split(/[^\p{L}]+/u).filter((w) => w.length > 3);
  return words(query).some((q) => words(found).some((f) => soundsLike(q, f) >= SOUNDS_SAME));
};

/** Changes places during a trip and drives on from the current position at once. */
async function replan(change: Partial<Pick<State, 'via' | 'destination'>>): Promise<string> {
  const before = places();
  const route = get().nav!.route;
  set({ ...change, tab: 'route' });
  try {
    await recalculate();
  } catch (error) {
    set(before);
    throw error;
  }
  remember('Back on the trip from before.', () => { set(before); if (get().nav) switchTo(route); });
  const now = get().nav!;
  return `${formatDuration(now.route.durationS)}, ${formatDistance(now.route.distanceM)} from here.`;
}

const HERE = /^(here|where i am|me|my (current )?(location|position|place)|(the )?current (location|position)|gps)$/i;

async function planTrip(input: CommandInput<'planTrip'>): Promise<Result> {
  const s = get();
  const named = input.from && !HERE.test(input.from.trim()) ? await find(input.from, bestPosition() ?? s.origin?.location ?? null) : null;
  // A start chosen by hand stays, unless the person says where to start.
  const start = named?.stop ?? (s.origin && s.origin.kind !== 'gps' && !input.from && !driving() ? s.origin : await whereIAm().catch(() => null));
  let near = start?.location ?? s.destination?.location ?? null;
  const via: ViaStop[] = [];
  for (const query of input.stops ?? []) {
    if (HERE.test(query.trim())) continue;
    const { stop } = await find(query, near);
    via.push(newVia(stop));
    near = stop.location;
  }
  const end = await find(input.destination, near);
  const before = places();

  let summary: string;
  if (driving()) summary = await replan({ via, destination: end.stop });
  else {
    endTripIfAny();
    set({ ...(start && { origin: start }), via, destination: end.stop, tab: 'route' });
    remember('Back to the places from before.', () => set(before));
    if (!start) return problem(`${end.stop.name} is the destination. I do not know where you are, so choose a start.`);
    await routesSettled();
    const now = get();
    if (now.routeError) return problem(now.routeError);
    const chosen = selectedRoute(now);
    summary = chosen ? timeText(chosen) : '';
  }
  const kind = kindWord(input.destination);
  const nearest = kind && end.others.length > 0;
  const text = `${driving() ? 'Now going' : 'Route'} to ${end.stop.name}${via.length ? ` through ${list(via.map((v) => v.name))}` : ''}${nearest ? `, the nearest ${kind}${via.length ? ` to ${via.at(-1)!.name}` : ''}` : ''}. ${summary}`;
  const others = end.sure && !nearest ? [] : end.others;
  return done(`${text}${others.length ? ' If you meant another one, choose it below.' : ''}`, [placeSource()], { canUndo: true, ...(others.length > 0 && { choices: others.slice(0, 4), choosing: 'destination' as const }) });
}

async function addStops({ places: names, position }: CommandInput<'addStops'>): Promise<Result> {
  const s = get();
  const waiting = s.via.filter((v) => !v.done);
  if (waiting.length + names.length > MAX_STOPS) return problem(`A trip can have up to ${MAX_STOPS} stops.`);
  let near = bestPosition() ?? s.origin?.location ?? s.destination?.location ?? null;
  const added: ViaStop[] = [];
  for (const name of names) {
    const { stop } = await find(name, near);
    added.push(newVia(stop));
    near = stop.location;
  }
  const here = s.nav?.progress?.position ?? s.origin?.location;
  let next = position === 'first' ? [...added, ...waiting] : [...waiting, ...added];
  if (!position && here && s.destination && waiting.length) {
    next = waiting;
    for (const stop of added) {
      const at = cheapestPosition([here, ...next.map((v) => v.location), s.destination.location], stop.location) - 1;
      next = [...next.slice(0, at), stop, ...next.slice(at)];
    }
  }
  const text = `Added ${list(added.map((v) => v.name))} on the way.`;
  return changeStops([...s.via.filter((v) => v.done), ...next], text);
}

async function removeStop(name: string): Promise<Result> {
  const s = get();
  const waiting = s.via.filter((v) => !v.done);
  if (waiting.length === 0) return problem('There are no stops on this trip.');
  if (/^(all|every)/i.test(name)) return changeStops(s.via.filter((v) => v.done), 'All stops removed.');
  const best = waiting.map((v) => ({ v, score: soundsLike(name, v.name) })).sort((a, b) => b.score - a.score)[0]!;
  if (best.score < 0.6) return problem(`${name} is not one of the stops. They are ${list(waiting.map((v) => v.name))}.`);
  return changeStops(s.via.filter((v) => v.id !== best.v.id), `${best.v.name} is no longer on the way.`);
}

/** Sets the stops and finds new routes, in the middle of a trip or before it. */
export async function changeStops(via: ViaStop[], text: string): Promise<Result> {
  if (driving()) return done(`${text} ${await replan({ via })}`, [placeSource()], { canUndo: true });
  const before = places();
  set({ via, tab: 'route' });
  remember('Back to the stops from before.', () => set(before));
  if (missingStops()) return done(`${text} ${missingStops()}`, ['app'], { canUndo: true });
  await routesSettled();
  const s = get();
  if (s.routeError) return problem(s.routeError);
  const chosen = selectedRoute(s);
  return done(`${text}${chosen ? ` The route now takes ${timeText(chosen)}` : ''}`, [placeSource()], { canUndo: true });
}

/** Moves a stop to a point chosen on the map, or adds one there. */
export function stopOnMap(location: LatLng, id?: string): Promise<Result> {
  const { via } = get();
  const stop = viaFromMap(location, id);
  return runSafely(() => changeStops(id ? via.map((v) => (v.id === id ? stop : v)) : [...via, stop], id ? 'Stop moved.' : 'Stop added.'));
}

const runSafely = async (work: () => Promise<Result>) => {
  try { return await work(); } catch (error) { return problem(error instanceof Error ? error.message : 'That did not work.'); }
};

async function setStop(which: 'origin' | 'destination', input: { query?: string; useCurrentLocation?: boolean; coordinates?: LatLng }): Promise<Result> {
  const label = which === 'origin' ? 'Start' : 'Destination';
  const point = input.coordinates ?? (input.query ? parseCoordinates(input.query) : null);
  if (which === 'destination' && driving() && !input.useCurrentLocation) {
    const found = input.coordinates ? null : await find(input.query ?? '', get().nav?.progress?.position ?? null);
    const stop: Stop = found?.stop ?? { name: coordinateText(input.coordinates!), detail: 'Chosen on the map', location: input.coordinates!, kind: 'pin' };
    const text = await replan({ destination: stop });
    return done(`Now going to ${stop.name}. ${text}`, [placeSource()], { canUndo: true });
  }
  if (input.useCurrentLocation) {
    const fix = await locate();
    endTripIfAny();
    setStopFromMap(which, fix.location, 'gps');
    mapControl.current?.focus(fix.location, 15);
  } else if (point) {
    endTripIfAny();
    setStopFromMap(which, point);
    // A point chosen on the map is already in view. A typed or spoken one may not be.
    if (!input.coordinates) mapControl.current?.focus(point, 15);
  } else if (input.query) {
    const { stop, others, sure } = await find(input.query, null);
    if (!sure) return done(`I found ${others.length + 1} places for "${input.query}". Which one?`, ['app'], { choices: [{ ...stop, id: 'first', location: stop.location }, ...others], choosing: which });
    endTripIfAny();
    set(which === 'origin' ? { origin: stop } : { destination: stop });
  } else return problem(`Say or type the ${label.toLowerCase()}.`);
  set({ tab: 'route' });
  await routesSettled();
  const s = get();
  const chosen = selectedRoute(s);
  const name = s[which]?.name ?? '';
  if (s.routeError) return problem(`${label} set to ${name}. ${s.routeError}`);
  return done(`${label} set to ${name}.${chosen ? ` ${routeCountText()} The first takes ${timeText(chosen)}` : ` ${missingStops() ?? ''}`}`, [placeSource()]);
}

/** Used when someone picks from a list of matches. */
export function choosePlace(which: Choosing, place: PlaceSuggestion, replaces?: string): Promise<Result> {
  return runSafely(async () => {
    const stop = await toStop(place);
    if (which === 'via') {
      const { via } = get();
      const next = newVia(stop);
      return changeStops(replaces ? via.map((v) => (v.id === replaces ? next : v)) : [...via, next], `${stop.name} added on the way.`);
    }
    if (which === 'destination' && driving()) return done(`Now going to ${stop.name}. ${await replan({ destination: stop })}`, [placeSource()], { canUndo: true });
    endTripIfAny();
    set({ ...(which === 'origin' ? { origin: stop } : { destination: stop }), tab: 'route' });
    if (!get()[which === 'origin' ? 'destination' : 'origin']) mapControl.current?.focus(stop.location, 14);
    return done(`${which === 'origin' ? 'Start' : 'Destination'} set to ${stop.name}.`, [placeSource()]);
  });
}

/** Shows the places of one kind around the vehicle or the start, or goes to the nearest. */
async function findNearby({ kind, goToNearest }: CommandInput<'findNearby'>): Promise<Result> {
  const s = get();
  const { label, plural, note } = NEARBY[kind];
  // Someone who asks while driving looks at the road, so the list comes to them.
  if (!goToNearest) set({ nearby: { kind, status: 'loading', message: null, places: [], focusedId: null }, ...(s.nav && s.sheet === 'low' && { tab: 'route' as const, sheet: 'mid' as const }) });
  const show = (change: Partial<NonNullable<State['nearby']>>) => set((x) => (!goToNearest && x.nearby?.kind === kind ? { nearby: { ...x.nearby, ...change } } : {}));
  let places: NearbyPlace[];
  let from: LatLng;
  try {
    // A trip begins at its start, wherever the person is now.
    from = (driving() ? null : s.origin?.location) ?? bestPosition() ?? (await locate()).location;
    places = await api.nearby(kind, from);
    if (places.length === 0) throw new Error(`No ${label === 'ATM' ? label : label.toLowerCase()} was found within 60 km in the map data.`);
  } catch (error) {
    show({ status: 'error', message: error instanceof Error ? error.message : 'That did not work.' });
    throw error;
  }
  show({ status: 'ready', places });
  const nearest = places.find((p) => !p.specialist) ?? places[0]!;
  const time = nearest.driveSeconds !== null ? `${formatDuration(nearest.driveSeconds)} away by road` : `${formatDistance(nearest.distanceM)} away in a straight line`;
  if (!goToNearest) {
    if (!s.nav) mapControl.current?.fit([from, ...places.slice(0, 8).map((p) => p.location)]);
    return done(`${places.length === 1 ? `I found one ${label === 'ATM' ? label : label.toLowerCase()}:` : `I found ${places.length} ${plural}. The nearest is`} ${nearest.name === label ? '' : `${nearest.name}, `}${time}. Choose one to go there.`, [placeSource()], { nearby: { kind, places } });
  }
  const stop = await toStop(nearest);
  const ending = note ? ` ${note}` : '';
  if (driving()) {
    const answer = await replan({ destination: stop, via: [] });
    return done(`Now going to ${nearest.name}, the nearest by driving time. ${answer}${ending}`, [placeSource()], { canUndo: true });
  }
  endTripIfAny();
  if (!s.origin) setStopFromMap('origin', from, 'gps');
  set({ destination: stop, via: [], tab: 'route' });
  await routesSettled();
  const summary = get().routeStatus === 'ready' ? ` ${routeCountText()}` : get().routeError ? ` ${get().routeError}` : '';
  return done(`${nearest.name === label ? `The nearest ${label === 'ATM' ? label : label.toLowerCase()} is` : `${nearest.name} is the nearest by driving time,`} ${time}.${summary}${ending}`, [placeSource()]);
}

function endTripIfAny(): void {
  if (get().nav) stopNavigation();
}

/** Plain facts for the language model. It may only repeat numbers that appear here or in a result. */
export function describeSituation(): string {
  const s = get();
  const incidents = currentIncidents(s).filter(isOpen);
  return [
    `Vehicle: ${VEHICLES[s.vehicle].label.toLowerCase()}`,
    `Start: ${s.origin?.name ?? 'not chosen'}`,
    `Stops on the way: ${s.via.length ? s.via.map((v) => `${v.name}${v.done ? ' (already passed)' : ''}`).join(', then ') : 'none'}`,
    `Destination: ${s.destination?.name ?? 'not chosen'}`,
    `Navigation: ${s.nav ? (s.nav.arrived ? 'arrived' : `running, on the route ${viaRoad(s.nav.route)}${s.nav.progress ? `, ${formatDuration(s.nav.progress.remainingS)} and ${formatDistance(s.nav.progress.remainingM)} left` : ''}`) : 'not running'}${s.practice ? ' (practice mode, simulated)' : ''}`,
    ...(s.speed ? [`Speed: ${s.speed.kmh === null ? 'not known' : `${s.speed.kmh} km/h`}, ${!s.speed.limit ? 'limit not known' : `${s.speed.limit.source ? 'limit' : 'no recorded limit, legal maximum'} ${s.speed.limit.kmh} km/h`}`] : []),
    `Live traffic: ${s.config?.capabilities.liveTraffic ? 'available' : 'not available'}`,
    ...(s.nav ? (s.nav.suggestion?.options ?? []).map((o, i) => `Suggested route ${i + 1}: ${viaRoad(o.route, otherChoices(s.nav!))}, ${differenceText(o.differenceS)}`)
      : rankedRoutes(s).map((r, i) => `Route ${i + 1}${r.route.id === s.selectedId ? ' (selected)' : ''}${viaText(r)}: ${timeText(r)} Incidents on it: ${r.incidents.length}.${r.usable ? '' : ' Blocked.'}`)),
    `Open incidents: ${incidents.length}, roadblocks: ${incidents.filter(isRoadblock).length}`,
  ].join('\n');
}
