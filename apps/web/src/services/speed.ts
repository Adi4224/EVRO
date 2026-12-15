import { isOver, speedOf, type GpsFix, type LatLng } from '@evro/core';
import { tilesAlong } from '../map/levels.ts';
import { limitHere, tilesAround, wantLimits } from '../map/limits.ts';
import { get, set, useApp } from '../state.ts';
import { onFix } from './location.ts';

/** How fast the vehicle goes, and how fast it may go there. Works with and without a route. */

/** Slower than this without a trip, the person is probably not driving. */
const DRIVING_KMH = 8;
/** After standing for this long without a trip, the speed leaves the screen. */
const STANDING_MS = 120_000;

let earlier: GpsFix[] = [];
let movedAt = 0;
let askedAt = 0;
let here: { at: LatLng; headingDeg: number | null } | null = null;

/** Takes a position. While on a route, its place there is better than the raw one. */
export function measure(fix: GpsFix): void {
  const { nav } = get();
  const mps = speedOf(fix, earlier);
  earlier = [...earlier.filter((f) => fix.at - f.at < 6000 && f.simulated === fix.simulated), fix];
  const kmh = mps === null ? null : Math.round(mps * 3.6);
  if (kmh !== null && kmh >= DRIVING_KMH) movedAt = Date.now();
  if (!nav && Date.now() - movedAt > STANDING_MS) return clear();

  const onRoute = nav?.progress && !nav.progress.offRoute ? nav.progress : null;
  // At a standstill the direction of a device means nothing.
  const headingDeg = onRoute ? onRoute.headingDeg : kmh !== null && kmh >= DRIVING_KMH ? fix.headingDeg : here?.headingDeg ?? null;
  here = { at: onRoute?.position ?? fix.location, headingDeg };
  if (Date.now() - askedAt > 2000) {
    askedAt = Date.now();
    wantLimits('road', [...tilesAround(here.at), ...(onRoute ? tilesAlong(nav!.route.path, onRoute.alongM, onRoute.alongM + 4000) : [])]);
  }
  show(kmh);
}

function show(kmh: number | null): void {
  if (!here) return;
  const limit = fixIsClear() ? limitHere(here.at, here.headingDeg, get().vehicle) : null;
  const old = get().speed;
  if (old && old.kmh === kmh && old.limit?.kmh === limit?.kmh && old.limit?.source === limit?.source) return;
  set({ speed: { kmh, limit, over: kmh !== null && isOver(kmh, limit) } });
}
/** With a poor position, it is not certain which road this is. */
const fixIsClear = () => (earlier.at(-1)?.accuracyM ?? Infinity) <= 30;

function clear(): void {
  here = null;
  askedAt = 0;
  wantLimits('road', []);
  if (get().speed) set({ speed: null });
}

// On a trip, the navigation passes positions on once it has found their place on the route.
onFix((fix) => { if (!get().nav) measure(fix); });
useApp.subscribe((s, before) => {
  if ((s.nav === null) !== (before.nav === null)) { earlier = []; movedAt = 0; clear(); }
  if ((s.limits !== before.limits || s.vehicle !== before.vehicle) && s.speed) show(s.speed.kmh);
});
