import { overlapShare, preferenceBlocker, PREFERENCE_LABEL, type LatLng, type PlaceSuggestion, type Route, type RoutePreference, type Via, VEHICLES } from '@evro/core';
import { get, rankedRoutes, set, useApp, type Stop, type ViaStop } from '../state.ts';
import { api, ApiError } from './api.ts';

/** Keeps the routes in step with the chosen start, stops and destination. */

let running: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function clearRoutes(): void {
  stopCalculating();
  set({ routes: [], routeStatus: 'idle', routeError: null, selectedId: null, originalId: null, closuresAvoided: 0, closuresUnavoidable: false, lastMentionedRoute: null });
}

/** A trip has started, so late alternatives from the planning stage are no longer wanted. */
export function stopCalculating(): void {
  running?.abort();
  clearTimeout(timer);
  set({ moreRoutesComing: false });
}

/** Stops still ahead, as the routing service needs them. */
export const viaAhead = (): Via[] => get().via.filter((v) => !v.done)
  .map(({ id, name, location, area }) => ({ id, name: name.slice(0, 200), location, area: area ?? false }));

/** Resolves when the first route is ready. Throws a readable error when there is none. */
export async function calculateRoutes(): Promise<void> {
  const { origin, destination } = get();
  if (!origin || !destination) return;
  running?.abort();
  const mine = new AbortController();
  running = mine;
  set({ routeStatus: 'loading', routeError: null, moreRoutesComing: false });
  const via = viaAhead();
  const trip = { origin: origin.location, via, destination: destination.location, trafficDetail: get().config?.capabilities.liveTraffic && get().overlays.traffic };

  const show = (result: Awaited<ReturnType<typeof api.routes>>, more: boolean) => {
    const chosen = get().routes.find((r) => r.id === get().selectedId);
    const picked = chosen && get().selectedId !== get().originalId ? chosen : null;
    set({ ...result, routeStatus: 'ready', moreRoutesComing: more });
    const best = rankedRoutes(get())[0]?.route.id ?? null;
    // A route picked while waiting stays picked.
    const same = picked && result.routes.find((r) => overlapShare(r, picked) > 0.98);
    set({ selectedId: same?.id ?? best, originalId: best, lastMentionedRoute: best ? 1 : null });
  };
  try {
    // Alternatives for a trip with stops take several requests, so the main route comes first.
    if (via.length) {
      show(await api.routes({ ...trip, quick: true }, mine.signal), true);
      void api.routes(trip, mine.signal).then((r) => { if (!mine.signal.aborted) show(r, false); })
        .catch(() => { if (!mine.signal.aborted) set({ moreRoutesComing: false }); });
      return;
    }
    const result = await api.routes(trip, mine.signal);
    if (!mine.signal.aborted) show(result, false);
  } catch (error) {
    if (mine.signal.aborted) return;
    const message = error instanceof ApiError ? error.message : 'Routes could not be calculated.';
    set({ routes: [], routeStatus: 'error', routeError: message, selectedId: null });
    throw new Error(message);
  }
}

const order = (via: ViaStop[]) => via.map((v) => `${v.id}@${v.location.lat},${v.location.lng}`).join('|');

/** Only a change of places asks for routes. Layers, themes and tabs never do. */
useApp.subscribe((now, before) => {
  // The choice is made, so the other places can go.
  if (now.nearby && now.destination?.location !== before.destination?.location) set({ nearby: null });
  // The location object is compared, not the stop, so filling in a name later is free.
  const same = now.origin?.location === before.origin?.location && now.destination?.location === before.destination?.location
    && (now.via === before.via || order(now.via) === order(before.via)) && now.practice === before.practice && now.language === before.language && now.vehicle === before.vehicle;
  if (now.nav || same) return;
  clearRoutes();
  if (!now.origin || !now.destination) return;
  set({ routeStatus: 'loading' });
  // A dragged marker or two quick changes should cost one request.
  timer = setTimeout(() => void calculateRoutes().catch(() => undefined), 250);
});

/** True when two routes follow mostly different roads. */
export const isDifferent = (a: Route, b: Route) => overlapShare(a, b) < 0.9;

/** Waits for the request that a change of stops has just scheduled. */
export function routesSettled(): Promise<void> {
  return new Promise((resolve) => {
    if (get().routeStatus !== 'loading') return resolve();
    const stop = useApp.subscribe((s) => { if (s.routeStatus !== 'loading') { stop(); resolve(); } });
  });
}

/** Returns a reason if the preference cannot be used here. */
export function setPreference(preference: RoutePreference): string | null {
  const capabilities = get().config?.capabilities;
  const blocked = capabilities ? preferenceBlocker(preference, capabilities, VEHICLES[get().vehicle].emergency) : null;
  if (blocked) return `${PREFERENCE_LABEL[preference]} is not available. ${blocked}`;
  set({ preference });
  const best = rankedRoutes(get())[0]?.route.id;
  if (best && !get().nav) set({ selectedId: best });
  return null;
}

// ---------------------------------------------------------------- Places

/** Google bills a search and its final choice as one session when they share this. */
let session = crypto.randomUUID();

export async function searchPlaces(text: string, signal?: AbortSignal, near?: LatLng | null): Promise<PlaceSuggestion[]> {
  const s = get();
  return api.search(text, near ?? s.nav?.progress?.position ?? s.gps.fix?.location ?? s.origin?.location ?? s.destination?.location ?? null, session, signal);
}

export async function toStop(place: PlaceSuggestion): Promise<Stop> {
  const location = place.location ?? await api.locate(place.id, session);
  session = crypto.randomUUID();
  return { name: place.name, detail: place.detail, location, kind: 'place', ...(place.googlePlaceId && { googlePlaceId: place.googlePlaceId }), ...(place.area && { area: true }) };
}

export const coordinateText = (p: LatLng) => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;

export const newVia = (stop: Stop): ViaStop => ({ ...stop, id: crypto.randomUUID(), done: false });

/** A stop chosen on the map, or an existing one dragged somewhere else. */
export function viaFromMap(location: LatLng, id?: string): ViaStop {
  const stop: ViaStop = { name: coordinateText(location), detail: 'Chosen on the map', location, kind: 'pin', id: id ?? crypto.randomUUID(), done: false };
  void api.describe(location).then((place) => {
    if (place) set((s) => ({ via: s.via.map((v) => (v.id === stop.id && v.location === location ? { ...v, name: `Near ${place.name}`, detail: place.detail } : v)) }));
  }).catch(() => undefined);
  return stop;
}

/** Uses the exact point at once, then fills in the name of what is there. */
export function setStopFromMap(which: 'origin' | 'destination', location: LatLng, kind: Stop['kind'] = 'pin'): void {
  const stop: Stop = kind === 'gps'
    ? { name: 'Current location', detail: coordinateText(location), location, kind }
    : { name: coordinateText(location), detail: 'Chosen on the map', location, kind };
  const put = (s: Stop) => set(which === 'origin' ? { origin: s } : { destination: s });
  put(stop);
  void api.describe(location).then((place) => {
    if (!place || get()[which]?.location !== location) return;
    put(kind === 'gps' ? { ...stop, detail: `Near ${place.name}` } : { ...stop, name: `Near ${place.name}`, detail: place.detail });
  }).catch(() => undefined);
}
