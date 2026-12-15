import { VectorTile, type VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { raiseRoads, type Levels, type RoadKind, type RoadPiece } from '@evro/core';
import { tileCorner } from './tiles.ts';

/** Reads roads and their levels from the map's own tiles, which the map has loaded already. */

const KIND: Record<string, RoadKind> = {
  motorway: 'highway', trunk: 'highway', primary: 'main', secondary: 'main', tertiary: 'street', minor: 'street', service: 'lane', track: 'lane', rail: 'rail', transit: 'rail',
};

/** The part of a line inside a square. Tiles overlap at their edges, and no road may be counted twice. */
function clip(line: { x: number; y: number }[], size: number): { x: number; y: number }[][] {
  const parts: { x: number; y: number }[][] = [];
  let part: { x: number; y: number }[] = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    let [t0, t1] = [0, 1];
    for (const [p, q] of [[a.x - b.x, a.x], [b.x - a.x, size - a.x], [a.y - b.y, a.y], [b.y - a.y, size - a.y]] as const) {
      if (p === 0) { if (q < 0) t1 = -1; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    if (t0 > t1) { if (part.length > 1) parts.push(part); part = []; continue; }
    const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    if (part.length === 0 || t0 > 0) { if (part.length > 1) parts.push(part); part = [at(t0)]; }
    if (t1 > t0) part.push(at(t1));
    if (t1 < 1) { if (part.length > 1) parts.push(part); part = []; }
  }
  if (part.length > 1) parts.push(part);
  return parts;
}

export function readRoads(tile: ArrayBuffer | Uint8Array, x: number, y: number): RoadPiece[] {
  const layer: VectorTileLayer | undefined = new VectorTile(new PbfReader(tile)).layers.transportation;
  const pieces: RoadPiece[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const p = feature.properties;
    const kind = KIND[String(p.class)];
    if (!kind || feature.type !== 2) continue;
    const where = p.brunnel === 'bridge' ? 'bridge' : p.brunnel === 'tunnel' ? 'tunnel' : 'ground';
    const level = where === 'bridge' ? Math.max(1, Number(p.layer ?? 1)) : 0;
    const toPlace = (q: { x: number; y: number }) => tileCorner(x + q.x / layer!.extent, y + q.y / layer!.extent);
    for (const line of feature.loadGeometry()) {
      for (const part of clip(line, layer!.extent)) pieces.push({ path: part.map(toPlace), kind, where, level, oneway: p.oneway === 1 });
    }
  }
  return pieces;
}

/** Heights in one tile. The tiles around it are needed, because flyovers do not stop at its edge. */
export const levelsOf = (inside: RoadPiece[], around: RoadPiece[]): Levels =>
  raiseRoads([...inside, ...around.map((p) => ({ ...p, outside: true }))]);
