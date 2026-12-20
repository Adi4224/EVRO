import {
  CATEGORY_LABEL, cumulativeDistances, distanceM, formatDistance, formatDuration, isRoadblock, isOpen, pointAtDistance,
  type Incident, type IncidentCategory, type LatLng, type Route, type VehicleKind,
} from '@evro/core';
import type { DragTarget, MapEvents, Scene } from './control.ts';
import { facilitySvg } from './facilities.ts';

/** Everything on the map that is not a line. Both map adapters place these the same way. */
export interface MarkerSpec {
  key: string;
  at: LatLng;
  /** Built only from fixed drawings and numbers, never from text people typed. */
  html: string;
  label: string;
  anchor: 'center' | 'bottom';
  z: number;
  /** Turns with the map. Null keeps it upright. */
  headingDeg: number | null;
  /** Glide to a new position over this time. */
  moveMs: number;
  drag: DragTarget | null;
  click: { kind: 'incident' | 'route' | 'nearby'; id: string } | null;
}

export function pressed({ kind, id }: NonNullable<MarkerSpec['click']>, events: MapEvents): void {
  if (kind === 'incident') events.onIncidentClick(id);
  else if (kind === 'route') events.onRouteClick(id);
  else events.onNearbyClick(id);
}

const INK = '#23282B';
const RED = '#C4161C';

/** Symbols for a triangular warning sign, drawn in a 32 by 32 box. */
const SYMBOL: Record<Exclude<IncidentCategory, 'road_closure'>, string> = {
  traffic_congestion: '<rect x="11.500" y="21" width="4" height="5.500" rx="1.200"/><rect x="17" y="21" width="4" height="5.500" rx="1.200"/><rect x="11.500" y="14.200" width="4" height="5.500" rx="1.200"/><rect x="17" y="14.200" width="4" height="5.500" rx="1.200"/>',
  road_accident: '<path d="m16 11.500 1.700 4 3.900-1.700-1.600 4 4 1.700-4 1.700 1.600 4-3.900-1.700-1.700 4-1.700-4-3.900 1.700 1.600-4-4-1.700 4-1.700-1.600-4 3.900 1.700z"/>',
  construction: '<circle cx="18.400" cy="13" r="1.900"/><path d="m16.800 15.600-3.400 3 2.400 2.500-2 4.900h2.300l2.300-5.600-1.900-1.900 1.700-1.400 2.700 2.500 1.300-1.500z"/><path d="M19.500 26c.8-2.600 4.200-2.600 5 0z"/>',
  flooding: '<path d="M8.500 20.500q1.900-1.800 3.800 0t3.700 0 3.700 0 3.800 0M7 24.800q1.800-1.800 3.600 0t3.600 0 3.600 0 3.600 0 3.600 0M11.500 16.200q1.500-1.600 3 0t3 0 3 0" fill="none" stroke="#23282B" stroke-width="1.900" stroke-linecap="round"/>',
  fallen_object: '<path d="M9 26.500V17l3.500 4 4 1.500 3 4z"/><circle cx="17.500" cy="15.500" r="2"/><circle cx="21" cy="20" r="1.700"/><circle cx="22.800" cy="24.800" r="1.400"/>',
  vehicle_obstruction: '<path d="M11.300 18.800 12.700 15h6.600l1.400 3.800 1.300 1.200v5h-2.400v-1.500h-7.200V25H10v-5zm2.200-.6h5l-.7-1.800h-3.600zm-.6 3.600a1.100 1.100 0 1 0 0-2.200 1.100 1.100 0 0 0 0 2.200m6.200 0a1.100 1.100 0 1 0 0-2.200 1.100 1.100 0 0 0 0 2.200"/>',
  other: '<rect x="14.600" y="12.500" width="2.800" height="8.300" rx="1.300"/><circle cx="16" cy="24.200" r="1.700"/>',
};

/** An incident as the road sign a driver already knows. */
export function signSvg(category: IncidentCategory): string {
  const open = '<svg viewBox="0 0 32 32" aria-hidden="true">';
  if (category === 'road_closure') {
    return `${open}<circle cx="16" cy="16" r="14.500" fill="${RED}" stroke="#fff" stroke-width="1.500"/><rect x="7" y="13" width="18" height="6" rx="1" fill="#fff"/></svg>`;
  }
  const triangle = 'M16 4 29.500 28H2.500z';
  return `${open}<path d="${triangle}" fill="#fff" stroke="#fff" stroke-width="5" stroke-linejoin="round"/>`
    + `<path d="${triangle}" fill="#fff" stroke="${RED}" stroke-width="2.800" stroke-linejoin="round"/>`
    + `<g fill="${INK}" transform="translate(16 21) scale(.86) translate(-16 -20.500)">${SYMBOL[category]}</g></svg>`;
}

const START = '<svg viewBox="0 0 28 28" width="28" height="28"><circle cx="14" cy="14" r="12.500" fill="#fff"/><circle cx="14" cy="14" r="8" fill="#fff" stroke="#00694A" stroke-width="5"/></svg>';
const END = `<svg viewBox="0 0 34 44" width="34" height="44"><path d="M17 42.500C8 31 2 24.500 2 16.500a15 15 0 0 1 30 0c0 8-6 14.500-15 26z" fill="${RED}" stroke="#fff" stroke-width="2.500"/><circle cx="17" cy="16.500" r="5.500" fill="#fff"/></svg>`;

const BODY = 'stroke="#23282B" stroke-width="1.400"';
const SHADOW = '<rect x="4" y="3" width="26" height="53" rx="6" fill="#08131a" opacity=".28"/>';
const LAMPS = (y: number) => `<rect x="7" y="${y}" width="9.500" height="3.600" rx="1.200" fill="#1B5FAA"/><rect x="17.500" y="${y}" width="9.500" height="3.600" rx="1.200" fill="${RED}"/>`;
const SCREEN = '<path d="M6.500 12.500q10.500-4.500 21 0l-1.500 5q-9-2.500-18 0z" fill="#2B3F4A"/>';

/** Vehicles from above, front up. */
const VEHICLE: Record<VehicleKind, string> = {
  ambulance: `${SHADOW}<rect x="3" y="1.500" width="28" height="53" rx="6.500" fill="#fff" ${BODY}/>${SCREEN}${LAMPS(20)}`
    + `<path d="M3 28h3v22H3zM28 28h3v22h-3z" fill="#F2B705"/><path d="M14.700 30h4.600v5.200h5.200v4.600h-5.200V45h-4.600v-5.200H9.500v-4.600h5.200z" fill="${RED}"/>`,
  fire_truck: `${SHADOW}<rect x="3" y="1.500" width="28" height="53.500" rx="4" fill="${RED}" ${BODY}/><path d="M6 7.500q11-3 22 0v4.500q-11-2-22 0z" fill="#2B3F4A"/>${LAMPS(14)}`
    + '<path d="M3.700 21h26.600" stroke="#23282B" stroke-width="1.600"/><path d="M11.500 19v34M22.500 19v34M11.500 24h11M11.500 30h11M11.500 36h11M11.500 42h11M11.500 48h11" stroke="#fff" stroke-width="2.400"/><path d="M4.400 24v28M29.600 24v28" stroke="#F2B705" stroke-width="1.800"/>',
  police: `${SHADOW}<rect x="3" y="1.500" width="28" height="53" rx="6.500" fill="#fff" ${BODY}/><path d="M3.700 11.500h26.600" stroke="#1F3B70" stroke-width="2.600"/><path d="M6.500 17.500q10.500-4 21 0l-1.500 4.500q-9-2-18 0z" fill="#2B3F4A"/>${LAMPS(24)}`
    + '<path d="M3.700 31h26.600v17q0 5.800-5.800 5.800h-15q-5.800 0-5.800-5.800z" fill="#1F3B70"/><path d="m17 35.500 6 2v4.300q0 4.700-6 7-6-2.300-6-7v-4.300z" fill="#fff"/>',
  car: `<rect x="5" y="5" width="24" height="49" rx="8" fill="#08131a" opacity=".28"/><rect x="4.500" y="4" width="25" height="48" rx="8.500" fill="#2F74B5" ${BODY}/>`
    + '<path d="M8 18q9-4.500 18 0l-1.800 6q-7.200-1.600-14.400 0zM9.800 43.500q7.200 1.600 14.400 0L26 48q-9 2.800-18 0z" fill="#22343D"/><path d="M7.500 22.500 8.700 26v14.500L7.500 44zM26.500 22.500 25.300 26v14.500l1.200 3.500z" fill="#22343D"/>',
  // A naked motorcycle in black: round lamp, wide handlebar, drop-shaped tank, ribbed flat seat.
  bike: '<rect x="13.500" y="2.500" width="7" height="13" rx="3.500" fill="#23282B" stroke="#fff" stroke-width="1.600"/><rect x="13" y="41.500" width="8" height="14" rx="4" fill="#23282B" stroke="#fff" stroke-width="1.600"/>'
    + '<path d="M5 17.500q12-5 24 0" fill="none" stroke="#fff" stroke-width="5.600" stroke-linecap="round"/><path d="M12.500 18q4.500-3.500 9 0 3 6-.5 12.500l1 13q-5 4-10 0l1-13q-3.500-6.500-.5-12.500z" fill="#23282B" stroke="#fff" stroke-width="3"/>'
    + '<path d="M5 17.500q12-5 24 0" fill="none" stroke="#23282B" stroke-width="2.800" stroke-linecap="round"/><path d="M12.500 18q4.500-3.500 9 0 3 6-.5 12.500l1 13q-5 4-10 0l1-13q-3.500-6.500-.5-12.500z" fill="#23282B"/>'
    + '<circle cx="17" cy="13.600" r="3.300" fill="#FFF1C2" stroke="#23282B" stroke-width="1.400"/><path d="M17 20v7" stroke="#8E9DA3" stroke-width="1.600" stroke-linecap="round"/><path d="M13.500 33.500h7M13.500 36.500h7M13.300 39.500h7.400M13.200 42.500h7.600" stroke="#7B7068" stroke-width="1.200"/>',
};
export const vehicleSvg = (kind: VehicleKind, size = 72) => `<svg viewBox="0 0 34 58" width="${(size * 34) / 58}" height="${size}" aria-hidden="true">${VEHICLE[kind]}</svg>`;

const ME = '<svg viewBox="0 0 48 48" width="48" height="48"><path d="M24 3 33 18H15z" fill="#1B5FAA" opacity=".55" class="cone"/><circle cx="24" cy="24" r="10.500" fill="#fff"/><circle cx="24" cy="24" r="7.500" fill="#1B5FAA"/></svg>';

const DRAFT = '<svg viewBox="0 0 34 44" width="34" height="44"><path d="M17 42.500C8 31 2 24.500 2 16.500a15 15 0 0 1 30 0c0 8-6 14.500-15 26z" fill="#F2A900" stroke="#23282B" stroke-width="2"/><rect x="15.300" y="8" width="3.400" height="10" rx="1.600" fill="#23282B"/><circle cx="17" cy="22.500" r="2" fill="#23282B"/></svg>';

/** Below this zoom, signs shrink so that they do not hide the routes. */
export const FAR_ZOOM = 13.5;

export function markersFor(scene: Scene): MarkerSpec[] {
  const list: MarkerSpec[] = [];
  const base = { headingDeg: null, moveMs: 0, drag: null, click: null, anchor: 'center' as const };
  const driving = scene.me?.driving ?? false;

  // While driving, the route in use needs no label: only the ones on offer do.
  if (scene.routes.length > 1) {
    for (const { route, position, selected, usable, at } of labelPoints(scene)) {
      if (driving && selected) continue;
      list.push({
        ...base, key: `route:${route.id}`, at, z: selected ? 6 : 5, click: { kind: 'route', id: route.id },
        html: `<span class="route-tag${selected ? ' is-selected' : ''}${usable ? '' : ' is-blocked'}"><b>${position}</b>${usable ? formatDuration(route.durationS) : 'Blocked'}</span>`,
        label: `Route ${position}, ${formatDuration(route.durationS)}${usable ? '' : ', blocked'}`,
      });
    }
  }
  if (scene.nearby) {
    const { kind, places, focusedId } = scene.nearby;
    places.slice(0, 8).forEach((p, i) => {
      const time = p.driveSeconds === null ? formatDistance(p.distanceM) : formatDuration(p.driveSeconds);
      list.push({
        ...base, key: `nearby:${p.id}`, at: p.location, z: p.id === focusedId ? 8 : i === 0 ? 7 : 6, click: { kind: 'nearby', id: p.id },
        html: `<span class="facility${p.id === focusedId ? ' is-focused' : ''}">${facilitySvg(kind)}<b>${time}</b></span>`, label: `${p.name}, ${time} away`,
      });
    });
  }
  for (const i of scene.incidents) {
    if (!isOpen(i) || !isShown(i, scene)) continue;
    const focused = i.id === scene.focusedIncidentId;
    list.push({
      ...base, key: `incident:${i.id}`, at: i.location, z: focused ? 7 : 4, click: { kind: 'incident', id: i.id },
      html: `<span class="sign${focused ? ' is-focused' : ''}${isRoadblock(i) ? ' is-block' : ''}">${signSvg(isRoadblock(i) ? 'road_closure' : i.category)}${i.isSimulated ? '<i class="practice-tag">Practice</i>' : ''}</span>`,
      label: `${CATEGORY_LABEL[i.category]}${isRoadblock(i) ? ', road blocked' : ''}${i.isSimulated ? ', practice report' : ''}`,
    });
  }
  if (scene.overlays.vehicles) {
    for (const v of scene.others) {
      list.push({ ...base, key: `vehicle:${v.vehicleId}`, at: v.location, z: 7, headingDeg: v.headingDeg ?? 0, moveMs: 2800, html: `<span class="vehicle is-other">${vehicleSvg(v.kind)}</span>`, label: `${v.callSign}${v.simulated ? ', practice drive' : ''}` });
    }
  }
  if (scene.origin && !driving) list.push({ ...base, key: 'origin', at: scene.origin, z: 8, html: START, label: 'Start. Drag to move it.', drag: 'origin' });
  if (scene.destination) list.push({ ...base, key: 'destination', at: scene.destination, z: 9, anchor: 'bottom', html: END, label: driving ? 'Destination' : 'Destination. Drag to move it.', drag: driving ? null : 'destination' });
  for (const { id, location, done, number } of scene.stops) {
    list.push({ ...base, key: `stop:${id}`, at: location, z: 8, html: `<span class="stop-pin${done ? ' is-done' : ''}">${number}</span>`, label: `Stop ${number}${driving ? '' : '. Drag to move it.'}`, drag: driving ? null : `via:${id}` });
  }
  if (scene.draft) list.push({ ...base, key: 'draft', at: scene.draft, z: 11, anchor: 'bottom', html: DRAFT, label: 'New report. Drag to move it.', drag: 'draft' });
  if (scene.heldUpAt) list.push({ ...base, key: 'held-up', at: scene.heldUpAt, z: 12, html: '<span class="held-up">?</span>', label: 'Where the ride was held up' });
  if (scene.me) {
    list.push({
      ...base, key: driving ? 'me:driving' : 'me', at: scene.me.location, z: 10, headingDeg: scene.me.headingDeg, moveMs: scene.stepMs,
      html: driving ? `<span class="vehicle">${vehicleSvg(scene.vehicle)}</span>` : `<span class="me">${ME}</span>`, label: scene.me.simulated ? 'Simulated vehicle' : 'Your position',
    });
  }
  return list;
}

export const isShown = (i: Incident, scene: Scene) => (isRoadblock(i) || i.category === 'road_closure' ? scene.overlays.closures : scene.overlays.incidents);

type LabelPoint = Scene['routes'][number] & { at: LatLng };
const pointCache = new WeakMap<Route, { others: string; at: LatLng }>();

/** Puts each label where its route is furthest from the others, so it is clear which is which. */
function labelPoints(scene: Scene): LabelPoint[] {
  return scene.routes.map((r) => {
    const others = scene.routes.filter((o) => o !== r).map((o) => o.route);
    const key = others.map((o) => o.id).sort().join();
    const hit = pointCache.get(r.route);
    if (hit?.others === key) return { ...r, at: hit.at };
    const sample = (route: Route, n: number) => {
      const c = cumulativeDistances(route.path);
      return Array.from({ length: n }, (_, i) => pointAtDistance(route.path, c, (c.at(-1)! * (i + 1)) / (n + 1)).point);
    };
    const rest = others.flatMap((o) => sample(o, 60));
    const candidates = sample(r.route, 40);
    let best = candidates[20]!;
    let bestGap = -1;
    for (const p of candidates) {
      const gap = Math.min(...rest.map((q) => distanceM(p, q)));
      if (gap > bestGap) { bestGap = gap; best = p; }
    }
    pointCache.set(r.route, { others: key, at: best });
    return { ...r, at: best };
  });
}

/** Cuts a route where the vehicle is. */
export function splitPath(route: Route, atM: number): { passed: LatLng[]; ahead: LatLng[] } {
  const c = cumulativeDistances(route.path);
  return { passed: atM <= 0 ? [] : stretch(route.path, c, 0, atM), ahead: stretch(route.path, c, atM, Infinity) };
}

/** The part of a path between two distances along it. */
export function stretch(path: LatLng[], cumulative: number[], fromM: number, toM: number): LatLng[] {
  const total = cumulative.at(-1) ?? 0;
  const [from, to] = [Math.max(0, fromM), Math.min(total, toM)];
  if (from >= to) return [];
  const inner = path.filter((_, i) => cumulative[i]! > from && cumulative[i]! < to);
  return [pointAtDistance(path, cumulative, from).point, ...inner, pointAtDistance(path, cumulative, to).point];
}
