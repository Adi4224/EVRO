import { useEffect, useMemo, useRef, useState } from 'react';
import { Flag, MapPin, Milestone, TriangleAlert } from 'lucide-react';
import type { LatLng } from '@evro/core';
import { mapControl, type MapEvents, type Scene, type TappedPlace } from '../map/control.ts';
import { raisedOn } from '../map/levels.ts';
import { choosePlace, stopOnMap, type Result } from '../services/commands.ts';
import { SIMULATION_TICK_MS } from '../services/navigation.ts';
import { coordinateText } from '../services/routing.ts';
import { currentIncidents, get, notify, rankedRoutes, set, useApp, type NavState, type PickTarget } from '../state.ts';
import { act } from './common.tsx';

const NO_ROUTES: Scene['routes'] = [];

/** Turns app state into a scene. Changing a layer or theme changes only this. */
function useScene(): Scene | null {
  const s = useApp();
  const ranked = rankedRoutes(s);
  const incidents = currentIncidents(s);
  const nav = s.nav;
  const routes = useMemo(() => (nav
    ? [{ route: nav.route, selected: true, usable: true, position: 1, raised: raisedOn(nav.route).parts }, ...alternative(nav.suggestion)]
    : ranked.length ? ranked.map((r, i) => ({ route: r.route, selected: r.route.id === s.selectedId, usable: r.usable, position: i + 1, raised: raisedOn(r.route).parts })) : NO_ROUTES),
  [nav?.route, nav?.suggestion, ranked, s.selectedId, s.levels]);
  const me = useMemo<Scene['me']>(() => {
    if (nav?.progress) return { location: nav.progress.position, headingDeg: nav.progress.headingDeg, accuracyM: 0, driving: true, simulated: nav.simulated };
    if (nav || !s.gps.fix) return null;
    const { location, headingDeg, accuracyM } = s.gps.fix;
    return { location, headingDeg: headingDeg ?? 0, accuracyM, driving: false, simulated: false };
  }, [nav, s.gps.fix]);
  const stops = useMemo(() => s.via.map((v, i) => ({ id: v.id, location: v.location, done: v.done, number: i + 1 })), [s.via]);
  // Local mode has one vehicle. While driving, that is this one, already shown.
  const others = useMemo(() => (nav ? [] : s.vehicles.filter((v) => s.practice || !v.simulated)), [nav === null, s.vehicles, s.practice]);
  if (!s.config) return null;
  return {
    hasLevels: s.levels > 0, limits: s.limits, vehicle: s.vehicle,
    dark: s.dark, base: s.base, threeD: s.threeD, stops, overlays: s.overlays, capabilities: s.config.capabilities, routes, passedM: nav?.progress?.alongM ?? 0,
    origin: s.origin?.location ?? null, destination: s.destination?.location ?? null, incidents, focusedIncidentId: s.focusedIncidentId,
    nearby: s.nearby?.status === 'ready' ? s.nearby : null,
    draft: s.draft?.location ?? null, heldUpAt: s.heldUpAt, me, others, stepMs: nav?.simulated ? SIMULATION_TICK_MS : 1000, picking: s.pick !== null,
  };
}

const alternative = (suggestion: NavState['suggestion']): Scene['routes'] =>
  (suggestion?.options ?? []).map(({ route }, i) => ({ route, selected: false, usable: true, position: i + 1, raised: raisedOn(route).parts }));

const tell = (work: Promise<Result>) => void work.then((r) => notify(r.text, r.ok ? 'info' : 'problem', r.canUndo));
const chooseStop = (p: LatLng, id?: string) => tell(stopOnMap(p, id));

/** Uses a point of the map as the start, the destination or a stop. A place keeps its own name. */
function go(which: 'origin' | 'destination' | 'via', p: LatLng, place?: TappedPlace, stopId?: string): void {
  if (place) tell(choosePlace(which, { id: 'map', name: place.name, detail: place.label, location: place.location }, stopId));
  else if (which === 'via') chooseStop(p, stopId);
  else void act({ name: which === 'origin' ? 'setOrigin' : 'setDestination', input: { coordinates: p } });
}

const PICK_TEXT: Record<PickTarget, string> = {
  origin: 'Choose the start on the map', destination: 'Choose the destination on the map', via: 'Choose the stop on the map', incident: 'Choose where it happened',
};

export function MapView() {
  const box = useRef<HTMLDivElement>(null);
  const scene = useScene();
  const latest = useRef(scene);
  latest.current = scene;
  const ready = scene !== null;
  const [failed, setFailed] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ p: LatLng; x: number; y: number; place?: TappedPlace } | null>(null);
  const pick = useApp((s) => s.pick);
  const nav = useApp((s) => s.nav);
  const routes = useApp((s) => s.routes);
  const profile = useApp((s) => s.config?.profile);

  useEffect(() => {
    if (!ready) return;
    let gone = false;
    const events: MapEvents = {
      onClick(p, at, place) {
        const target = get().pick;
        if (!target) {
          const bounds = box.current!.getBoundingClientRect();
          // On a phone, the sheet covers the lower part of the map.
          const free = Math.min(bounds.height, document.querySelector('.sheet')?.getBoundingClientRect().top ?? Infinity);
          setMenu((open) => (open && !place ? null : { p, place, x: Math.min(at.x, bounds.width - 256), y: Math.max(10, Math.min(at.y, free - (place ? 262 : 235))) }));
          return;
        }
        const stopId = get().pickStop ?? undefined;
        set({ pick: null, pickStop: null });
        if (target === 'incident') set((s) => ({ draft: s.draft && { ...s.draft, location: p }, tab: 'incidents', sheet: 'high' }));
        else go(target, p, place, stopId);
      },
      onRouteClick: (id) => {
        const s = get();
        const i = s.nav ? (s.nav.suggestion?.options ?? []).findIndex((o) => o.route.id === id) : rankedRoutes(s).findIndex((r) => r.route.id === id);
        if (i >= 0) void act({ name: 'selectRoute', input: { option: i + 1 } });
      },
      onMarkerMoved(which, p) {
        if (which.startsWith('via:')) chooseStop(p, which.slice(4));
        else if (which === 'draft') set((s) => ({ draft: s.draft && { ...s.draft, location: p } }));
        else void act({ name: which === 'origin' ? 'setOrigin' : 'setDestination', input: { coordinates: p } });
      },
      onIncidentClick: (id) => set({ focusedIncidentId: id, tab: 'incidents', sheet: 'mid' }),
      onNearbyClick: (id) => set((s) => ({ nearby: s.nearby && { ...s.nearby, focusedId: id }, tab: 'route', sheet: s.sheet === 'low' ? 'mid' : s.sheet })),
      onUserMove() {
        setMenu(null);
        const n = get().nav;
        if (n?.following) set({ nav: { ...n, following: false } });
      },
      onProblem: (message) => notify(message, 'problem'),
    };
    void (async () => {
      try {
        // Only one map library is ever loaded: Google's terms do not allow mixing.
        const create = profile === 'google' ? (await import('../map/google.ts')).createGoogleMap : (await import('../map/maplibre.ts')).createMapLibre;
        const adapter = await create(box.current!, latest.current!, events);
        if (gone) return adapter.destroy();
        mapControl.current = adapter;
        adapter.update(latest.current!);
        // Routes can arrive before the map is ready.
        if (!get().nav && get().routes.length) adapter.fit(get().routes.flatMap((r) => r.path));
      } catch (error) {
        console.error(error);
        setFailed(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { gone = true; mapControl.current?.destroy(); mapControl.current = null; };
  }, [ready, profile]);

  useEffect(() => { if (scene) mapControl.current?.update(scene); });

  // Keep the vehicle in view while following it.
  useEffect(() => {
    if (nav?.following && nav.progress && !nav.arrived) mapControl.current?.follow(nav.progress.position, nav.progress.headingDeg, nav.simulated ? SIMULATION_TICK_MS : 1000);
  }, [nav?.progress, nav?.following]);

  // Show every route when new ones arrive, and again when a trip ends.
  const driving = nav !== null;
  useEffect(() => setMenu(null), [driving]);
  useEffect(() => {
    if (!driving && routes.length) requestAnimationFrame(() => mapControl.current?.fit(routes.flatMap((r) => r.path)));
  }, [routes, driving]);

  const choose = (f: (p: LatLng, place?: TappedPlace) => void) => () => { f(menu!.p, menu!.place); setMenu(null); };

  return (
    <div className="map-area">
      <div ref={box} className="map" />
      {!ready && !failed && <div className="map-loading">Loading the map</div>}
      {failed && (
        <div className="map-loading" role="alert">
          <strong>The map could not be drawn.</strong>
          <span>{/webgl/i.test(failed) ? 'This browser has no WebGL. Turn on hardware acceleration in its settings, or use another browser.' : failed}</span>
          <button type="button" className="button" onClick={() => location.reload()}>Try again</button>
        </div>
      )}
      {pick && (
        <div className="pick-hint" role="status">
          <span>{PICK_TEXT[pick]}</span>
          <button type="button" className="button" onClick={() => set({ pick: null, pickStop: null })}>Cancel</button>
        </div>
      )}
      {menu && (
        <div className="map-menu" style={{ left: menu.x, top: menu.y }} role="menu" onKeyDown={(e) => { if (e.key === 'Escape') setMenu(null); }}>
          <span className="map-menu-place">{menu.place ? <><strong>{menu.place.name}</strong>{menu.place.name !== menu.place.label && menu.place.label}</> : coordinateText(menu.p)}</span>
          {!nav && <button type="button" role="menuitem" onClick={choose((p, place) => go('origin', p, place))}><MapPin size={18} />Start here</button>}
          <button type="button" role="menuitem" onClick={choose((p, place) => go('destination', p, place))}><Flag size={18} />Go here</button>
          <button type="button" role="menuitem" onClick={choose((p, place) => go('via', p, place))}><Milestone size={18} />Stop here on the way</button>
          <button type="button" role="menuitem" onClick={choose((p) => set({ tab: 'incidents', sheet: 'high', draft: { category: 'road_closure', severity: 'high', description: '', location: p, blocksRoad: true } }))}><TriangleAlert size={18} />Report a problem here</button>
        </div>
      )}
    </div>
  );
}
