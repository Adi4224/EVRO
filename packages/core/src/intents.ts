import type { Command, Overlay } from './commands.ts';
import { nearbyIn } from './nearby.ts';
import type { IncidentCategory } from './types.ts';
import { vehicleIn } from './vehicles.ts';

/**
 * Fixed rules for common requests. They need no network and no LLM, so the
 * commands a driver depends on always work.
 */

export interface IntentContext {
  /** A question is waiting for yes or no. */
  awaitingConfirmation: boolean;
  /** Position in the list of the route last mentioned, starting at 1. */
  lastMentionedRoute: number | null;
}

export type Intent =
  | { kind: 'command'; command: Command }
  | { kind: 'confirm' }
  | { kind: 'cancel' }
  | { kind: 'ask'; text: string }
  | { kind: 'unknown' };

const cmd = (command: Command): Intent => ({ kind: 'command', command });

const ORDINALS: [RegExp, number][] = [
  [/\b(first|1st|1)\b/i, 1], [/\b(second|2nd|two|2)\b/i, 2], [/\b(third|3rd|three|3)\b/i, 3],
  [/\b(fourth|4th|four|4)\b/i, 4], [/\b(fifth|5th|five|5)\b/i, 5],
  // Last, because "the second one" means 2.
  [/\bone\b/i, 1],
];

/** The position someone named, starting at 1: "2", "the second one". */
export const ordinalIn = (text: string): number | null => ORDINALS.find(([re]) => re.test(text))?.[1] ?? null;

const CATEGORY_WORDS: [RegExp, IncidentCategory][] = [
  [/\b(accident|crash|collision)\b/, 'road_accident'],
  [/\b(flood(ing|ed)?|water ?logg(ing|ed))\b/, 'flooding'],
  [/\b(construction|road ?works?)\b/, 'construction'],
  [/\b(fallen|tree|debris|rock)\b/, 'fallen_object'],
  [/\b(broken[- ]down|breakdown|stalled|stopped (car|truck|bus|vehicle)|vehicle (blocking|obstruction))\b/, 'vehicle_obstruction'],
  [/\b(road ?block|closure|closed|blocked road|road (is )?blocked|barricade)\b/, 'road_closure'],
  [/\b(traffic|congestion|jam)\b/, 'traffic_congestion'],
];

const OVERLAY_WORDS: [RegExp, Overlay][] = [
  [/\bspeed (limits?|signs?)\b/, 'speed_limits'],
  [/\btraffic\b/, 'traffic'],
  [/\b(transit|metro|rail(way)?s?|trains?)\b/, 'transit'],
  [/\b(bicycles?|cycling|cycle|bikes?)\b/, 'bicycle'],
  [/\b(closures?|closed roads)\b/, 'closures'],
  [/\b(incidents?|accidents|road ?blocks?)\b/, 'incidents'],
  [/\b(vehicles?|ambulances?)\b/, 'vehicles'],
  [/\b(places|icons|landmarks|sights|points of interest|pois?|restaurants?|cafes?|shops?|schools?|hotels?|temples?)\b/, 'places'],
];

const withoutFiller = (text: string) => text
  .replace(/^((hey|hi|ok|okay|so|um+|uh+|please|now|actually|evro|can you|could you|would you|can we|could we|shall we)[, ]+)+/i, '')
  .replace(/^(i('ve| have)? changed my mind|change of plans?|on second thoughts?|never ?mind)[,.!;: ]+(and |so )?/i, '')
  .replace(/^(let's|lets|let us|i want to|i wanna|i would like to|i'd like to|i need to|we should|we need to) /i, '')
  .replace(/[, ]+(please|instead|now)$/i, '').trim();

/** Splits "Sabbavaram, and then Gajuwaka and Scindia" into places. */
const placesIn = (list: string): string[] => list
  .split(/\s*(?:,|;|\band then\b|\bthen\b|\band\b|\bafter that\b|\bfollowed by\b)\s*/i)
  .map((p) => p.replace(/^(?:the|through|via|to|at|in|past) +/i, '').replace(/[.!?]+$/, '').trim()).filter(Boolean);

const GO = '(?:take me|bring me|drive(?: me)?|go|head|navigate|directions|route|get me|find (?:me )?a (?:route|way)|show (?:me )?the way)';

/** Understands the common ways to name a destination with stops, and to add or drop a stop. */
function tripIn(text: string): Command | null {
  const through = text.match(new RegExp(`^${GO}(?: to)? (?:the )?(.+?)(?: from (?:where i am|here|my (?:current )?(?:location|position)))?[, ]+(?:but )?(?:(?:make sure|ensure)(?: that)?(?: the route| we| it| i)? )?(?:going |goes |go |pass(?:es|ing)? |stop(?:ping)? )?(?:via|through|by way of|at) (.+)$`, 'i'));
  if (through && through[1]!.length < 80) {
    const stops = placesIn(through[2]!);
    const plain = !/\b(not|don't|avoid|without|except|but|unless)\b/i.test(through[1]!);
    if (plain && stops.length && stops.length <= 8) return { name: 'planTrip', input: { destination: through[1]!.trim(), stops } };
  }
  const add = text.match(/^(?:add|make|include)(?: a| another)? ?(?:stops?)? ?(?:at|in|to|for|through|via)? (.+?)(?: (?:as a stop|to (?:the|my) (?:route|trip)|on the way|along the way|first))*$/i);
  if (add && /\b(stop|on the way|along the way|to (the|my) (route|trip))\b/i.test(text)) {
    const places = placesIn(add[1]!);
    if (places.length) return { name: 'addStops', input: { places, ...(/\bfirst$/i.test(text) && { position: 'first' }) } };
  }
  const also = text.match(/^(?:also )?(?:go|stop|pass|route)(?: me)? (?:via|through|at|by) (.+?)(?: (?:on the way|along the way|first|too|as well))*$/i);
  if (also) return { name: 'addStops', input: { places: placesIn(also[1]!), ...(/\bfirst$/i.test(text) && { position: 'first' }) } };
  const drop = text.match(/^(?:skip|drop|remove|cancel|delete|avoid going (?:to|through)) (?:the )?(?:stops? (?:at|in) )?(.+?)(?: stops?)?(?:$|[,.] )/i);
  if (drop && !/\b(route|layer|traffic|navigation|incidents?|road ?blocks?|closures?|report|vehicles?|transit|bicycle|trip)\b/i.test(drop[1]!)) {
    return { name: 'removeStop', input: { place: /^(all|every|all the|the)$/i.test(drop[1]!) ? 'all' : drop[1]! } };
  }
  return null;
}

/** Removing a report opens a road for every route, so the words must really say that the road is open. */
export const saysItIsGone = (text: string): boolean =>
  /\b(clear(ed|s)?|open(ed)?|gone|remov(e|ed)|delet(e|ed)|over|finished|mistake|wrong|no longer|no more|any ?more|moved|passable)\b|\b(not|isn't|there's no|there is no)\b.*\b(there|blocked|road ?block|block|closed)\b/i.test(text);

export function interpret(raw: string, ctx: IntentContext): Intent {
  const original = raw.trim().replace(/[’]/g, "'").replace(/[.!?]+$/, '');
  const t = withoutFiller(original).toLowerCase();
  if (!t) return { kind: 'unknown' };

  if (ctx.awaitingConfirmation) {
    if (/^(yes|yeah|yep|yup|ok|okay|sure|confirm|do it|go ahead|haan|correct|report it|stop it)\b/.test(t)) return { kind: 'confirm' };
    if (/^(no|nope|cancel|don't|do not|never ?mind|stop|nahi|ignore (?:it|that|this)|carry on|drive on|keep going|continue)\b/.test(t)) return { kind: 'cancel' };
  }

  if (/^(?:i(?:'ll| will| want to)? |let's |let us |just )*(?:keep|stay on|stick (?:to|with)|stick on|continue on|remain on) (?:to |going on )?(?:this|the|my|our|that)?\s*(?:same |current |present |existing )?(?:route|road|way|one)\b/.test(t)) return { kind: 'cancel' };

  if (/^(undo|take that back|go back to what it was|revert)\b/.test(t)) return cmd({ name: 'undo', input: {} });
  if (/\b(road ?block|road|closure|it|block(age)?|incident)\b.*\b(is|has been|got) (gone|cleared?|open(ed)?|over|removed)\b|^(clear|remove|delete) (the |that |my )?(road ?block|incident|report|closure)\b/.test(t)) return cmd({ name: 'clearIncident', input: {} });

  // Reports come first, because "report traffic" also mentions traffic. "Are there" is a question.
  if (/^(report|there('s| is| has been)|i (can )?see|mark|((the|a) )?road ?block|(the |this )?road (ahead )?(is )?(blocked|closed)|accident)\b/.test(t) && !/\?$/.test(raw.trim())) {
    for (const [re, category] of CATEGORY_WORDS) {
      if (re.test(t)) {
        const severity = /\b(major|severe|serious|critical|bad)\b/.test(t) ? 'high' as const
          : /\b(minor|small)\b/.test(t) ? 'low' as const : undefined;
        const blocksRoad = /\b(can('t|not| not)|nothing|no one|nobody|no way|impossible)\b.*\b(pass|past|through|get)\b|\bblock(s|ed|ing)\b/.test(t);
        const far = t.match(/\b(\d+(?:\.\d+)?) ?(km|kilomet\w+|m|met\w+)\b/);
        const aheadM = far ? Math.round(Number(far[1]) * (far[2]!.startsWith('k') ? 1000 : 1)) : undefined;
        return cmd({ name: 'reportIncident', input: { category, ...(severity && { severity }), ...(blocksRoad && { blocksRoad }), ...(aheadM !== undefined && aheadM <= 20_000 && { aheadM }) } });
      }
    }
    if (/^report\b/.test(t)) return { kind: 'ask', text: 'What should I report? For example, an accident, flooding or a road closure.' };
  }

  // Trips with stops
  const trip = tripIn(withoutFiller(original));
  if (trip) return cmd(trip);

  const vehicle = vehicleIn(t);
  if (vehicle) return cmd({ name: 'setVehicle', input: { vehicle } });
  const near = nearbyIn(t);
  if (near) return cmd({ name: 'findNearby', input: { kind: near.kind, ...(near.go && { goToNearest: true }) } });

  // Speed: "what's the limit here", "how fast am I going"
  if (/\bhow fast (am i|are we|is (it|the vehicle))\b|\b(my|our|current) speed\b|\bam i (speeding|(driving |going )?too fast)\b/.test(t)
    || (/\bspeed limit\b/.test(t) && !/\b(show|display|turn|enable|disable|hide|remove|switch|put|bring|rid|see|signs?|icons?|layer)\b/.test(t))) return cmd({ name: 'getSpeed', input: {} });

  // Navigation
  if (/\b(stop|end|exit|cancel|quit)\b.*\bnavigat/.test(t)) return cmd({ name: 'stopNavigation', input: {} });
  if (/\b(start|begin)\b.*\b(navigat\w*|driving|trip)\b|^(navigate|let's go|start)$/.test(t)) return cmd({ name: 'startNavigation', input: {} });
  if (/\b(recalculate|re-?route|refresh (the )?routes?)\b/.test(t)) return cmd({ name: 'recalculateRoute', input: {} });

  // How the map looks
  if (/\bsatellite\b/.test(t)) return cmd({ name: 'setBaseStyle', input: { style: 'satellite' } });
  if (/\bhybrid\b/.test(t)) return cmd({ name: 'setBaseStyle', input: { style: 'hybrid' } });
  if (/\b(terrain|relief)\b/.test(t)) return cmd({ name: 'setBaseStyle', input: { style: 'terrain' } });
  if (/\b(road ?map|default|normal|standard|street)\b.*\b(view|map)\b|^road ?map$/.test(t)) return cmd({ name: 'setBaseStyle', input: { style: 'roadmap' } });
  if (/\b(dark|night) (mode|theme) off$|\b(turn off|disable|exit|leave)\b.*\b(dark|night)\b/.test(t)) return cmd({ name: 'setTheme', input: { theme: 'light' } });
  if (/\b(dark|night)( (mode|theme|view))?( on)?$/.test(t)) return cmd({ name: 'setTheme', input: { theme: 'dark' } });
  if (/\b(light|day) (mode|theme|view)( on)?$/.test(t)) return cmd({ name: 'setTheme', input: { theme: 'light' } });
  if (/\bzoom in\b/.test(t)) return cmd({ name: 'zoomMap', input: { direction: 'in' } });
  if (/\bzoom out\b/.test(t)) return cmd({ name: 'zoomMap', input: { direction: 'out' } });
  if (/\b(overview|whole route|entire route|fit (the )?route)\b/.test(t)) return cmd({ name: 'showRouteOverview', input: {} });

  // Layers: "show traffic", "hide the bicycle layer", "turn off incidents"
  const toggle = t.match(/^(show|display|turn on|enable|hide|remove|turn off|disable)\b(.*)$/);
  if (toggle && !/\b(routes?|way)\b/.test(t)) {
    const visible = !/^(hide|remove|turn off|disable)/.test(toggle[1]!);
    if (visible && !/\blayer\b/.test(t)) {
      if (/\broad ?blocks?\b/.test(t)) return cmd({ name: 'listIncidents', input: { onlyRoadblocks: true } });
      if (/\bincidents?\b/.test(t)) return cmd({ name: 'listIncidents', input: {} });
    }
    for (const [re, layer] of OVERLAY_WORDS) if (re.test(toggle[2]!)) return cmd({ name: 'setMapLayer', input: { layer, visible } });
  }

  // Choosing between routes
  if (/\broute\b/.test(t) && /\b(original|go back|return)\b/.test(t)) return cmd({ name: 'selectRoute', input: { option: 'original' } });
  if (/\bcompare\b/.test(t)) return cmd({ name: 'compareRoutes', input: {} });
  if (/\b(another|other|different|alternative|alternate)\b.*\b(way|routes?|options?|path)\b|\balternatives?$/.test(t)) {
    if (/\b(select|choose|take|use|pick|switch)\b/.test(t)) {
      // "The second alternative" is the third route in the list.
      const n = ordinalIn(t);
      return cmd({ name: 'selectRoute', input: { option: n ? n + 1 : 'next' } });
    }
    return cmd({ name: 'compareRoutes', input: {} });
  }
  if (/^(select|choose|take|use|pick|switch to|go with)\b/.test(t) && /\b(one|that|it|route|option|first|second|third|fourth|\d)\b/.test(t) && !/\blocation\b/.test(t)) {
    if (/\bfastest\b/.test(t)) return cmd({ name: 'selectRoute', input: { option: 'fastest' } });
    if (/\bshortest\b/.test(t)) return cmd({ name: 'selectRoute', input: { option: 'shortest' } });
    if (/\b(that|it|this)\b/.test(t)) {
      return ctx.lastMentionedRoute
        ? cmd({ name: 'selectRoute', input: { option: ctx.lastMentionedRoute } })
        : { kind: 'ask', text: 'Which route do you want? Say its number, such as "select route 2".' };
    }
    const n = ordinalIn(t);
    if (n) return cmd({ name: 'selectRoute', input: { option: n } });
  }
  if (/\b(fastest|quickest)\b/.test(t)) return cmd({ name: 'setPreference', input: { preference: 'fastest' } });
  if (/\bshortest\b/.test(t)) return cmd({ name: 'setPreference', input: { preference: 'shortest' } });
  if (/\bemergency (priority|route|mode)\b/.test(t)) return cmd({ name: 'setPreference', input: { preference: 'emergency_priority' } });
  if (/\b(avoid|less|least)\b.*\b(traffic|congest\w*)\b/.test(t)) return cmd({ name: 'setPreference', input: { preference: 'least_congested' } });

  // Questions
  if (/\b(delay\w*|why .*(slow|long)|what'?s (causing|wrong)|traffic (ahead|like|now)|how('s| is) (the )?traffic)\b/.test(t)) return cmd({ name: 'getTrafficInformation', input: {} });
  if (/\b(how (long|much longer|far)|when (will|do) (i|we)|eta|arriv\w+|time left|remaining)\b/.test(t)) return cmd({ name: 'getRouteInformation', input: {} });
  if (/\b(road ?blocks?|closures?)\b/.test(t)) return cmd({ name: 'listIncidents', input: { onlyRoadblocks: true } });
  if (/\bincidents?\b/.test(t)) return cmd({ name: 'listIncidents', input: {} });

  // Places
  if (/\b(swap|reverse|switch)\b.*\b(start|origin|destination|route|ends|direction)\b/.test(t)) return cmd({ name: 'swapEnds', input: {} });
  if (/^(clear|reset|start over)\b/.test(t)) return cmd({ name: 'clearRoute', input: {} });
  if (/\b(where am i|find me$|locate me|show my location)/.test(t)) return cmd({ name: 'getCurrentLocation', input: {} });
  if (/\b(my|current) (current )?(location|position)\b/.test(t) && !/\bto\b/.test(t)) return cmd({ name: 'setOrigin', input: { useCurrentLocation: true } });

  const start = original.match(/^(?:start|set (?:the )?(?:start|origin))(?:ing point)? (?:from|at|to) (.+)$/i);
  if (start) return cmd({ name: 'setOrigin', input: { query: start[1]! } });
  const destination = withoutFiller(original).match(/^(?:take me|go|drive|navigate|directions|route|find (?:me )?a route|get me|set (?:the )?destination|show (?:me )?the way) to (?:the )?(.+)$/i);
  if (destination) return cmd({ name: 'setDestination', input: { query: destination[1]! } });
  if (/^(calculate|get|find|show)( me)?( the)? routes?$/.test(t)) return cmd({ name: 'calculateRoutes', input: {} });
  const search = original.match(/^(?:search(?: for)?|find|look for|where is) (.+)$/i);
  if (search) return cmd({ name: 'searchLocation', input: { query: search[1]! } });
  return { kind: 'unknown' };
}

/** True for a sentence that may hold several wishes or a condition, which fixed rules read too literally. */
export function isInvolved(text: string): boolean {
  const t = withoutFiller(text.trim());
  return t.split(/\s+/).length > 9 || /\b(but|except|unless|because|instead of|rather than|not|don't|without|avoid|and also|before|after)\b/i.test(t);
}

/**
 * Every number in an LLM's reply must already appear in what the app told it.
 * If one does not, the reply is dropped and the app's own text is shown.
 */
export function isGrounded(reply: string, facts: string[]): boolean {
  const numbers = (s: string): string[] => s.match(/\d+(?:[.:]\d+)?/g) ?? [];
  const known = new Set(facts.flatMap(numbers));
  return numbers(reply).every((n) => known.has(n));
}
