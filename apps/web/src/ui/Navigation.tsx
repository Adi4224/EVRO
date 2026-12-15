import { useMemo, useState } from 'react';
import { ChevronUp, LoaderCircle, LocateFixed, Route as RouteIcon, Split, TriangleAlert, Volume2, VolumeX, X } from 'lucide-react';
import { cumulativeDistances, distanceParts, formatClock, formatDistance, formatDuration, LEVEL_LABEL, MANEUVER_LABEL, tellingRoad } from '@evro/core';
import { declineSuggestion, differenceText, leaveRoute, otherChoices, pointAhead, recalculate, turnsRound } from '../services/navigation.ts';
import { stopSpeaking } from '../services/voice.ts';
import { get, notify, set, setMuted, useApp } from '../state.ts';
import { act, IconButton, LevelArrow, ManeuverArrow, MicButton, Road } from './common.tsx';

/** The next maneuver as an overhead highway sign. The same in both themes, as on the road. */
export function Gantry() {
  const nav = useApp((s) => s.nav);
  if (!nav) return null;
  if (nav.arrived) {
    return (
      <div className="gantry"><div className="sign-plate is-arrived"><ManeuverArrow kind="arrive" /><div className="sign-text"><strong className="sign-distance">You have arrived</strong><ArrivedAt /></div></div></div>
    );
  }
  const p = nav.progress;
  if (!p) return <div className="gantry"><div className="sign-plate"><div className="sign-text"><span className="sign-road">Waiting for your position</span></div></div></div>;
  if (p.offRoute) return <div className="gantry"><div className="sign-plate is-off"><TriangleAlert size={44} /><div className="sign-text"><strong className="sign-road">Not on the route</strong><span>Directions continue when you are back on it.</span></div></div></div>;
  const next = p.next;
  if (!next) return null;
  const { value, unit } = distanceParts(p.nextInM);
  return (
    <div className="gantry" role="region" aria-label="Next turn">
      <div className="sign-plate">
        <ManeuverArrow kind={next.kind} exit={next.roundaboutExit} />
        <div className="sign-text">
          <strong className="sign-distance">{value}<small>{unit}</small></strong>
          <span className="sign-road">{next.road && next.kind !== 'arrive' && next.kind !== 'stop' ? <><span className="visually-hidden">{MANEUVER_LABEL[next.kind]} onto </span><Road name={next.road} /></> : next.kind === 'arrive' ? 'Destination' : next.instruction}</span>
        </div>
      </div>
      {/* Which level to be on comes first: at that speed there is no second chance. */}
      {p.level ? <div className="sign-then is-level"><LevelArrow kind={p.level.kind} /><span>{LEVEL_LABEL[p.level.kind]}</span></div>
        : p.then && <div className="sign-then"><span>Then</span><ManeuverArrow kind={p.then.kind} exit={p.then.roundaboutExit} /><span>{MANEUVER_LABEL[p.then.kind].toLowerCase()}</span></div>}
    </div>
  );
}

function ArrivedAt() {
  const destination = useApp((s) => s.destination);
  return <span className="sign-road">{destination?.name}</span>;
}

/** Other ways to go on from here. Tap one, or say its number. */
export function SuggestionCard() {
  const nav = useApp((s) => s.nav);
  const suggestion = nav?.suggestion;
  const [busy, setBusy] = useState(false);
  if (!suggestion) return null;
  const { reason, options } = suggestion;
  const roads = options.map((o) => tellingRoad(o.route, otherChoices(nav!)));
  const wait = async (work: Promise<unknown>) => {
    setBusy(true);
    await work.catch((e: Error) => notify(e.message, 'problem'));
    setBusy(false);
  };
  return (
    <div className={`suggestion is-${reason}`} role="alert">
      <div><strong>{suggestion.title}</strong><p>{suggestion.detail}</p></div>
      {options.length > 0 && (
        <ol className="options">
          {options.map(({ route, differenceS }, i) => (
            <li key={route.id}>
              <button type="button" disabled={busy} onClick={() => void wait(act({ name: 'selectRoute', input: { option: i + 1 } }))}>
                <b>{i + 1}</b>
                <span className="option-way"><span>{turnsRound(route) && 'Turn round, '}{roads[i] ? <>via <Road name={roads[i]} /></> : 'Local roads'}</span><small>{formatDistance(route.distanceM)}</small></span>
                <span className="option-time"><strong>{formatDuration(route.durationS)}</strong><small className={differenceS > 45 ? 'is-longer' : differenceS < -45 ? 'is-quicker' : ''}>{differenceText(differenceS)}</small></span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="row">
        <button type="button" className="button" onClick={declineSuggestion}>{options.length ? 'Keep this route' : 'Dismiss'}</button>
        {reason === 'off_route' && <button type="button" className="button is-primary" disabled={busy} onClick={() => void wait(recalculate())}>{busy ? 'Calculating' : 'Find a new route'}</button>}
      </div>
    </div>
  );
}

/** The place to pass next, with the distance still to drive to it. */
function NextStop() {
  const nav = useApp((s) => s.nav);
  const via = useApp((s) => s.via);
  const stop = via.find((v) => !v.done);
  const on = nav?.route.stops.find((x) => x.id === stop?.id);
  const at = useMemo(() => (nav && on ? cumulativeDistances(nav.route.path)[on.pathIndex] ?? 0 : 0), [nav?.route, on]);
  if (!nav?.progress || nav.arrived || !stop || !on) return null;
  return <div className="next-stop"><span className="stop-pin">{via.indexOf(stop) + 1}</span><span>{stop.name}</span><b>{formatDistance(Math.max(0, at - nav.progress.alongM))}</b></div>;
}

const LIMIT_SOURCE = { police: 'Speed limit set by the city police', map: 'Speed limit in OpenStreetMap' };

/** How fast the vehicle goes, beside the sign that applies there. */
export function SpeedPlate() {
  const speed = useApp((s) => s.speed);
  if (!speed || (speed.kmh === null && !speed.limit)) return null;
  const { kmh, limit, over } = speed;
  const rule = limit && (limit.source ? LIMIT_SOURCE[limit.source] : 'No limit is recorded here. This is the most the law allows on such a road');
  return (
    <div className={`speed${over ? ' is-over' : ''}`} role="group" aria-label="Speed">
      <span className="speed-now"><strong>{kmh ?? '\u2013'}</strong><small>km/h</small></span>
      {limit && <span className={`speed-limit${limit.source ? '' : ' is-legal'}`} role="img" title={rule!} aria-label={`${rule}: ${limit.kmh} km/h`}>{limit.kmh}</span>}
    </div>
  );
}

const SPEEDS = [1, 5, 15];

export function TripBar() {
  const nav = useApp((s) => s.nav);
  const muted = useApp((s) => s.voice.muted);
  const [searching, setSearching] = useState(false);
  if (!nav) return null;
  const p = nav.progress;
  const patch = (change: object) => set({ nav: { ...get().nav!, ...change } });
  // The road in front is what a driver reports, so that is already filled in.
  const report = () => set({ tab: 'incidents', sheet: 'high', draft: { category: 'road_closure', severity: 'high', description: '', location: pointAhead(250), blocksRoad: true } });
  const others = async () => { setSearching(true); await act({ name: 'compareRoutes', input: {} }); setSearching(false); };

  return (
    <div className="trip" role="region" aria-label="Trip">
      <div className="trip-top">
        {p?.currentRoad && !nav.arrived && <div className="trip-road"><Road name={p.currentRoad} /></div>}
        <NextStop />
      </div>
      <div className="trip-row">
      {!nav.arrived && <SpeedPlate />}
      <div className="trip-bar">
        {p && !nav.arrived ? (
          <button type="button" className="trip-facts" aria-label="Show directions and stops" title="Show directions and stops" onClick={() => set((s) => ({ tab: 'route', sheet: s.sheet === 'low' ? 'high' : 'low' }))}>
            <strong>{formatDuration(p.remainingS)}<ChevronUp size={20} /></strong>
            <span><b>{formatDistance(p.remainingM)}</b> to go</span>
            <span><b>{formatClock(new Date(Date.now() + p.remainingS * 1000))}</b> arrival</span>
          </button>
        ) : <div className="trip-facts"><strong>{nav.arrived ? 'Trip finished' : 'Starting'}</strong></div>}
        <div className="trip-actions">
          {!nav.arrived && (
            <>
              {nav.following
                ? <IconButton label="Show the whole route" onClick={() => void act({ name: 'showRouteOverview', input: {} })}><RouteIcon size={22} /></IconButton>
                : <IconButton label="Follow the vehicle" className="is-accent" onClick={() => patch({ following: true })}><LocateFixed size={22} /></IconButton>}
              <IconButton label={muted ? 'Turn spoken directions on' : 'Turn spoken directions off'} pressed={muted} onClick={() => { if (!muted) stopSpeaking(); setMuted(!muted); }}>{muted ? <VolumeX size={22} /> : <Volume2 size={22} />}</IconButton>
              <IconButton label="Other routes from here" disabled={searching} onClick={() => void others()}>{searching ? <LoaderCircle className="spin" size={22} /> : <Split size={22} />}</IconButton>
              <IconButton label="Report a roadblock or incident" className="is-report" onClick={report}><TriangleAlert size={22} /></IconButton>
              <MicButton />
            </>
          )}
          <button type="button" className="button is-end" onClick={() => void act({ name: 'stopNavigation', input: {} })}><X size={20} />{nav.arrived ? 'Close' : 'End'}</button>
        </div>
      </div>
      </div>
      {nav.simulated && !nav.arrived && (
        <div className="trip-practice">
          <span className="only-wide">Simulated vehicle</span>
          {SPEEDS.map((x) => <button key={x} type="button" aria-pressed={nav.speedFactor === x} onClick={() => patch({ speedFactor: x })}>{x}×<span className="only-wide">&nbsp;speed</span></button>)}
          <button type="button" onClick={leaveRoute}>Leave the route</button>
        </div>
      )}
    </div>
  );
}
