import { cumulativeDistances, levelHints, raisedParts, type Deck, type LatLng, type LevelHint, type Levels, type RaisedPart, type Route } from '@evro/core';
import { set } from '../state.ts';
import type { Answer } from './levels.worker.ts';
import LevelWorker from './levels.worker.ts?worker';
import { tileAt } from './tiles.ts';

/** Raised roads by map tile, loaded when something needs them. */

const loaded = new Map<string, Levels>();
const asked = new Map<string, number>();
const RETRY_MS = 30_000;
/** Longer trips load the rest while driving. */
const FIRST_TILES = 30;

let worker: Worker | null = null;

export const levelsIn = (key: string): Levels | undefined => loaded.get(key);

export function wantLevels(keys: Iterable<string>): void {
  for (const key of keys) {
    if (loaded.has(key) || Date.now() - (asked.get(key) ?? -Infinity) < RETRY_MS) continue;
    asked.set(key, Date.now());
    if (!worker) {
      worker = new LevelWorker();
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        // Without an answer the map stays as it is, with flat bridges.
        if (!data.levels) return;
        loaded.set(data.key, data.levels);
        set((s) => ({ levels: s.levels + 1 }));
      };
    }
    worker.postMessage(key);
  }
}

/** The tiles that part of a route passes through, in order. */
export function tilesAlong(path: LatLng[], fromM = 0, toM = Infinity): string[] {
  const keys = new Set<string>();
  const total = cumulativeDistances(path);
  path.forEach((p, i) => {
    if ((total[i + 1] ?? Infinity) < fromM || total[i]! > toM) return;
    const { x, y } = tileAt(p);
    keys.add(`${x}/${y}`);
  });
  return [...keys];
}

export interface RaisedRoute { parts: RaisedPart[]; hints: LevelHint[] }
const NOTHING: RaisedRoute = { parts: [], hints: [] };
const known = new WeakMap<Route, { cells: number; value: RaisedRoute; keys: string[] }>();

/** Where a route leaves the ground, as far as is known by now. */
export function raisedOn(route: Route): RaisedRoute {
  // Google's routes may not be combined with other map data.
  if (route.provenance.source !== 'openstreetmap') return NOTHING;
  const before = known.get(route);
  const keys = before?.keys ?? tilesAlong(route.path);
  if (!before) wantLevels(keys.slice(0, FIRST_TILES));
  const cells = keys.flatMap((k) => loaded.get(k) ?? []);
  if (before?.cells === cells.length) return before.value;
  const decks: Deck[] = cells.flatMap((c) => c.decks);
  const parts = raisedParts(route.path, decks);
  const value = { parts, hints: levelHints(route.path, parts, cells.flatMap((c) => c.entries)) };
  known.set(route, { cells: cells.length, value, keys });
  return value;
}
