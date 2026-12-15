import { MercatorCoordinate, type Map as GlMap } from 'maplibre-gl';
import { cumulativeDistances, heightAt, locateOnPath, type Deck, type LatLng, type RaisedPart, type RoadKind } from '@evro/core';
import { levelsIn, wantLevels } from './levels.ts';
import { roadWidth, routeWidth, type DeckLook } from './style.ts';
import { DECK_ZOOM, tileAt, tileCorner } from './tiles.ts';

/**
 * Draws flyovers, bridges and ramps at their height, and the routes on them.
 * Nothing here moves by itself: it is drawn when the map is drawn.
 */

const KINDS: RoadKind[] = ['highway', 'main', 'street', 'lane', 'rail'];
const [TOP, WALL, RAIL, PILLAR] = [0, 1, 2, 3];
const FLOATS = 13;
const RAILING_M = 0.85;
/** Half widths in metres at which an edge is checked. Decks are drawn wider from further away. */
const HALF_WIDTHS = [2.5, 3.5, 4.5, 6, 8, 11];
const PILLAR_EVERY_M = 30;
/** How see-through a deck is where the chosen route passes below it. */
const GLASS = 0.34;

const VERTEX = `#version 300 es
in vec2 at; in vec2 side; in vec3 rise; in vec3 normal; in vec3 look; in vec3 ground;
uniform mat4 place; uniform float halfWidth[5]; uniform float lift; uniform float thick; uniform float night;
uniform vec3 tops[5]; uniform vec3 others[4];
out vec3 colour; out float alpha;
void main() {
  int kind = int(look.y + 0.5); int part = int(look.x + 0.5);
  vec2 p = at + side * halfWidth[kind];
  // An edge inside the deck next to it sinks, so that two lanes read as one road.
  float up = halfWidth[kind] > look.z ? min(rise.y, -1.15) : rise.y;
  float z = rise.z > 0.5 ? ground.y - 1.5 : ground.x + rise.x * lift + up * thick + 0.3;
  gl_Position = place * vec4(p, z, 1.0);
  float sun = max(0.0, dot(normal, normalize(vec3(-0.45, 0.35, 0.82))));
  // The surface has the same colour as the road on the ground.
  colour = part == 0 ? tops[kind] : others[part] * mix(0.74 + 0.36 * sun, 0.7 + 0.5 * sun, night);
  alpha = ground.z;
}`;
const FRAGMENT = `#version 300 es
precision mediump float; in vec3 colour; in float alpha; uniform float glass; out vec4 result;
void main() {
  if ((alpha < 0.985) != (glass > 0.5)) discard;
  result = vec4(colour * alpha, alpha);
}`;

const LINE_VERTEX = `#version 300 es
in vec2 at; in vec2 side; in vec4 rise;
uniform mat4 place; uniform float halfWidth; uniform float lift;
out float across; out float along;
void main() {
  gl_Position = place * vec4(at + side * halfWidth, rise.y + rise.x * lift + 0.75, 1.0);
  across = rise.w; along = rise.z;
}`;
/** The line with its edge, grey behind the vehicle, and arrows ahead. */
const LINE_FRAGMENT = `#version 300 es
precision highp float; in float across; in float along;
uniform vec3 fill; uniform vec3 edge; uniform vec3 behind; uniform vec3 arrow;
uniform float edgeFrom; uniform float passed; uniform float metre; uniform float arrows;
out vec4 result;
void main() {
  vec3 c = along < passed ? behind : fill;
  if (arrows > 0.5 && along > passed) {
    float row = mod(along / metre, 110.0) - 55.0 + abs(across) * 13.0;
    if (abs(row) < 2.2 && abs(across) < 0.46) c = arrow;
  }
  if (abs(across) > edgeFrom) c = edge;
  result = vec4(c, 1.0);
}`;

export function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn('Part of the 3D map is off:', gl.getProgramInfoLog(program));
  return null;
}

/** Column-major 4 by 4 matrices. Done in JavaScript, because the numbers are too fine for the graphics card. */
export function multiply(a: ArrayLike<number>, b: number[]): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!;
    out[c * 4 + r] = sum;
  }
  return out;
}

export const metresPerPixel = (lat: number, zoom: number) => (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

type XY = [number, number];
interface Frame { x: number; y: number; k: number }
/** Metres east and north of a point, on the map's own projection. */
const frameAt = (p: LatLng): Frame => { const m = MercatorCoordinate.fromLngLat(p); return { x: m.x, y: m.y, k: m.meterInMercatorCoordinateUnits() }; };
const into = (f: Frame, p: LatLng): XY => { const m = MercatorCoordinate.fromLngLat(p); return [(m.x - f.x) / f.k, (f.y - m.y) / f.k]; };
const placeOf = (f: Frame) => [f.k, 0, 0, 0, 0, -f.k, 0, 0, 0, 0, f.k, 0, f.x, f.y, 0, 1];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** For every point, the direction to its left edge. Longer in bends, so that the width stays the same. */
function leftOf(points: XY[]): XY[] {
  const normals = points.slice(1).map((q, i): XY => {
    const [dx, dy] = [q[0] - points[i]![0], q[1] - points[i]![1]];
    const l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  });
  return points.map((_, i) => {
    const [a, b] = [normals[i - 1] ?? normals[i]!, normals[i] ?? normals[i - 1]!];
    const [x, y] = [a[0] + b[0], a[1] + b[1]];
    const l = Math.hypot(x, y) || 1;
    const stretch = Math.min(1.6, 2 / l) / l;
    return [x * stretch, y * stretch];
  });
}

interface Cell {
  frame: Frame;
  decks: { deck: Deck; first: number; local: XY[] }[];
  /** Per point of every deck: the ground below, what the deck's height is counted from, and how solid it looks. */
  ground: Float32Array;
  base: Float32Array;
  alpha: Float32Array;
  /** Which point each corner belongs to. */
  of: Uint32Array;
  vao: WebGLVertexArrayObject;
  still: WebGLBuffer;
  moving: WebGLBuffer;
  hasGlass: boolean;
  seenAt: number;
}

interface Ribbon { frame: Frame; vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number; route: DeckRoute }

export interface DeckRoute { path: LatLng[]; parts: RaisedPart[]; selected: boolean; usable: boolean }
export interface DeckScene { routes: DeckRoute[]; passedM: number; look: DeckLook }

/** Tiles on screen, nearest first. Towards the horizon, a flyover is smaller than a pixel. */
export function tilesInView(map: GlMap, fromZoom = DECK_ZOOM): string[] {
  if (map.getZoom() < fromZoom) return [];
  const bounds = map.getBounds();
  const mid = tileAt(map.getCenter());
  const nw = tileAt({ lat: bounds.getNorth(), lng: bounds.getWest() });
  const se = tileAt({ lat: bounds.getSouth(), lng: bounds.getEast() });
  const reach = map.getZoom() < 15.5 ? 2 : 1;
  const tiles: { key: string; away: number }[] = [];
  for (let x = Math.max(nw.x, mid.x - reach); x <= Math.min(se.x, mid.x + reach); x++) {
    for (let y = Math.max(nw.y, mid.y - reach); y <= Math.min(se.y, mid.y + reach); y++) tiles.push({ key: `${x}/${y}`, away: Math.hypot(x - mid.x, y - mid.y) });
  }
  return tiles.sort((a, b) => a.away - b.away).map((t) => t.key);
}

export function createDecks(scene: () => DeckScene) {
  let map: GlMap;
  let gl: WebGL2RenderingContext;
  let body: WebGLProgram | null = null;
  let line: WebGLProgram | null = null;
  const names = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  const cells = new Map<string, Cell>();
  let homes = new WeakMap<Deck, { cell: Cell; first: number }>();
  let ribbons: Ribbon[] = [];
  let drawnRoutes: DeckRoute[] | null = null;
  let stale = true;
  let checkedAt = 0;
  let timer = 0;
  let shown: string[] = [];

  const uniform = (program: WebGLProgram, name: string) => {
    let known = names.get(program);
    if (!known) names.set(program, known = new Map());
    if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name));
    return known.get(name)!;
  };
  const attributes = (program: WebGLProgram, list: readonly (readonly [string, number])[], stride: number) => {
    let offset = 0;
    for (const [name, size] of list) {
      const place = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(place);
      gl.vertexAttribPointer(place, size, gl.FLOAT, false, stride * 4, offset * 4);
      offset += size;
    }
  };

  // ---------------------------------------------------------------- Shapes

  function build(key: string, decks: Deck[]): Cell {
    const [x, y] = key.split('/').map(Number) as [number, number];
    const frame = frameAt(tileCorner(x + 0.5, y + 0.5));
    const list: Cell['decks'] = [];
    let points = 0;
    for (const deck of decks) { const local = deck.path.map((p) => into(frame, p)); list.push({ deck, first: points, local }); points += local.length; }
    const coveredFrom = neighbours(list);

    const data: number[] = [];
    const of: number[] = [];
    for (const { deck, first, local } of list) {
      const kind = KINDS.indexOf(deck.kind);
      const left = leftOf(local);
      const solid = deck.type === 'ramp';
      const corner = (i: number, offset: XY, dz: number, foot: boolean, normal: readonly number[], part: number, cover = 1e6) => {
        data.push(...local[i]!, ...offset, deck.heights[i]!, dz, foot ? 1 : 0, ...normal, part, kind, cover);
        of.push(first + i);
      };
      /** A strip between two lines along the road, from point j to point i. */
      const strip = (j: number, i: number, a: [side: number, dz: number], b: [side: number, dz: number, foot: boolean], normal: readonly number[], part: number, cover?: number[]) => {
        const edge = (n: number, side: number): XY => [left[n]![0] * side, left[n]![1] * side];
        const aj = () => corner(j, edge(j, a[0]), a[1], false, normal, part, cover?.[j]);
        const ai = () => corner(i, edge(i, a[0]), a[1], false, normal, part, cover?.[i]);
        const bj = () => corner(j, edge(j, b[0]), b[1], b[2], normal, part, cover?.[j]);
        const bi = () => corner(i, edge(i, b[0]), b[1], b[2], normal, part, cover?.[i]);
        aj(); bj(); bi(); aj(); bi(); ai();
      };
      // Where decks join, a railing would stand in the middle of the road.
      const cover = [1, -1].map((side) => local.map((p, i) => coveredFrom(p, [left[i]![0] * side, left[i]![1] * side], deck.heights[i]!, deck)));
      let since = PILLAR_EVERY_M / 2;
      for (let i = 1; i < local.length; i++) {
        const j = i - 1;
        strip(j, i, [1, 0], [-1, 0, false], [0, 0, 1], TOP);
        [1, -1].forEach((side, s) => {
          const out = [left[i]![0] * side, left[i]![1] * side, 0];
          strip(j, i, [side, 0], [side, -1.1, solid], out, WALL, cover[s]);
          if (deck.kind !== 'rail') strip(j, i, [side, RAILING_M], [side, 0, false], out, RAIL, cover[s]);
        });
        since += Math.hypot(local[i]![0] - local[j]![0], local[i]![1] - local[j]![1]);
        if (solid || since < PILLAR_EVERY_M || deck.heights[i]! < 3) continue;
        since = 0;
        // A square pillar, in line with the road.
        const l = left[i]!;
        const plan = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([u, v]): XY => [(l[0] * u! + l[1] * v!) * 0.26, (l[1] * u! - l[0] * v!) * 0.26]);
        plan.forEach((a, n) => {
          const b = plan[(n + 1) % 4]!;
          const out = [(a[0] + b[0]) / 0.52, (a[1] + b[1]) / 0.52, 0];
          for (const [q, foot] of [[a, false], [b, false], [b, true], [a, false], [b, true], [a, true]] as const) corner(i, q, -1, foot, out, PILLAR);
        });
      }
    }

    const vao = gl.createVertexArray();
    const [still, moving] = [gl.createBuffer(), gl.createBuffer()];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, still);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    attributes(body!, [['at', 2], ['side', 2], ['rise', 3], ['normal', 3], ['look', 3]], FLOATS);
    gl.bindBuffer(gl.ARRAY_BUFFER, moving);
    attributes(body!, [['ground', 3]], 3);
    gl.bindVertexArray(null);
    const cell: Cell = {
      frame, decks: list, of: new Uint32Array(of), vao, still, moving, hasGlass: false, seenAt: 0,
      ground: new Float32Array(points).fill(NaN), base: new Float32Array(points), alpha: new Float32Array(points).fill(1),
    };
    for (const { deck, first } of list) homes.set(deck, { cell, first });
    return cell;
  }

  function drop(cell: Cell): void {
    gl.deleteVertexArray(cell.vao);
    gl.deleteBuffer(cell.still);
    gl.deleteBuffer(cell.moving);
    for (const { deck } of cell.decks) homes.delete(deck);
  }

  /** Puts decks on the ground as it is drawn now. Returns whether anything moved. */
  function settle(cell: Cell): boolean {
    let moved = false;
    for (const { deck, first } of cell.decks) {
      const n = deck.path.length;
      for (let i = 0; i < n; i++) {
        const g = map.queryTerrainElevation(deck.path[i]!) ?? 0;
        if (!(Math.abs(g - cell.ground[first + i]!) < 0.25)) { cell.ground[first + i] = g; moved = true; }
      }
      // A deck runs straight between its ends, whatever the ground below does. A ramp follows the ground.
      const [from, to] = [cell.ground[first]!, cell.ground[first + n - 1]!];
      for (let i = 0; i < n; i++) {
        const g = cell.ground[first + i]!;
        cell.base[first + i] = deck.type === 'ramp' ? g : Math.max(g, mix(from, to, i / (n - 1)));
      }
    }
    return moved;
  }

  /** Makes decks see-through where the chosen route passes below them. */
  function openWindows(cell: Cell): void {
    cell.alpha.fill(1);
    cell.hasGlass = false;
    const route = scene().routes.find((r) => r.selected);
    if (!route) return;
    const path = route.path.map((p) => into(cell.frame, p));
    const total = cumulativeDistances(route.path);
    const inside: number[] = [];
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1]!, path[i]!];
      if (Math.min(a[0], b[0]) < 1400 && Math.max(a[0], b[0]) > -1400 && Math.min(a[1], b[1]) < 1400 && Math.max(a[1], b[1]) > -1400) inside.push(i);
    }
    if (inside.length === 0) return;
    const passesBelow = (p: XY, height: number) => inside.some((i) => {
      const [a, b] = [path[i - 1]!, path[i]!];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) < 9 && heightAt(route.parts, mix(total[i - 1]!, total[i]!, t)) + 2.4 < height;
    });
    for (const { deck, first, local } of cell.decks) {
      const along = cumulativeDistances(deck.path);
      const over = along.filter((_, n) => deck.heights[n]! > 3 && passesBelow(local[n]!, deck.heights[n]!));
      if (over.length === 0) continue;
      cell.hasGlass = true;
      along.forEach((m, n) => {
        const away = Math.min(...over.map((o) => Math.abs(o - m)));
        cell.alpha[first + n] = Math.min(1, GLASS + Math.max(0, away - 10) / 26);
      });
    }
  }

  function upload(cell: Cell): void {
    const count = cell.of.length;
    const data = new Float32Array(count * 3);
    for (let v = 0; v < count; v++) {
      const i = cell.of[v]!;
      data[v * 3] = cell.base[i]!;
      data[v * 3 + 1] = cell.ground[i]!;
      data[v * 3 + 2] = cell.alpha[i]!;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, cell.moving);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
  }

  /** What heights are counted from at a place on a deck. */
  function baseOf(deck: Deck, at: number): number | null {
    const home = homes.get(deck);
    return home ? mix(home.cell.base[home.first + Math.floor(at)]!, home.cell.base[home.first + Math.ceil(at)]!, at % 1) : null;
  }

  function buildRibbons(routes: DeckRoute[]): void {
    for (const r of ribbons) { gl.deleteVertexArray(r.vao); gl.deleteBuffer(r.buffer); }
    ribbons = [];
    // The chosen route last, so that it lies on top.
    for (const route of [...routes].sort((a, b) => Number(a.selected) - Number(b.selected))) {
      for (const part of route.parts) {
        const frame = frameAt(part.profile[0]!.deck.path[0]!);
        const points: { at: XY; h: number; base: number; m: number }[] = [];
        for (const q of part.profile) {
          const base = baseOf(q.deck, q.at);
          // In the middle of the deck. The route's own points may lie a metre beside it.
          const at = into(frame, placeOn(q.deck, q.at));
          const last = points.at(-1);
          if (base !== null && (!last || Math.hypot(at[0] - last.at[0], at[1] - last.at[1]) > 1)) points.push({ at, h: q.heightM, base, m: q.m });
        }
        if (points.length < 2) continue;
        const left = leftOf(points.map((p) => p.at));
        const data = points.flatMap((p, i) => [1, -1].flatMap((side) => [...p.at, left[i]![0] * side, left[i]![1] * side, p.h, p.base, p.m, side]));
        const vao = gl.createVertexArray();
        const buffer = gl.createBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
        attributes(line!, [['at', 2], ['side', 2], ['rise', 4]], 8);
        gl.bindVertexArray(null);
        ribbons.push({ frame, vao, buffer, count: points.length * 2, route });
      }
    }
  }

  // ---------------------------------------------------------------- Keeping up with the map

  /** The shape of the ground loads bit by bit and gets finer while moving, so it is looked at again now and then. */
  const recheck = () => {
    stale = true;
    timer ||= window.setTimeout(() => { timer = 0; if (stale && map.getZoom() >= DECK_ZOOM) map.triggerRepaint(); }, 350);
  };
  const onData = (e: { sourceId: string }) => { if (e.sourceId === 'ground') recheck(); };

  function prepare(): string[] {
    const keys = tilesInView(map);
    wantLevels(keys);
    const { routes } = scene();
    const newRoutes = routes !== drawnRoutes;
    drawnRoutes = routes;
    let moved = newRoutes;
    if (newRoutes) for (const cell of cells.values()) { openWindows(cell); upload(cell); }
    for (const key of keys) {
      const decks = levelsIn(key)?.decks;
      if (!decks?.length) continue;
      let cell = cells.get(key);
      if (!cell) { cell = build(key, decks); cells.set(key, cell); settle(cell); openWindows(cell); upload(cell); moved = true; }
      cell.seenAt = performance.now();
    }
    if (stale && performance.now() - checkedAt > 300) {
      stale = false;
      checkedAt = performance.now();
      for (const key of keys) { const cell = cells.get(key); if (cell && settle(cell)) { upload(cell); moved = true; } }
    }
    if (cells.size > 30) {
      const [key, cell] = [...cells].reduce((a, b) => (a[1].seenAt < b[1].seenAt ? a : b));
      drop(cell);
      cells.delete(key);
    }
    if (moved) buildRibbons(routes);
    return keys;
  }

  /** Roads on the map are drawn wider than they are. Heights grow in step, so that they stay easy to see. */
  function scales() {
    const zoom = map.getZoom();
    const mpp = metresPerPixel(map.getCenter().lat, zoom);
    const half = KINDS.map((k) => ((roadWidth(k, zoom) + 1.8) * mpp) / 2);
    const rising = Math.min(1, Math.max(0, (zoom - DECK_ZOOM) / 0.5));
    const lift = Math.max(1.5, Math.min(2.6, (half[1]! * 2) / 6.5)) * (0.25 + 0.75 * rising);
    return { zoom, mpp, half, lift, thick: Math.max(1, Math.min(3, mpp / 0.4)) };
  }

  function bodies(matrix: ArrayLike<number>, glass: boolean): void {
    const { look } = scene();
    const { half, lift, thick } = scales();
    gl.useProgram(body);
    gl.uniform1fv(uniform(body!, 'halfWidth'), half);
    gl.uniform1f(uniform(body!, 'lift'), lift);
    gl.uniform1f(uniform(body!, 'thick'), thick);
    gl.uniform1f(uniform(body!, 'night'), look.night ? 1 : 0);
    gl.uniform3fv(uniform(body!, 'tops'), KINDS.flatMap((k) => look.tops[k]));
    gl.uniform3fv(uniform(body!, 'others'), [...look.wall, ...look.wall, ...look.rail, ...look.wall]);
    gl.uniform1f(uniform(body!, 'glass'), glass ? 1 : 0);
    for (const key of shown) {
      const cell = cells.get(key);
      if (!cell || (glass && !cell.hasGlass)) continue;
      gl.uniformMatrix4fv(uniform(body!, 'place'), false, multiply(matrix, placeOf(cell.frame)));
      gl.bindVertexArray(cell.vao);
      gl.drawArrays(gl.TRIANGLES, 0, cell.of.length);
    }
    gl.bindVertexArray(null);
  }

  return {
    start(m: GlMap, context: WebGL2RenderingContext): void {
      map = m;
      gl = context;
      body = link(gl, VERTEX, FRAGMENT);
      line = link(gl, LINE_VERTEX, LINE_FRAGMENT);
      map.on('moveend', recheck);
      map.on('sourcedata', onData);
    },

    stop(): void {
      clearTimeout(timer);
      timer = 0;
      map.off('moveend', recheck);
      map.off('sourcedata', onData);
      for (const cell of cells.values()) drop(cell);
      cells.clear();
      homes = new WeakMap();
      buildRibbons([]);
      drawnRoutes = null;
      shown = [];
      for (const p of [body, line]) if (p) gl.deleteProgram(p);
      names.clear();
      body = line = null;
    },

    /** Decks and the routes on them. */
    draw(matrix: ArrayLike<number>): void {
      shown = [];
      if (!body || !line || map.getZoom() < DECK_ZOOM) return;
      shown = prepare();
      gl.disable(gl.CULL_FACE);
      bodies(matrix, false);
      if (ribbons.length === 0) return;

      const { look, passedM } = scene();
      const { zoom, mpp, lift } = scales();
      gl.useProgram(line);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.uniform1f(uniform(line, 'lift'), lift);
      gl.uniform1f(uniform(line, 'metre'), mpp);
      gl.uniform3fv(uniform(line, 'behind'), look.passed);
      gl.uniform3fv(uniform(line, 'arrow'), look.arrow);
      for (const { frame, vao, count, route: { selected, usable } } of ribbons) {
        const [inner, outer] = routeWidth(selected, zoom);
        gl.polygonOffset(selected ? -3 : -2, selected ? -3 : -2);
        gl.uniform1f(uniform(line, 'halfWidth'), (outer * mpp) / 2);
        gl.uniform1f(uniform(line, 'edgeFrom'), inner / outer);
        gl.uniform1f(uniform(line, 'passed'), selected ? passedM : -1);
        gl.uniform1f(uniform(line, 'arrows'), selected ? 1 : 0);
        gl.uniform3fv(uniform(line, 'fill'), !usable ? look.blocked : selected ? look.route : look.other);
        gl.uniform3fv(uniform(line, 'edge'), selected ? look.routeEdge : look.otherEdge);
        gl.uniformMatrix4fv(uniform(line, 'place'), false, multiply(matrix, placeOf(frame)));
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, count);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindVertexArray(null);
    },

    /** Decks above the route. Drawn after the vehicle, so that it is seen to pass below them. */
    drawGlass(matrix: ArrayLike<number>): void {
      if (!body || shown.length === 0) return;
      gl.disable(gl.CULL_FACE);
      bodies(matrix, true);
    },

    /** Height of the road surface at a place on a route, in the map's own metres, or null on the ground. */
    heightOn(parts: RaisedPart[], p: LatLng, alongM: number | null): number | null {
      if (!body || map.getZoom() < DECK_ZOOM) return null;
      const { lift } = scales();
      for (const part of parts) {
        if (alongM !== null && (alongM < part.fromM - 80 || alongM > part.toM + 80)) continue;
        const path = part.profile.map((q) => placeOn(q.deck, q.at));
        const on = path.length > 1 ? locateOnPath(path, part.profile.map((q) => q.m), p) : null;
        if (!on || on.offsetM > 9) continue;
        const [a, b] = [part.profile[on.segment]!, part.profile[on.segment + 1]!];
        const [za, zb] = [baseOf(a.deck, a.at), baseOf(b.deck, b.at)];
        if (za === null || zb === null) continue;
        const t = b.m === a.m ? 0 : (on.alongM - a.m) / (b.m - a.m);
        return mix(za + a.heightM * lift, zb + b.heightM * lift, Math.max(0, Math.min(1, t))) + 0.3;
      }
      return null;
    },
  };
}

function placeOn(deck: Deck, at: number): LatLng {
  const [a, b] = [deck.path[Math.floor(at)]!, deck.path[Math.ceil(at)]!];
  return { lat: mix(a.lat, b.lat, at % 1), lng: mix(a.lng, b.lng, at % 1) };
}

/** Finds how wide a deck has to be drawn before its edge lies on another deck at about the same height. */
function neighbours(list: Cell['decks']): (p: XY, out: XY, height: number, own: Deck) => number {
  const SIZE = 30;
  const REACH = 2 * HALF_WIDTHS.at(-1)!;
  const wide = new Map(KINDS.map((k) => [k, roadWidth(k, 16)]));
  const near = new Map<string, { a: XY; b: XY; ha: number; hb: number; deck: Deck }[]>();
  for (const { deck, local } of list) {
    for (let i = 1; i < local.length; i++) {
      const [a, b] = [local[i - 1]!, local[i]!];
      const piece = { a, b, ha: deck.heights[i - 1]!, hb: deck.heights[i]!, deck };
      for (let x = Math.floor((Math.min(a[0], b[0]) - REACH) / SIZE); x <= (Math.max(a[0], b[0]) + REACH) / SIZE; x++) {
        for (let y = Math.floor((Math.min(a[1], b[1]) - REACH) / SIZE); y <= (Math.max(a[1], b[1]) + REACH) / SIZE; y++) {
          const there = near.get(`${x},${y}`);
          if (there) there.push(piece); else near.set(`${x},${y}`, [piece]);
        }
      }
    }
  }
  return (p, out, height, own) => {
    const others = (near.get(`${Math.floor(p[0] / SIZE)},${Math.floor(p[1] / SIZE)}`) ?? []).filter((s) => s.deck !== own && Math.min(s.ha, s.hb) < height + 1.6 && Math.max(s.ha, s.hb) > height - 1.6);
    if (others.length === 0) return 1e6;
    return HALF_WIDTHS.find((w) => others.some((s) => {
      const q: XY = [p[0] + out[0] * w, p[1] + out[1] * w];
      const [dx, dy] = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
      const t = ((q[0] - s.a[0]) * dx + (q[1] - s.a[1]) * dy) / (dx * dx + dy * dy || 1);
      if (t < 0 || t > 1 || Math.abs(mix(s.ha, s.hb, t) - height) > 1.6) return false;
      return Math.hypot(q[0] - s.a[0] - dx * t, q[1] - s.a[1] - dy * t) < (w * wide.get(s.deck.kind)!) / wide.get(own.kind)!;
    })) ?? 1e6;
  };
}
