import { describe, expect, it } from 'vitest';
import {
  asOneTrip, goesToNearest, bearingDeg, cheapestPosition, commandTools, cumulativeDistances, decodePolyline, encodePolyline, distanceM, facing, isOver, limitFor, roadAt, speedOf, findBetterRoute, formatDistance, formatDuration,
  incidentPenaltyS, incidentsOnRoute, interpret, isGrounded, isInvolved, kindWord, locateOnPath, maySpeak, NavigationTracker, needsConfirmation, saysItIsGone,
  offsetPoint, overlapShare, parseCommand, parseCoordinates, preferenceBlocker, rankRoutes, scoreRoute, simulatedFix,
  SOUNDS_SAME, soundsLike, spokenAhead, tellingRoad, turnRoundFirst, wantsToGo, heightAt, levelHints, NEARBY, NEARBY_KINDS, placeKind, raisedParts, raiseRoads, VEHICLES, type Command, type IntentContext, type NavEvent, type NavProgress, type LatLng, type RoadLimit, type RoadPiece,
} from '../src/index.ts';
import { fix, lShapedPath, makeIncident, makeRoute, NOW, START } from './fixtures.ts';

const settings = { sirenDelayFactor: 1, now: NOW };

describe('geometry', () => {
  it('measures a known distance', () => {
    // One degree of latitude is about 111.2 km.
    expect(distanceM({ lat: 16, lng: 80 }, { lat: 17, lng: 80 })).toBeCloseTo(111_195, -1);
  });
  it('offsets and measures consistently', () => {
    const p = offsetPoint(START, 45, 500);
    expect(distanceM(START, p)).toBeCloseTo(500, 1);
    expect(bearingDeg(START, p)).toBeCloseTo(45, 1);
  });
  it("decodes the example from Google's polyline documentation", () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)).toEqual([
      { lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 }]);
    expect(encodePolyline([{ lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 }], 5)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  });
  it('finds the closest place on a path', () => {
    const path = lShapedPath();
    const at = locateOnPath(path, cumulativeDistances(path), offsetPoint(offsetPoint(START, 90, 730), 0, 30))!;
    expect(at.offsetM).toBeCloseTo(30, 0);
    expect(at.alongM).toBeCloseTo(730, 0);
  });
  it('reads coordinates and rejects other text', () => {
    expect(parseCoordinates('16.5062, 80.6480')).toEqual({ lat: 16.5062, lng: 80.648 });
    expect(parseCoordinates('12.9 N 77.5 E')).toEqual({ lat: 12.9, lng: 77.5 });
    expect(parseCoordinates('99, 80')).toBeNull();
    expect(parseCoordinates('NH 16, Guntur')).toBeNull();
  });
});

describe('scoring', () => {
  it('adds incident penalties in seconds', () => {
    const s = scoreRoute(makeRoute(), [makeIncident()], settings);
    expect(s.cost).toEqual({ drivingS: 360, incidentsS: 420, totalS: 780 });
    expect(s.usable).toBe(true);
  });
  it('trusts unverified and old reports less, and ignores rejected ones', () => {
    const fresh = incidentPenaltyS(makeIncident(), NOW);
    expect(incidentPenaltyS(makeIncident({ verification: 'unverified' }), NOW)).toBeCloseTo(fresh * 0.4);
    expect(incidentPenaltyS(makeIncident(), NOW + 90 * 60_000)).toBeCloseTo(fresh / Math.E);
    expect(scoreRoute(makeRoute(), [makeIncident({ verification: 'rejected' })], settings).cost.incidentsS).toBe(0);
  });
  it('ignores incidents away from the route or already resolved', () => {
    const away = makeIncident({ location: offsetPoint(lShapedPath()[10]!, 180, 200) });
    expect(incidentsOnRoute(makeRoute(), [away, makeIncident({ resolution: 'resolved' })])).toEqual([]);
  });
  it('a reported roadblock makes a route unusable at once, until it is over', () => {
    const roadblock = { category: 'road_closure', blocksRoad: true, verification: 'unverified' } as const;
    expect(scoreRoute(makeRoute(), [makeIncident(roadblock)], settings).usable).toBe(false);
    expect(scoreRoute(makeRoute(), [makeIncident({ ...roadblock, blocksRoad: false })], settings).usable).toBe(true);
    expect(scoreRoute(makeRoute(), [makeIncident({ ...roadblock, resolution: 'resolved' })], settings).usable).toBe(true);
  });
  it('ranks by each preference and puts unusable routes last', () => {
    const fast = scoreRoute(makeRoute({ id: 'fast', durationS: 300, distanceM: 5000, freeFlowS: 200 }), [], settings);
    const short = scoreRoute(makeRoute({ id: 'short', durationS: 400, distanceM: 3000, freeFlowS: 390 }), [], settings);
    const ids = (p: Parameters<typeof rankRoutes>[1], list = [fast, short]) => rankRoutes(list, p).map((s) => s.route.id);
    expect(ids('fastest')).toEqual(['fast', 'short']);
    expect(ids('shortest')).toEqual(['short', 'fast']);
    expect(ids('least_congested')).toEqual(['short', 'fast']);
    expect(ids('fastest', [{ ...fast, usable: false }, short])).toEqual(['short', 'fast']);
  });
  it('applies the siren factor only to the traffic delay', () => {
    const r = makeRoute({ durationS: 600, freeFlowS: 400 });
    expect(scoreRoute(r, [], { ...settings, sirenDelayFactor: 0.5 }).cost.drivingS).toBe(500);
  });
  it('says why a preference is unavailable', () => {
    const caps = { liveTraffic: false, excludeAreas: true, speakableInstructions: true, speedLimits: false, storableRoutes: true };
    expect(preferenceBlocker('least_congested', caps)).toMatch(/live traffic/);
    expect(preferenceBlocker('least_congested', { ...caps, liveTraffic: true })).toBeNull();
    expect(preferenceBlocker('most_reliable', caps)).toMatch(/recorded trips/);
  });
  it('suggests a switch only for a real improvement or a blocked road', () => {
    const option = scoreRoute(makeRoute({ durationS: 900 }), [], settings);
    expect(findBetterRoute({ costS: 1000, blocked: false }, [option])).toBeNull(); // saves only 100 s
    expect(findBetterRoute({ costS: 1050, blocked: false }, [option])?.savingS).toBe(150);
    const long = scoreRoute(makeRoute({ durationS: 4700 }), [], settings);
    expect(findBetterRoute({ costS: 5000, blocked: false }, [long])).toBeNull(); // saves only 6%
    expect(findBetterRoute({ costS: 100, blocked: true }, [option])?.savingS).toBe(-800);
    expect(findBetterRoute({ costS: 9000, blocked: true }, [{ ...option, usable: false }])).toBeNull();
  });
  it('recognises duplicate routes', () => {
    expect(overlapShare(makeRoute(), makeRoute())).toBe(1);
    expect(overlapShare(makeRoute(), makeRoute({ path: lShapedPath().map((p) => ({ ...p, lat: p.lat + 1 })) }))).toBe(0);
  });
});

describe('navigation', () => {
  const drive = (route = makeRoute()) => {
    const tracker = new NavigationTracker(route, 'en-IN');
    const cumulative = cumulativeDistances(route.path);
    const events: NavEvent[] = [];
    let progress: NavProgress | undefined;
    for (let along = 0, at = NOW; along <= tracker.totalM; along += 14, at += 1000) {
      const r = tracker.update(simulatedFix(route, cumulative, along, 14, at));
      events.push(...r.events);
      progress = r.progress;
    }
    return { events, progress: progress!, said: events.flatMap((e) => (e.type === 'say' ? [e.text] : [])) };
  };
  it('announces each turn early and again at the turn, once each, then arrives', () => {
    const { events, said, progress } = drive();
    expect(said).toEqual([
      'In 400 metres, turn left onto Station Road.', 'Turn left onto Station Road.',
      'In 400 metres, turn right onto Ring Road.', 'Turn right onto Ring Road.',
      'You will arrive in 400 metres.',
    ]);
    expect(events.filter((e) => e.type === 'arrived')).toHaveLength(1);
    expect(events.some((e) => e.type === 'deviated')).toBe(false);
    expect(progress.arrived).toBe(true);
  });
  it('tells when a stop on the way is reached, once', () => {
    const { events } = drive(makeRoute({ stops: [{ id: 's1', pathIndex: 12 }, { id: 's2', pathIndex: 28 }] }));
    expect(events.flatMap((e) => (e.type === 'stop' ? [e.id] : []))).toEqual(['s1', 's2']);
  });
  it('turns round first when a block leaves no other way', () => {
    const line = (from: number, to: number) => Array.from({ length: Math.abs(to - from) / 50 + 1 }, (_, i) => offsetPoint(START, 90, from + Math.sign(to - from) * i * 50));
    const step = { instruction: 'Drive.', spoken: 'Drive.', road: null, roundaboutExit: null, durationS: 10 };
    const back = makeRoute({ path: line(400, 200), distanceM: 200, durationS: 20, maneuvers: [{ ...step, kind: 'depart', pathIndex: 0, distanceM: 200 }, { ...step, kind: 'arrive', pathIndex: 4, distanceM: 0 }] });
    const onward = makeRoute({ path: line(200, 0), distanceM: 200, durationS: 30, stops: [{ id: 's', pathIndex: 2 }], maneuvers: [{ ...step, kind: 'depart', pathIndex: 0, distanceM: 200 }, { ...step, kind: 'arrive', pathIndex: 4, distanceM: 0 }] });
    const both = turnRoundFirst(back, onward);
    expect(both).toMatchObject({ distanceM: 400, durationS: 50, stops: [{ id: 's', pathIndex: 6 }] });
    expect(both.path).toHaveLength(9);
    expect(both.maneuvers.map((m) => [m.kind, m.pathIndex])).toEqual([['uturn_right', 0], ['straight', 4], ['arrive', 8]]);
    expect(both.maneuvers[0]!.instruction).toBe('Turn round.');
    expect([90, 270, null].map((heading) => facing(onward, heading).maneuvers[0]!.instruction)).toEqual(['Turn round.', 'Drive.', 'Drive.']);
  });
  it('names a route by the road the others do not use', () => {
    const on = (roads: [string, number][]) => makeRoute({ mainRoads: roads.map(([name, distanceM]) => ({ name, distanceM })), maneuvers: roads.map(([road, distanceM]) => ({ kind: 'straight' as const, instruction: '', spoken: null, road, roundaboutExit: null, pathIndex: 0, distanceM, durationS: 1 })) });
    const a = on([['NH 16', 9000], ['Beach Road', 2000]]);
    const b = on([['NH 16', 9000], ['Port Road', 1500], ['Lane', 100]]);
    expect([tellingRoad(a, [a, b]), tellingRoad(b, [a, b]), tellingRoad(a), tellingRoad(a, [on([['NH 16', 1], ['Beach Road', 1]])])]).toEqual(['Beach Road', 'Port Road', 'NH 16', 'NH 16']);
  });
  it('closes only the road a roadblock is on', () => {
    const route = makeRoute({ path: [START, offsetPoint(START, 90, 1000)] });
    const at = (aside: number, blocksRoad: boolean) => incidentsOnRoute(route, [makeIncident({ blocksRoad, location: offsetPoint(offsetPoint(START, 90, 500), 0, aside) })]).length;
    expect([at(5, true), at(25, true), at(25, false)]).toEqual([1, 0, 1]);
  });
  it('does not skip a stop when the way back uses the same road', () => {
    // 2 km east to the stop, then back over the same road.
    const out = Array.from({ length: 41 }, (_, i) => offsetPoint(START, 90, i * 50));
    const route = makeRoute({ path: [...out, ...[...out].reverse().slice(1)], maneuvers: [], stops: [{ id: 's', pathIndex: 40 }] });
    const there = new NavigationTracker(route, 'en-IN');
    const first = there.update(fix(offsetPoint(offsetPoint(START, 90, 800), 180, 2), NOW, { headingDeg: 90 }));
    expect(first.progress.alongM).toBeCloseTo(800, -1);
    expect(first.events).toEqual([]);
    const back = new NavigationTracker(route, 'en-IN').update(fix(offsetPoint(START, 90, 800), NOW, { headingDeg: 270 }));
    expect(back.progress.alongM).toBeCloseTo(3200, -1);
  });
  it('says nothing when the provider does not allow speech', () => {
    const route = makeRoute();
    route.maneuvers = route.maneuvers.map((m) => ({ ...m, spoken: null }));
    expect(drive(route).said).toEqual([]);
  });
  it('reports progress part-way', () => {
    const { progress } = new NavigationTracker(makeRoute(), 'en-IN').update(fix(offsetPoint(START, 90, 1000), NOW));
    expect(progress.remainingM).toBeCloseTo(2600, -1);
    expect(progress.remainingS).toBeCloseTo(260, 0);
    expect(progress.next?.kind).toBe('left');
    expect(progress.nextInM).toBeCloseTo(1000, -1);
  });
  it('reports a deviation after three fixes, once, and the return', () => {
    const tracker = new NavigationTracker(makeRoute(), 'en-IN');
    const types: string[][] = [];
    const at = (n: number, north: number) => types.push(tracker.update(
      fix(offsetPoint(offsetPoint(START, 90, 500 + n * 14), 0, north), NOW + n * 1000)).events.map((e) => e.type).filter((e) => e !== 'say'));
    at(0, 0); at(1, 120); at(2, 120); at(3, 120); at(4, 120); at(5, 0);
    expect(types).toEqual([[], [], [], ['deviated'], [], ['back_on_route']]);
  });
  it('allows for poor GPS accuracy before calling a deviation', () => {
    const tracker = new NavigationTracker(makeRoute(), 'en-IN');
    const events = [1, 2, 3, 4, 5].flatMap((n) => tracker.update(
      fix(offsetPoint(offsetPoint(START, 90, 500 + n * 14), 0, 120), NOW + n * 1000, { accuracyM: 80 })).events);
    expect(events.some((e) => e.type === 'deviated')).toBe(false);
  });
  it('is not confused when the route doubles back beside itself', () => {
    const out = Array.from({ length: 21 }, (_, i) => offsetPoint(START, 90, i * 50));
    const back = [...out].reverse().map((p) => offsetPoint(p, 0, 8));
    const tracker = new NavigationTracker(makeRoute({ path: [...out, ...back], maneuvers: [] }), 'en-IN');
    let along = 0;
    for (let d = 0, t = 0; d <= 900; d += 15, t += 1000) {
      along = tracker.update(fix(offsetPoint(offsetPoint(START, 90, d), 0, 3), NOW + t)).progress.alongM;
      expect(along).toBeLessThan(d + 60);
    }
    expect(along).toBeCloseTo(900, -1);
  });
});

describe('formatting', () => {
  it('rounds like a road sign', () => {
    expect([34, 180, 449, 980, 1234, 40_300].map(formatDistance)).toEqual(['30 m', '200 m', '400 m', '1.0 km', '1.2 km', '40 km']);
    expect([20, 3599, 3600, 5880].map(formatDuration)).toEqual(['1 min', '1 h', '1 h', '1 h 38 min']);
  });
  it('builds spoken text in both languages', () => {
    expect(spokenAhead(510, 'Turn left.', 'left', 'en-IN')).toBe('In 500 metres, turn left.');
    expect(spokenAhead(510, 'बाएं मुड़ें।', 'left', 'hi-IN')).toBe('500 मीटर आगे, बाएं मुड़ें।');
  });
});

describe('commands', () => {
  it('rejects unknown commands and bad input', () => {
    expect(parseCommand('dropTables', {})).toHaveProperty('error');
    expect(parseCommand('constructor', {})).toHaveProperty('error');
    expect(parseCommand('reportIncident', { category: 'aliens' })).toHaveProperty('error');
    expect(parseCommand('setOrigin', { coordinates: { lat: 200, lng: 0 } })).toHaveProperty('error');
    expect(parseCommand('selectRoute', { option: 2 })).toEqual({ name: 'selectRoute', input: { option: 2 } });
  });
  it('changes the route at once, and asks only before ending a trip', () => {
    const at = (navigating: boolean, ...commands: Command[]) => commands.map((c) => needsConfirmation(c, { navigating }));
    const changes: Command[] = [
      { name: 'reportIncident', input: { category: 'road_closure', blocksRoad: true } }, { name: 'selectRoute', input: { option: 'next' } },
      { name: 'addStops', input: { places: ['Gajuwaka'] } }, { name: 'planTrip', input: { destination: 'the beach' } },
    ];
    expect(at(true, ...changes)).toEqual([false, false, false, false]);
    expect(at(true, { name: 'stopNavigation', input: {} }, { name: 'clearRoute', input: {} })).toEqual([true, true]);
    expect(at(false, { name: 'clearRoute', input: {} })).toEqual([false]);
  });
  it('describes every command as a tool with an object schema', () => {
    for (const tool of commandTools()) {
      expect(tool.description).not.toBe('');
      expect(tool.parameters).toMatchObject({ type: 'object' });
    }
  });
});

describe('fixed voice and text commands', () => {
  const ctx: IntentContext = { awaitingConfirmation: false, lastMentionedRoute: null };
  const read = (text: string, c = ctx) => {
    const i = interpret(text, c);
    return i.kind === 'command' ? [i.command.name, i.command.input] : i.kind;
  };

  // Every example in the project brief.
  it.each<[string, string, object]>([
    ['Find me an alternative route.', 'compareRoutes', {}],
    ['Show me the fastest route.', 'setPreference', { preference: 'fastest' }],
    ['Avoid traffic.', 'setPreference', { preference: 'least_congested' }],
    ['Take me to the nearest hospital.', 'findNearby', { kind: 'hospital', goToNearest: true }],
    ['Find me a route to the nearest hospital.', 'findNearby', { kind: 'hospital', goToNearest: true }],
    ['Use my current location.', 'setOrigin', { useCurrentLocation: true }],
    ['Change the map to satellite view.', 'setBaseStyle', { style: 'satellite' }],
    ['Show all reported roadblocks.', 'listIncidents', { onlyRoadblocks: true }],
    ["What's causing the delay?", 'getTrafficInformation', {}],
    ['How much longer will this route take?', 'getRouteInformation', {}],
    ['Start navigation.', 'startNavigation', {}],
    ['Stop navigation.', 'stopNavigation', {}],
    ['Report an accident at this location.', 'reportIncident', { category: 'road_accident' }],
    ['Compare the available routes.', 'compareRoutes', {}],
    ['Return to the original route.', 'selectRoute', { option: 'original' }],
    ['Is there another way?', 'compareRoutes', {}],
  ])('%s', (text, command, input) => expect(read(text)).toEqual([command, input]));

  it.each<[string, string, object]>([
    ['take me to Guntur railway station', 'setDestination', { query: 'Guntur railway station' }],
    ['start from Benz Circle', 'setOrigin', { query: 'Benz Circle' }],
    ['hide traffic', 'setMapLayer', { layer: 'traffic', visible: false }],
    ['turn on the bicycle layer', 'setMapLayer', { layer: 'bicycle', visible: true }],
    ['select the second route', 'selectRoute', { option: 2 }],
    ['take the second one', 'selectRoute', { option: 2 }],
    ['use the third one', 'selectRoute', { option: 3 }],
    ['take the first one', 'selectRoute', { option: 1 }],
    ['dark mode off', 'setTheme', { theme: 'light' }],
    ['turn on dark mode', 'setTheme', { theme: 'dark' }],
    ['take the second alternative', 'selectRoute', { option: 3 }],
    ['report major flooding', 'reportIncident', { category: 'flooding', severity: 'high' }],
    ['report a broken-down bus', 'reportIncident', { category: 'vehicle_obstruction' }],
    ['dark mode', 'setTheme', { theme: 'dark' }],
    ['show hospitals nearby', 'findNearby', { kind: 'hospital' }],
    ['recalculate', 'recalculateRoute', {}],
    ['where is NIMS Hyderabad', 'searchLocation', { query: 'NIMS Hyderabad' }],
    ['find routes', 'calculateRoutes', {}],
  ])('%s', (text, command, input) => expect(read(text)).toEqual([command, input]));

  it.each<[string, string, object]>([
    ['nearest police station', 'findNearby', { kind: 'police' }],
    ['Where is the nearest police station?', 'findNearby', { kind: 'police' }],
    ['take me to the closest police station', 'findNearby', { kind: 'police', goToNearest: true }],
    ['show fire stations', 'findNearby', { kind: 'fire_station' }],
    ['find petrol pumps near me', 'findNearby', { kind: 'fuel' }],
    ['nearest gas station', 'findNearby', { kind: 'fuel' }],
    ['i need a mechanic', 'findNearby', { kind: 'mechanic' }],
    ['is there a blood bank nearby', 'findNearby', { kind: 'blood_bank' }],
    ['any medical shops around here', 'findNearby', { kind: 'pharmacy' }],
    ['nearest ATM', 'findNearby', { kind: 'atm' }],
    ['puncture shop near me', 'findNearby', { kind: 'tyres' }],
    // A named place, a stop on the way and a map layer are something else.
    ['take me to Gajuwaka police station', 'setDestination', { query: 'Gajuwaka police station' }],
    ['stop at a petrol pump on the way', 'addStops', { places: ['a petrol pump'] }],
    ['show traffic', 'setMapLayer', { layer: 'traffic', visible: true }],
    ['switch to the bike', 'setVehicle', { vehicle: 'bike' }],
    ['change the vehicle to fire truck', 'setVehicle', { vehicle: 'fire_truck' }],
    ["I'm driving a police car now", 'setVehicle', { vehicle: 'police' }],
    ['use the car', 'setVehicle', { vehicle: 'car' }],
    ['ambulance mode', 'setVehicle', { vehicle: 'ambulance' }],
    ['show the bike layer', 'setMapLayer', { layer: 'bicycle', visible: true }],
    ['take me to the car showroom', 'setDestination', { query: 'car showroom' }],
  ])('%s', (text, command, input) => expect(read(text)).toEqual([command, input]));

  // The requests this version was built for, as they were asked.
  it.each<[string, string, object]>([
    ['hey i changed my mind lets take the other route', 'selectRoute', { option: 'next' }],
    ['hey i wanna go the beach from where i am but make sure the route goes through sabbavaram and then gajuwaka and the scindia', 'planTrip', { destination: 'beach', stops: ['sabbavaram', 'gajuwaka', 'scindia'] }],
    ['Take me to Simhachalam via Gopalapatnam', 'planTrip', { destination: 'Simhachalam', stops: ['Gopalapatnam'] }],
    ['add a stop at Gajuwaka', 'addStops', { places: ['Gajuwaka'] }],
    ['also go through Scindia first', 'addStops', { places: ['Scindia'], position: 'first' }],
    ['skip Gajuwaka', 'removeStop', { place: 'Gajuwaka' }],
    ['there is a roadblock ahead', 'reportIncident', { category: 'road_closure' }],
    ["There's a tree on the road, nobody can get past", 'reportIncident', { category: 'fallen_object', blocksRoad: true }],
    ['The roadblock ahead.', 'reportIncident', { category: 'road_closure' }],
    ['the road is blocked 500 metres ahead', 'reportIncident', { category: 'road_closure', blocksRoad: true, aheadM: 500 }],
    ['the roadblock is gone', 'clearIncident', {}],
    ['undo', 'undo', {}],
  ])('%s', (text, command, input) => expect(read(text)).toEqual([command, input]));

  it('leaves sentences with several wishes to the language model', () => {
    expect(['take the other route', 'nearest hospital', 'there is a roadblock ahead'].some(isInvolved)).toBe(false);
    expect(['take me to the beach but not on the highway', "don't go through Gajuwaka", 'go to the airport and stop at a petrol pump on the way there'].every(isInvolved)).toBe(true);
  });

  it('uses context for "select that one" and for yes and no', () => {
    expect(read('Select that one.')).toBe('ask');
    expect(read('Select that one.', { ...ctx, lastMentionedRoute: 3 })).toEqual(['selectRoute', { option: 3 }]);
    expect(read('yes', { ...ctx, awaitingConfirmation: true })).toBe('confirm');
    expect(read('no', { ...ctx, awaitingConfirmation: true })).toBe('cancel');
    expect(read('ignore it and carry on', { ...ctx, awaitingConfirmation: true })).toBe('cancel');
    expect(read('yes')).toBe('unknown');
  });

  it('keeps the route when asked to, and never takes that for a road being open again', () => {
    for (const said of ['keep this route', "I'll keep the current route", 'stay on this road', "let's stick with this one"]) expect(read(said)).toBe('cancel');
    expect(read('the roadblock is gone')).toEqual(['clearIncident', {}]);
    expect(['the road is open now', "there's no roadblock there anymore", 'that report was a mistake'].every(saysItIsGone)).toBe(true);
    expect(['keep this route', 'go around it', 'ignore that and drive on'].some(saysItIsGone)).toBe(false);
  });
});

describe('place names', () => {
  it('matches names that speech recognition spells differently', () => {
    // Real results from the speech model, which had no list of names.
    const heard: [string, string][] = [['Subavram', 'Sabbavaram'], ['Subbavrum', 'Sabbavaram'], ['Subbivrum', 'Sabbavaram'], ['Sindia', 'Scindia'], ['Gajjewaka', 'Gajuwaka'], ['Simhadralam', 'Simhachalam']];
    for (const [text, name] of heard) expect(soundsLike(text, name), `${text} for ${name}`).toBeGreaterThanOrEqual(SOUNDS_SAME);
  });
  it('keeps different places apart', () => {
    const different: [string, string][] = [['Gajuwaka', 'Sabbavaram'], ['Scindia', 'Simhachalam'], ['Yarada', 'Kancharapalem'], ['Madhurawada', 'Maddilapalem']];
    for (const [a, b] of different) expect(soundsLike(a, b), `${a} and ${b}`).toBeLessThan(SOUNDS_SAME);
  });
  it('knows a kind of place from a name', () => {
    expect([kindWord('the beach'), kindWord('nearest petrol pump'), kindWord('an ATM')]).toEqual(['beach', 'petrol pump', 'ATM']);
    expect([kindWord('Yarada Beach'), kindWord('Gajuwaka')]).toEqual([null, null]);
  });
  it('puts an extra stop where it adds the least distance', () => {
    const along = (m: number) => offsetPoint(START, 90, m);
    expect(cheapestPosition([START, along(2000), along(4000)], offsetPoint(along(3000), 0, 200))).toBe(2);
    expect(cheapestPosition([START, along(2000), along(4000)], offsetPoint(along(900), 0, 200))).toBe(1);
  });
});

describe('safeguards', () => {
  it('drops a reply containing a number the app never gave', () => {
    const facts = ['Route 2 takes 48 min and is 12.4 km.'];
    expect(isGrounded('Route 2 is quicker at 48 min.', facts)).toBe(true);
    expect(isGrounded('Route 2 takes about 45 min.', facts)).toBe(false);
    expect(isGrounded('It is quicker.', facts)).toBe(true);
  });
  it('puts a trip together that a model split in two', () => {
    const end = { id: 'a', name: 'setDestination', input: { query: 'RK Beach' } };
    const way = { id: 'b', name: 'addStops', input: { places: ['Gajuwaka'] } };
    expect(asOneTrip([way, end])).toEqual([{ id: 'a', name: 'planTrip', input: { destination: 'RK Beach', stops: ['Gajuwaka'] } }]);
    expect(asOneTrip([end])).toEqual([end]);
    expect(asOneTrip([way, { ...end, input: { useCurrentLocation: true } }])).toHaveLength(2);
  });
  it('knows whether someone wants to go there or only to know', () => {
    expect(['take me to the nearest hospital', 'I need to go to a police station'].every(wantsToGo)).toBe(true);
    expect(['where is the closest fire station', 'any petrol pump around here'].some(wantsToGo)).toBe(false);
    expect(['put me on the bike and then go to the closest blood bank', 'take us to the nearest fire station'].every(goesToNearest)).toBe(true);
    expect(['take me to the beach and stop at the nearest petrol pump', 'nearest hospital'].some(goesToNearest)).toBe(false);
  });
  it('never speaks Google content', () => {
    expect(maySpeak(['app', 'report'])).toBe(true);
    expect(maySpeak(['app', 'google'])).toBe(false);
  });
});

describe('roads above roads', () => {
  const at = (east: number, north = 0): LatLng => offsetPoint(offsetPoint(START, 90, east), 0, north);
  const piece = (path: LatLng[], where: RoadPiece['where'] = 'ground', over: Partial<RoadPiece> = {}): RoadPiece =>
    ({ path, kind: 'main', where, level: where === 'bridge' ? 1 : 0, oneway: true, ...over });
  // A short bridge crosses a street at 700 m, so the road has to climb before it. A lower road runs beside it from 400 m.
  const up = [at(0), at(660), at(700), at(740), at(1400)];
  const below = [at(0), at(400), at(440, -14), at(770, -14), at(1380, -14)];
  const flyover = raiseRoads([
    piece([at(0), at(400)]), piece([at(400), at(660)]), piece([at(660), at(740)], 'bridge'), piece([at(740), at(1400)]),
    piece([at(400), at(440, -14), at(770, -14), at(1380, -14)]),
    piece([at(700, -300), at(700, 300)], 'ground', { kind: 'street', oneway: false }),
  ]);

  it('lifts a flyover clear of the street below, with a slope on both sides', () => {
    const deck = flyover.decks.filter((d) => d.type === 'flyover');
    expect(deck.length).toBeGreaterThan(0);
    expect(Math.max(...deck.flatMap((d) => d.heights))).toBeGreaterThanOrEqual(6.5);
    expect(flyover.decks.some((d) => d.type === 'ramp')).toBe(true);
    // No step anywhere: a road climbs at most 7 percent.
    for (const d of flyover.decks) d.path.forEach((p, i) => {
      if (i) expect(Math.abs(d.heights[i]! - d.heights[i - 1]!)).toBeLessThan(0.09 * distanceM(p, d.path[i - 1]!) + 0.05);
    });
  });
  it('puts a route on the flyover or under it, and nothing in between', () => {
    const high = raisedParts(up, flyover.decks);
    expect(heightAt(high, 700)).toBeGreaterThan(6);
    expect(heightAt(high, 100)).toBe(0);
    expect(heightAt(raisedParts(below, flyover.decks), 700)).toBe(0);
    expect(levelHints(up, high, flyover.entries).map((h) => h.kind)).toEqual(['up']);
    expect(levelHints(below, raisedParts(below, flyover.decks), flyover.entries).map((h) => h.kind)).toEqual(['below']);
    // The street that crosses below has no choice to make.
    expect(levelHints([at(700, -300), at(700, 300)], [], flyover.entries)).toEqual([]);
  });
  it('keeps a bridge over water low, without a word about flyovers', () => {
    const river = raiseRoads([piece([at(0), at(600)]), piece([at(600), at(700)], 'bridge'), piece([at(700), at(1400)])]);
    expect(Math.max(0, ...river.decks.flatMap((d) => d.heights))).toBeLessThanOrEqual(5);
    expect(river.decks.some((d) => d.type === 'flyover')).toBe(false);
    expect(levelHints([at(0), at(1400)], raisedParts([at(0), at(600), at(700), at(1400)], river.decks), river.entries)).toEqual([]);
  });
  it('raises nothing where there is no bridge', () => {
    expect(raiseRoads([piece([at(0), at(600)]), piece([at(300, -100), at(300, 100)], 'tunnel', { level: -1 })])).toEqual({ decks: [], entries: [] });
  });
  it('tells the driver once, in time, after the turn itself', () => {
    const route = makeRoute();
    const tracker = new NavigationTracker(route, 'en-IN');
    tracker.setLevels([{ kind: 'up', alongM: 1200 }]);
    const cumulative = cumulativeDistances(route.path);
    const said: string[] = [];
    const shown: (string | null)[] = [];
    for (let i = 0; i < 18; i++) {
      const { progress, events } = tracker.update(fix(route.path[i]!, NOW + i * 7000));
      for (const e of events) if (e.type === 'say') said.push(e.text);
      shown.push(progress.level?.kind ?? null);
      if (progress.level) expect(progress.level.inM).toBeCloseTo(1200 - cumulative[i]!, -1);
    }
    expect(said.filter((t) => t === 'Take the flyover.')).toHaveLength(1);
    expect(shown.slice(0, 7).every((x) => x === null)).toBe(true);
    expect(shown.slice(9, 12)).toEqual(['up', 'up', 'up']);
    expect(shown.at(-1)).toBeNull();
  });
});

describe('vehicles and places nearby', () => {
  it('keeps emergency priority for emergency vehicles', () => {
    const open = { liveTraffic: false, excludeAreas: true, speakableInstructions: true, speedLimits: false, storableRoutes: true };
    expect(preferenceBlocker('emergency_priority', open, VEHICLES.fire_truck.emergency)).toBeNull();
    expect(preferenceBlocker('emergency_priority', open, VEHICLES.bike.emergency)).toMatch(/ambulances/);
    expect(preferenceBlocker('fastest', open, false)).toBeNull();
  });
  it('knows every kind by its own name, one or several', () => {
    for (const kind of NEARBY_KINDS) {
      const { label, plural, tags } = NEARBY[kind];
      expect(placeKind(`the nearest ${label}`)?.tags, label).toEqual(tags);
      expect(placeKind(plural)?.tags, plural).toEqual(tags);
      expect(read(`nearest ${label}`), label).toEqual({ kind });
      expect(read(`show ${plural}`), plural).toEqual({ kind });
    }
  });
  it('understands everyday wishes without a language model, as on a phone', () => {
    expect(read('where can I fix a flat tyre?')).toEqual({ kind: 'tyres' });
    expect(read('Where can we get petrol')).toEqual({ kind: 'fuel' });
    expect(read('I am really hungry')).toEqual({ kind: 'food' });
    expect(read('can we stop at a petrol bunk on the way')).toMatchObject({ command: { name: 'addStops', input: { places: ['a petrol bunk'] } } });
    expect(read('hide the restaurants')).toMatchObject({ command: { name: 'setMapLayer', input: { layer: 'places', visible: false } } });
    expect(read('show restaurants')).toEqual({ kind: 'food' });
  });
  const read = (text: string) => {
    const i = interpret(text, { awaitingConfirmation: false, lastMentionedRoute: null });
    return i.kind === 'command' && i.command.name === 'findNearby' ? i.command.input : i;
  };
});

describe('speed and speed limits', () => {
  const along = (from: LatLng, bearing: number, length = 400) => [from, offsetPoint(from, bearing, length / 2), offsetPoint(from, bearing, length)];
  const road = (path: LatLng[], kmh: number | null, over: Partial<RoadLimit> = {}): RoadLimit => ({ path, kmh, source: kmh === null ? null : 'police', type: 'other', size: 0, oneway: false, ...over });

  it('shows a recorded limit, and otherwise what the law allows that vehicle', () => {
    expect(limitFor({ kmh: 40, source: 'police', type: 'divided' }, 'ambulance')).toEqual({ kmh: 40, source: 'police' });
    expect(limitFor({ kmh: null, source: null, type: 'divided' }, 'car')).toEqual({ kmh: 100, source: null });
    expect(limitFor({ kmh: null, source: null, type: 'other' }, 'fire_truck')).toEqual({ kmh: 60, source: null });
    // A sign for cars does not let a lorry go faster than the law does.
    expect(limitFor({ kmh: 100, source: 'map', type: 'expressway' }, 'fire_truck').kmh).toBe(80);
  });
  it('tells a highway from the service road beside it', () => {
    const highway = road(along(START, 90), 50);
    const service = road(along(offsetPoint(START, 180, 12), 90), 40, { size: 3 });
    const crossing = road(along(offsetPoint(offsetPoint(START, 90, 100), 0, 200), 180), 30);
    const roads = [service, highway, crossing];
    const at = offsetPoint(START, 90, 100);
    expect(roadAt(roads, at, 90)).toBe(highway);
    expect(roadAt(roads, offsetPoint(at, 180, 12), 90)).toBe(service);
    // Between the two, it stays on the road it was on.
    expect(roadAt(roads, offsetPoint(at, 180, 7), 90, highway)).toBe(highway);
    expect(roadAt(roads, offsetPoint(at, 180, 7), 90, service)).toBe(service);
    expect(roadAt(roads, at, 180)).toBe(crossing);
    expect(roadAt(roads, offsetPoint(at, 0, 60), 90)).toBeNull();
  });
  it('does not take the opposite side of a divided road', () => {
    const there = road(along(START, 90), 80, { oneway: true });
    const back = road([...along(offsetPoint(START, 0, 9), 90)].reverse(), 60, { oneway: true });
    expect(roadAt([there, back], offsetPoint(offsetPoint(START, 90, 100), 0, 8), 90)).toBe(there);
  });
  it('uses the measured speed, else the distance since an earlier position', () => {
    const at = (m: number, s: number, over = {}) => ({ location: offsetPoint(START, 90, m), accuracyM: 8, headingDeg: null, speedMps: null, at: NOW + s * 1000, simulated: false, ...over });
    expect(speedOf(at(0, 0, { speedMps: 12 }), [])).toBe(12);
    expect(speedOf(at(0, 0), [])).toBeNull();
    expect(speedOf(at(60, 4), [at(0, 0), at(45, 3)])).toBeCloseTo(15, 1);
    // A position that wanders by a few metres is standing still, and a vague or jumping one says nothing.
    expect(speedOf(at(3, 4), [at(0, 0)])).toBe(0);
    expect(speedOf(at(60, 4, { accuracyM: 90 }), [at(0, 0)])).toBeNull();
    expect(speedOf(at(900, 4), [at(0, 0)])).toBeNull();
    expect(speedOf(at(60, 30), [at(0, 0)])).toBeNull();
  });
  it('warns only above the limit', () => {
    const limit = { kmh: 50, source: 'police' as const };
    expect([isOver(50, limit), isOver(51, limit), isOver(52, limit), isOver(90, null)]).toEqual([false, false, true, false]);
  });
  it('understands questions about speed, and the switches for signs on the map', () => {
    const read = (text: string) => { const i = interpret(text, { awaitingConfirmation: false, lastMentionedRoute: null }); return i.kind === 'command' ? i.command : i; };
    for (const text of ["What's the speed limit here?", 'how fast am I going', 'what is my speed', 'speed limit', 'am I driving too fast?']) expect(read(text), text).toMatchObject({ name: 'getSpeed' });
    expect(read('hide the speed limits')).toEqual({ name: 'setMapLayer', input: { layer: 'speed_limits', visible: false } });
    expect(read('show speed limit signs')).toEqual({ name: 'setMapLayer', input: { layer: 'speed_limits', visible: true } });
    expect(read('turn off the places')).toEqual({ name: 'setMapLayer', input: { layer: 'places', visible: false } });
    expect(read('show landmarks')).toEqual({ name: 'setMapLayer', input: { layer: 'places', visible: true } });
    expect(read('show petrol pumps')).toMatchObject({ name: 'findNearby', input: { kind: 'fuel' } });
    // Free wording about the signs is for the language model, not a question about speed.
    expect(read('put the speed limit signs back on')).not.toMatchObject({ name: 'getSpeed' });
    expect(read('how fast can I get there')).not.toMatchObject({ name: 'getSpeed' });
  });
});
