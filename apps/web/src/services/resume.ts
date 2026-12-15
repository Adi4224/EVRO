import { get, notify, set, useApp, type Stop, type ViaStop } from '../state.ts';
import { coordinateText } from './routing.ts';

/** Keeps the current trip in this tab, so a refresh or a crash does not lose it. */

const KEY = 'evro.trip';
const MAX_AGE_MS = 3 * 60 * 60_000;

interface Saved { at: number; origin: Stop | null; via?: ViaStop[]; destination: Stop | null; driving: boolean }

function storable<T extends Stop | null>(stop: T): T {
  // Google's terms do not allow keeping its place names.
  if (!stop || get().config?.profile !== 'google') return stop;
  return { ...stop, name: coordinateText(stop.location), detail: '' };
}

export function keepTrip(): void {
  restore();
  useApp.subscribe((now, before) => {
    if (now.origin === before.origin && now.via === before.via && now.destination === before.destination && (now.nav === null) === (before.nav === null) && now.nav?.arrived === before.nav?.arrived) return;
    const saved: Saved = { at: Date.now(), origin: storable(now.origin), via: now.via.map(storable), destination: storable(now.destination), driving: now.nav !== null && !now.nav.arrived };
    try { sessionStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* Without storage, a refresh starts empty. */ }
  });
}

function restore(): void {
  let saved: Saved | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Saved | null; } catch { /* Unreadable: start empty. */ }
  if (!saved || Date.now() - saved.at > MAX_AGE_MS || get().origin || get().destination) return;
  // Stops already passed are dropped, so continuing does not lead back to them.
  set({ origin: saved.origin, via: (saved.via ?? []).filter((v) => !v.done), destination: saved.destination });
  if (saved.driving) notify('The page was reloaded during your trip. Press start to continue from where you are.', 'problem');
}
