import { Fragment, useState } from 'react';
import { ChevronDown, LoaderCircle, Navigation, ShieldCheck, TriangleAlert } from 'lucide-react';
import {
  CATEGORY_LABEL, formatClock, formatDistance, formatDuration, preferenceBlocker, PREFERENCE_LABEL, tellingRoad, VEHICLES,
  type Route, type RoutePreference, type ScoredRoute,
} from '@evro/core';
import { rankedRoutes, selectedRoute, setPractice, useApp } from '../state.ts';
import { act, ManeuverArrow, Road, Sign, Switch, useIsPhone } from './common.tsx';
import { Nearby } from './Nearby.tsx';
import { Stops } from './Stops.tsx';
import { VehicleBays } from './VehicleBays.tsx';

const PREFERENCES: RoutePreference[] = ['fastest', 'shortest', 'emergency_priority', 'least_congested', 'most_reliable'];

export function RoutePanel() {
  const s = useApp();
  const list = rankedRoutes(s);
  const chosen = selectedRoute(s);
  const [starting, setStarting] = useState(false);
  // A phone shows only the top of the panel, and there the routes matter more.
  const vehicleLast = useIsPhone() && list.length > 0;

  if (s.nav) {
    return (
      <section className="panel-body" aria-label="Directions">
        {!s.nav.arrived && <><Stops /><Nearby /></>}
        <h2>Directions</h2>
        {s.nav.arrived ? <p className="empty">You have arrived. Close the trip to plan another route.</p>
          : <Directions route={s.nav.route} next={s.nav.progress?.next ? { pathIndex: s.nav.progress.next.pathIndex, inM: s.nav.progress.nextInM } : { pathIndex: 0, inM: 0 }} />}
      </section>
    );
  }
  const start = async () => { setStarting(true); await act({ name: 'startNavigation', input: {} }); setStarting(false); };

  return (
    <section className="panel-body" aria-label="Plan a route">
      {!vehicleLast && <VehicleBays />}
      <Stops />
      <Nearby />

      {s.routeStatus === 'loading' && <RouteSkeleton />}
      {s.routeStatus === 'error' && (
        <div className="message is-problem" role="alert">
          <p>{s.routeError}</p>
          <button type="button" className="button" onClick={() => void act({ name: 'calculateRoutes', input: {} })}>Try again</button>
        </div>
      )}
      {list.length > 0 && chosen && (
        <>
          <Preferences />
          {s.closuresAvoided > 0 && <p className="message is-good"><ShieldCheck size={19} />Goes around {s.closuresAvoided === 1 ? 'a reported roadblock' : `${s.closuresAvoided} reported roadblocks`}</p>}
          {s.closuresUnavoidable && <p className="message is-problem" role="alert"><TriangleAlert size={19} />No route avoids every roadblock. Blocked routes are marked.</p>}
          <ol className="routes" aria-label="Routes">
            {list.map((r, i) => (
              <RouteOption key={r.route.id} scored={r} others={list.map((x) => x.route)} position={i + 1} longestS={Math.max(...list.map((x) => x.route.durationS))}
                quickestS={Math.min(...list.map((x) => x.route.durationS))} selected={r === chosen} />
            ))}
          </ol>
          {s.moreRoutesComing ? <p className="note looking"><LoaderCircle className="spin" size={16} />Looking for other ways through these stops</p>
            : list.length === 1 && <p className="note">The routing service found no other sensible route.</p>}
          <button type="button" className={`start${s.nearby ? ' is-below' : ''}`} disabled={starting || !chosen.usable} onClick={() => void start()}>
            <Navigation size={22} fill="currentColor" />{!chosen.usable ? 'Road blocked on this route' : starting ? 'Finding your position' : s.practice ? 'Start practice drive' : 'Start navigation'}
          </button>
          {vehicleLast && <VehicleBays />}
          <Switch label="Practice mode" hint="Drives the route with a simulated vehicle" checked={s.practice} onChange={setPractice} />
          <p className="note">{chosen.route.provenance.freshness === 'live'
            ? `Times include live traffic as of ${formatClock(new Date(chosen.route.provenance.asOf))}.`
            : 'Times use typical road speeds. This map version has no live traffic.'}</p>
          <details className="directions-box">
            <summary>Directions<ChevronDown size={18} /></summary>
            <Directions route={chosen.route} />
          </details>
        </>
      )}
    </section>
  );
}

function Preferences() {
  const preference = useApp((s) => s.preference);
  const capabilities = useApp((s) => s.config!.capabilities);
  const { emergency } = VEHICLES[useApp((s) => s.vehicle)];
  return (
    <div className="chips" role="radiogroup" aria-label="Order routes by">
      {PREFERENCES.filter((p) => emergency || p !== 'emergency_priority').map((p) => {
        const blocked = preferenceBlocker(p, capabilities);
        return (
          <button key={p} type="button" role="radio" className="chip" aria-checked={p === preference} aria-disabled={blocked !== null} title={blocked ?? undefined}
            onClick={() => void act({ name: 'setPreference', input: { preference: p } })}>{PREFERENCE_LABEL[p]}</button>
        );
      })}
    </div>
  );
}

function RouteOption({ scored, others, position, longestS, quickestS, selected }: { scored: ScoredRoute; others: Route[]; position: number; longestS: number; quickestS: number; selected: boolean }) {
  const { route, incidents, usable } = scored;
  const slower = route.durationS - quickestS;
  // The road only this route uses comes first, so the choices do not all read the same.
  const roads = [...new Set([tellingRoad(route, others), ...route.mainRoads.map((r) => r.name)])].filter((r) => r !== null).slice(0, 2);
  const traits = [
    route.isShortestOption && 'Shortest distance',
    route.hasToll && 'Has tolls',
    route.hasFerry && 'Uses a ferry',
    scored.congestionRatio !== null && (scored.congestionRatio > 1.4 ? 'Heavy traffic' : scored.congestionRatio > 1.15 ? 'Some traffic' : 'Traffic is light'),
  ].filter(Boolean);
  return (
    <li>
      <button type="button" className={`route${selected ? ' is-selected' : ''}${usable ? '' : ' is-blocked'}`} aria-pressed={selected}
        onClick={() => void act({ name: 'selectRoute', input: { option: position } })}>
        <span className="route-top">
          <span className="route-position">{position}</span>
          <span className="route-time">{formatDuration(route.durationS)}</span>
          <span className="route-compare">{slower === 0 ? 'Quickest' : slower < 45 ? 'About the same' : `+${formatDuration(slower)}`}</span>
          <span className="route-facts"><b>{formatDistance(route.distanceM)}</b><br />arrive {formatClock(new Date(Date.now() + route.durationS * 1000))}</span>
        </span>
        <RoadStrip scored={scored} share={route.durationS / longestS} />
        <span className="route-roads">
          {roads.length ? <>via {roads.map((name, i) => <Fragment key={name}>{i > 0 && 'and '}<Road name={name} /></Fragment>)}</> : 'Local roads'}
        </span>
        {traits.length > 0 && <span className="route-traits">{traits.map((t) => <span key={String(t)}>{t}</span>)}</span>}
        {incidents.map(({ incident, alongM }) => (
          <span className="route-incident" key={incident.id}>
            <Sign incident={incident} />{CATEGORY_LABEL[incident.category]} {formatDistance(alongM)} from the start
          </span>
        ))}
      </button>
    </li>
  );
}

/** The route pulled straight. Its length is the driving time, so routes compare at a glance. */
function RoadStrip({ scored: { route, incidents, usable }, share }: { scored: ScoredRoute; share: number }) {
  return (
    <span className="strip" style={{ width: `${Math.max(30, share * 100)}%` }} aria-hidden="true">
      <span className={`strip-road${usable ? '' : ' is-blocked'}`}>
        {route.congestion.filter((c) => c.level !== 'normal').map((c) => (
          <i key={c.fromIndex} className={`is-${c.level}`} style={{ left: `${(c.fromIndex / (route.path.length - 1)) * 100}%`, right: `${100 - (c.toIndex / (route.path.length - 1)) * 100}%` }} />
        ))}
      </span>
      {incidents.map(({ incident, alongM }) => <span key={incident.id} className="strip-sign" style={{ left: `${Math.min(97, Math.max(3, (alongM / route.distanceM) * 100))}%` }}><Sign incident={incident} /></span>)}
    </span>
  );
}

function RouteSkeleton() {
  return <div className="skeleton" role="status" aria-label="Finding routes"><i /><i /><i /></div>;
}

/**
 * When planning, each distance is how far to go after the turn. While driving
 * (`next` is set) it is how far until the turn, to match the sign on the map.
 */
export function Directions({ route, next }: { route: Route; next?: { pathIndex: number; inM: number } }) {
  const steps = route.maneuvers.filter((m) => !next || m.pathIndex >= next.pathIndex);
  const distance = (i: number) => !next ? steps[i]!.distanceM : i === 0 ? next.inM : steps[i - 1]!.distanceM;
  return (
    <ol className="directions">
      {steps.map((m, i) => (
        <li key={`${m.pathIndex}-${i}`} className={next && i === 0 ? 'is-next' : ''}>
          <ManeuverArrow kind={m.kind} exit={m.roundaboutExit} />
          <span>{m.instruction}{distance(i) > 0 && <small>{next ? (i === 0 ? 'in ' : 'after ') : ''}{formatDistance(distance(i))}</small>}</span>
        </li>
      ))}
    </ol>
  );
}
