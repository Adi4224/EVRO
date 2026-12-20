import { describe, expect, it } from 'vitest';
import {
  answerFor, explainRide, judgeRules, lostTo, mergeAnswers, offsetPoint, packTrace, readPointLog, RideDetector, rideDistanceM, rideParts, unpackTrace, withAnswer,
  type LatLng, type MatchedPart, type RidePoint, type RiderAnswer, type RoadStretch, type SlowSpot,
} from '../src/index.ts';

const HOME = { lat: 17.74, lng: 83.23 };
const START = Date.UTC(2026, 11, 20, 12);

/** Drives north from HOME, one position a second. Each step is a speed in km/h and how long it lasts. */
function drive(steps: [kmh: number, seconds: number][], options: { tremble?: number; accuracyM?: number } = {}): RidePoint[] {
  const points: RidePoint[] = [];
  let m = 0;
  let at = START;
  for (const [kmh, seconds] of steps) {
    for (let s = 0; s < seconds; s++) {
      m += kmh / 3.6;
      at += 1000;
      const on = offsetPoint(HOME, 0, m);
      // GPS wanders a little, also when nothing moves.
      const off = options.tremble ? offsetPoint(on, (points.length * 137) % 360, options.tremble * Math.abs(Math.sin(points.length))) : on;
      points.push({ at, location: off, accuracyM: options.accuracyM ?? 6, headingDeg: 0, speedMps: kmh / 3.6 });
    }
  }
  return points;
}

function detect(points: RidePoint[]): { rides: RidePoint[][]; detector: RideDetector } {
  const detector = new RideDetector();
  const rides = points.flatMap((p) => { const { ended } = detector.add(p); return ended ? [ended] : []; });
  return { rides, detector };
}

describe('finding rides', () => {
  it('starts by itself and keeps the beginning', () => {
    const points = drive([[0, 60], [30, 300]]);
    const { detector } = detect(points);
    const first = detector.current![0]!;
    expect((first.at - START) / 1000).toBeLessThan(62);
    expect(rideDistanceM(detector.finish()!)).toBeGreaterThan(2400);
  });
  it('ends after eight minutes without driving, and leaves out the walk from the parking place', () => {
    const { rides, detector } = detect(drive([[35, 300], [5, 600], [0, 60]]));
    expect(rides).toHaveLength(1);
    expect((rides[0]!.at(-1)!.at - START) / 1000).toBeCloseTo(300, -1);
    expect(detector.current).toBeNull();
  });
  it('does not take a walk or a drive around the corner for a ride', () => {
    expect(detect(drive([[5, 1800]])).detector.current).toBeNull();
    expect(detect(drive([[20, 60], [0, 500]])).rides).toHaveLength(0);
  });
  it('stays with a ride through a long jam', () => {
    const jam: [number, number][] = Array.from({ length: 20 }, () => [[0, 70], [11, 8]] as [number, number][]).flat();
    const { rides, detector } = detect(drive([[35, 200], ...jam, [35, 200]]));
    expect(rides).toHaveLength(0);
    expect(detector.finish()!.length).toBeGreaterThan(1900);
  });
  it('ends a ride when positions stop coming, and goes on with one after a reload', () => {
    const points = drive([[30, 300]]);
    const later = { ...points.at(-1)!, at: points.at(-1)!.at + 3600_000 };
    expect(detect([...points, later]).rides).toHaveLength(1);
    const detector = new RideDetector();
    detector.resume(points.slice(0, 200));
    points.slice(200).forEach((p) => detector.add(p));
    expect(detector.finish()).toHaveLength(300);
  });
  it('drops positions that are far off', () => {
    expect(detect(drive([[30, 300]], { accuracyM: 400 })).detector.current).toBeNull();
  });
});

describe('the length of a ride', () => {
  it('is not made longer by trembling positions', () => {
    const length = rideDistanceM(drive([[32, 900]], { tremble: 5 }));
    expect(Math.abs(length / 8000 - 1)).toBeLessThan(0.015);
  });
});

describe('the stored form', () => {
  it('gives back the same ride, without rounding adding up', () => {
    const points = drive([[33, 2000]], { tremble: 4 });
    points[5] = { ...points[5]!, speedMps: null, headingDeg: null };
    const back = unpackTrace(JSON.parse(JSON.stringify(packTrace(points))) as ReturnType<typeof packTrace>);
    expect(back).toHaveLength(points.length);
    for (const [i, p] of points.entries()) {
      expect(Math.abs(back[i]!.location.lat - p.location.lat)).toBeLessThan(1e-6);
      expect(Math.abs(back[i]!.at - p.at)).toBeLessThanOrEqual(50);
    }
    expect(back[5]).toMatchObject({ speedMps: null, headingDeg: null });
    expect(JSON.stringify(packTrace(points)).length / points.length).toBeLessThan(25);
  });
  it('reads what the phone wrote down, and leaves out a line that was cut off', () => {
    const log = '1797768294000,17.747449,83.246315,6.5,8.25,90\n1797768295000,17.747450,83.246320,7.0,,\n1797768296000,17.7474';
    const whole = '1797768297000,17.747450,83.246320,7.0,8.00,90\n';
    expect(readPointLog(log)).toEqual([
      { at: 1797768294000, location: { lat: 17.747449, lng: 83.246315 }, accuracyM: 6.5, speedMps: 8.25, headingDeg: 90 },
      { at: 1797768295000, location: { lat: 17.74745, lng: 83.24632 }, accuracyM: 7, speedMps: null, headingDeg: null },
    ]);
    expect(readPointLog('')).toEqual([]);
    // Cut off anywhere, a line must not lend its digits to the one after it.
    for (let cut = 1; cut < whole.length - 1; cut++) {
      for (const p of readPointLog(whole.slice(0, cut) + whole)) expect([p.at, p.location.lat, p.location.lng]).toEqual([1797768297000, 17.74745, 83.24632]);
    }
  });
  it('splits where positions are missing, but not where the vehicle stood', () => {
    const points = drive([[30, 100], [0, 200], [30, 100]]);
    expect(rideParts(points)).toHaveLength(1);
    expect(rideParts(points.filter((_, i) => i < 50 || i > 350))).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- Traffic or a signal

const at = (m: number): LatLng => offsetPoint(HOME, 0, m);
/** A main road north with a side street every 100 m, which hold nobody up, and the junctions that are asked for. */
const road = (lengthM: number, junctions: Record<number, 'signal' | 'crossing'> = {}, piece: Partial<RoadStretch> = {}): RoadStretch[] =>
  Array.from({ length: lengthM / 100 }, (_, i) => ({
    wayId: i, name: 'Main Road', roadClass: 'primary', from: at(i * 100), to: at((i + 1) * 100), fromM: i * 100, toM: (i + 1) * 100,
    typicalKmh: 25, limitKmh: null, raised: false, lanes: 2, density: 8, junction: junctions[(i + 1) * 100] ?? null, whole: true, ...piece,
  }));
/** Stands in for the road service: how far north each position is. */
function onRoad(points: RidePoint[], pieces: RoadStretch[]): MatchedPart[] {
  return rideParts(points).map((part) => ({ pieces, along: part.map((p) => ((p.location.lat - HOME.lat) * Math.PI / 180) * 6_371_008.8) }));
}
const explain = (points: RidePoint[], pieces: RoadStretch[]) => explainRide(points, onRoad(points, pieces));
const to = (m: number, kmh = 36): [number, number] => [kmh, Math.round(m / (kmh / 3.6))];

describe('why a ride was slow', () => {
  it('calls a slow stretch between junctions traffic', () => {
    const { slow } = explain(drive([to(540), [4, 90], to(900)], { tremble: 3 }), road(3000));
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatchObject({ cause: 'traffic', road: 'Main Road' });
    expect(slow[0]!.seconds).toBeGreaterThan(80);
  });
  it('calls a wait in front of a signal or a crossing a signal', () => {
    for (const junction of ['signal', 'crossing'] as const) {
      const { slow } = explain(drive([to(580), [0, 70], to(900)], { tremble: 3 }), road(3000, { 600: junction }));
      expect(slow.map((s) => s.cause)).toEqual(['signal']);
    }
  });
  it('does not take a side street for a signal', () => {
    expect(explain(drive([to(590), [0, 70], to(900)]), road(3000)).slow.map((s) => s.cause)).toEqual(['traffic']);
  });
  it('calls it traffic when the wait or the queue at a signal is too long for one change', () => {
    expect(explain(drive([to(580), [0, 260], to(900)]), road(3000, { 600: 'signal' })).slow.map((s) => s.cause)).toEqual(['traffic']);
    expect(explain(drive([to(250), [7, 170], to(900)]), road(3000, { 600: 'signal' })).slow.map((s) => s.cause)).toEqual(['traffic']);
  });
  it('calls a long stand away from a junction a stop, and keeps it apart from traffic', () => {
    const { slow } = explain(drive([to(540), [0, 300], to(900)], { tremble: 3 }), road(3000));
    expect(slow.map((s) => s.cause)).toEqual(['stop']);
    expect(lostTo(slow, 'traffic')).toBe(0);
  });
  it('ignores short braking, setting off and parking', () => {
    expect(explain(drive([[3, 30], to(700), [6, 8], to(700), [3, 30]]), road(3000)).slow).toEqual([]);
  });
  it('knows that slow is normal on a small street', () => {
    const steps: [number, number][] = [to(300, 14), [12, 60], to(500, 14)];
    expect(explain(drive(steps), road(1500, {}, { roadClass: 'residential' })).slow).toEqual([]);
    expect(explain(drive(steps), road(1500)).slow.length).toBeGreaterThan(0);
  });
  it('gives each stretch its time, with the waits inside it', () => {
    const points = drive([to(580), [0, 70], to(900)], { tremble: 2 });
    const { pieces } = explain(points, road(3000, { 600: 'signal' }));
    const total = pieces.reduce((sum, p) => sum + p.seconds, 0);
    expect(total).toBeGreaterThan(190);
    expect(total).toBeLessThanOrEqual(points.length);
    const waited = pieces.find((p) => p.junction === 'signal')!;
    expect(waited.seconds).toBeGreaterThan(70);
    expect(waited.signalS).toBeGreaterThan(60);
    expect(pieces.filter((p) => p !== waited).every((p) => p.signalS === 0 && p.seconds < 13)).toBe(true);
    // The last stretch was not driven to its end.
    expect(pieces.at(-1)!.to.lat).toBeLessThan(at(1490).lat);
  });
  it('gives nothing for a ride that is on no road', () => {
    const points = drive([to(900)]);
    expect(explainRide(points, [{ pieces: [], along: [] }])).toMatchObject({ pieces: [], slow: [] });
  });
});

describe('what the rider says about a slow spot', () => {
  const spot = (second: number, seconds: number, cause: SlowSpot['cause'] = 'traffic'): SlowSpot => ({ cause, from: START + second * 1000, seconds, lengthM: 20, at: HOME, road: null });
  const jam = spot(100, 60);
  const light = spot(400, 40, 'signal');

  it('counts before the rule, without changing what the rule said', () => {
    const answers = withAnswer([], jam, 'signal', 1);
    expect([lostTo([jam, light], 'traffic', answers), lostTo([jam, light], 'signal', answers)]).toEqual([0, 100]);
    expect([lostTo([jam, light], 'traffic'), jam.cause]).toEqual([60, 'traffic']);
  });
  it('can be changed and taken back, and leaves the other answers alone', () => {
    let answers = withAnswer(withAnswer([], light, 'signal', 1), jam, 'stop', 2);
    answers = withAnswer(answers, jam, 'other', 3);
    expect(answers.map((a) => a.cause)).toEqual(['other', 'signal']);
    expect(withAnswer(answers, jam, null, 4).map((a) => a.cause)).toEqual(['signal']);
  });
  it('still belongs to a spot that new rules draw a little differently, but not to a much longer one', () => {
    const answers = withAnswer([], jam, 'signal', 1);
    expect(answerFor(spot(95, 75), answers)?.cause).toBe('signal');
    expect(answerFor(spot(90, 300), answers)).toBeNull();
    expect(answerFor(spot(161, 60), answers)).toBeNull();
  });
  it('shows how often the rule was right, counting only what was checked', () => {
    const answers = withAnswer(withAnswer([], jam, 'signal', 1), light, 'signal', 2);
    expect(judgeRules([jam, light, spot(700, 30)], answers)).toEqual({ answered: 2, right: 1 });
  });
  it('keeps the answers from two devices', () => {
    const before = withAnswer([], light, 'signal', 1);
    const phone = withAnswer(before, jam, 'stop', 2);
    const laptop = withAnswer(withAnswer(before, light, 'traffic', 3), spot(700, 30), 'other', 3);
    const causes = (answers: RiderAnswer[]) => answers.map((a) => a.cause);
    expect(causes(mergeAnswers(before, phone, laptop))).toEqual(['stop', 'traffic', 'other']);
    expect(causes(mergeAnswers(before, [], laptop))).toEqual(['traffic', 'other']);
    expect(causes(mergeAnswers(before, [], before))).toEqual([]);
  });
});
