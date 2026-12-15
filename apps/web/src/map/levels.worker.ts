import type { Levels, RoadPiece } from '@evro/core';
import { levelsOf, readRoads } from './roads.ts';

/** Works out the heights of roads away from the screen, so that the map never stutters. */

export interface Answer { key: string; levels: Levels | null }

const SOURCE = 'https://tiles.openfreemap.org/planet';
const KEEP = 90;

let address: Promise<string> | null = null;
const tiles = new Map<string, Promise<RoadPiece[]>>();

async function template(): Promise<string> {
  const res = await fetch(SOURCE);
  if (!res.ok) throw new Error(`Tile list: ${res.status}`);
  return ((await res.json()) as { tiles: string[] }).tiles[0]!;
}

function roads(x: number, y: number): Promise<RoadPiece[]> {
  const key = `${x}/${y}`;
  const known = tiles.get(key);
  if (known) { tiles.delete(key); tiles.set(key, known); return known; }
  address ??= template();
  const loading = address.then(async (url) => {
    const res = await fetch(url.replace('{z}', '14').replace('{x}', String(x)).replace('{y}', String(y)));
    if (res.status === 404 || res.status === 204) return [];
    if (!res.ok) throw new Error(`Tile: ${res.status}`);
    return readRoads(await res.arrayBuffer(), x, y);
  });
  tiles.set(key, loading);
  loading.catch(() => { tiles.delete(key); address = null; });
  if (tiles.size > KEEP) tiles.delete(tiles.keys().next().value!);
  return loading;
}

let queue = Promise.resolve();
onmessage = ({ data: key }: MessageEvent<string>) => {
  const [x, y] = key.split('/').map(Number) as [number, number];
  queue = queue.then(async () => {
    const answer = (levels: Levels | null) => postMessage({ key, levels } satisfies Answer);
    try {
      const inside = await roads(x, y);
      const around = await Promise.all([-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => (dx || dy ? [roads(x + dx, y + dy)] : []))));
      answer(levelsOf(inside, around.flat()));
    } catch { answer(null); }
  });
};
