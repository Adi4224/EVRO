/**
 * The few 3D objects on the map, built from simple shapes. One unit is one
 * metre. X points right, Y forward and Z up.
 */

import type { VehicleKind } from '@evro/core';

type V3 = [number, number, number];
type Colour = [r: number, g: number, b: number, a: number];

/** How a surface is lit. Lamps ignore the light around them. Nothing blinks. */
const LIT = 0;
const LAMP = 1;

/** Position, normal, colour and lamp of each corner. */
export const FLOATS_PER_CORNER = 11;

const rgb = (hex: string, a = 1): Colour => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
};

const WHITE = rgb('#F6F8F8');
const SHADE = rgb('#DDE4E5');
const GLASS = rgb('#22343D');
const RED = rgb('#D0181F');
const YELLOW = rgb('#F7C21A');
const DARK = rgb('#23282B');
const STEEL = rgb('#9FADB2');
const BLUE_LAMP = rgb('#2E8BFF');
const RED_LAMP = rgb('#FF3B30');
const AMBER_LAMP = rgb('#FFB300');
const LIGHT = rgb('#FFF6D6');
const FIRE = rgb('#C8161D');
const NAVY = rgb('#1F3B70');
const CAR = rgb('#2F74B5');
const BIKE = rgb('#23282B');
const TANK = rgb('#2B3135');
const SEAT = rgb('#3A3532');

class Mesh {
  readonly data: number[] = [];

  /** A flat shape with its corners in order, seen from the side `normal` points to. */
  face(corners: V3[], colour: Colour | Colour[], lamp = LIT, normal = normalOf(corners)): this {
    const at = (i: number) => {
      const c = (Array.isArray(colour[0]) ? (colour as Colour[])[i]! : colour) as Colour;
      this.data.push(...corners[i]!, ...normal, ...c, lamp);
    };
    for (let i = 1; i < corners.length - 1; i++) { at(0); at(i); at(i + 1); }
    return this;
  }

  box([x0, x1]: [number, number], [y0, y1]: [number, number], [z0, z1]: [number, number], colour: Colour, lamp = LIT): this {
    return this.prism([[y0, z0], [y1, z0], [y1, z1], [y0, z1]], [x0, x1], colour, lamp);
  }

  /** A side view (Y and Z, in either order around) stretched from left to right. */
  prism(side: [number, number][], [x0, x1]: [number, number], colour: Colour, lamp = LIT): this {
    const area = side.reduce((sum, [y, z], i) => { const [y2, z2] = side[(i + 1) % side.length]!; return sum + y * z2 - y2 * z; }, 0);
    const s = area > 0 ? side : [...side].reverse();
    this.face(s.map(([y, z]) => [x1, y, z]), colour, lamp);
    this.face([...s].reverse().map(([y, z]) => [x0, y, z]), colour, lamp);
    s.forEach(([y, z], i) => {
      const [y2, z2] = s[(i + 1) % s.length]!;
      this.face([[x0, y, z], [x0, y2, z2], [x1, y2, z2], [x1, y, z]], colour, lamp);
    });
    return this;
  }

  wheel(y: number, [x0, x1]: [number, number], radius: number): this {
    const rim = Array.from({ length: 14 }, (_, i): [number, number] => [y + radius * Math.cos((i / 7) * Math.PI), radius + radius * Math.sin((i / 7) * Math.PI)]);
    return this.prism(rim, [x0, x1], DARK);
  }

  /** A round bar between two places. */
  bar(a: V3, b: V3, radius: number, colour: Colour, lamp = LIT): this {
    const along = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const u = unit(cross(along, Math.abs(along[2]) > 0.8 ? [1, 0, 0] : [0, 0, 1]));
    const v = cross(along, u);
    const n = 8;
    const rim = (c: V3, i: number): V3 => { const t = (i / n) * 2 * Math.PI; return [0, 1, 2].map((k) => c[k]! + radius * (u[k]! * Math.cos(t) + v[k]! * Math.sin(t))) as V3; };
    const out = (i: number): V3 => { const t = ((i + 0.5) / n) * 2 * Math.PI; return [0, 1, 2].map((k) => u[k]! * Math.cos(t) + v[k]! * Math.sin(t)) as V3; };
    for (let i = 0; i < n; i++) this.face([rim(a, i), rim(a, i + 1), rim(b, i + 1), rim(b, i)], colour, lamp, out(i));
    this.face(Array.from({ length: n }, (_, i) => rim(b, i)), colour, lamp, along);
    return this.face(Array.from({ length: n }, (_, i) => rim(a, i)), colour, lamp, [-along[0], -along[1], -along[2]]);
  }

  /** A rounded body through cross-sections from back to front. */
  loft(sections: { y: number; w: number; z: [number, number] }[], colour: Colour): this {
    const ring = ({ y, w, z: [z0, z1] }: (typeof sections)[number]): V3[] => {
      const h = z1 - z0;
      return [[w * 0.7, y, z0], [w, y, z0 + h * 0.4], [w * 0.78, y, z0 + h * 0.85], [w * 0.3, y, z1], [-w * 0.3, y, z1], [-w * 0.78, y, z0 + h * 0.85], [-w, y, z0 + h * 0.4], [-w * 0.7, y, z0]];
    };
    const rings = sections.map(ring);
    for (let i = 1; i < rings.length; i++) {
      const [a, b] = [rings[i - 1]!, rings[i]!];
      a.forEach((p, k) => { const q = (k + 1) % a.length; this.face([p, b[k]!, b[q]!, a[q]!], colour); });
    }
    return this.face(rings[0]!, colour).face([...rings.at(-1)!].reverse(), colour);
  }

  /** The upper part of a car: windows all round, posts at the corners and a roof. */
  cabin(base: [back: number, front: number, w: number, z: number], roof: [back: number, front: number, w: number, z: number], colour: Colour): this {
    const at = ([back, front, w, z]: typeof base): V3[] => [[-w, back, z], [w, back, z], [w, front, z], [-w, front, z]];
    const [low, high] = [at(base), at(roof)];
    for (let i = 0; i < 4; i++) {
      const k = (i + 1) % 4;
      this.face([low[i]!, low[k]!, high[k]!, high[i]!], GLASS).bar(low[i]!, high[i]!, 0.05, colour);
    }
    const [back, front, w, z] = roof;
    const middle = (front + back) / 2;
    for (const side of [-1, 1]) this.bar([side * base[2], middle, base[3]], [side * w, middle, z], 0.045, colour);
    return this.box([-w - 0.02, w + 0.02], [back - 0.04, front + 0.04], [z - 0.02, z + 0.07], colour);
  }

  /** A soft round patch on the ground. */
  patch(width: number, length: number, inner: Colour, lamp = LIT, z = 0.03): this {
    const n = 28;
    const outer: Colour = [inner[0], inner[1], inner[2], 0];
    const ring = (share: number, i: number): V3 => [share * (width / 2) * Math.cos((i / n) * 2 * Math.PI), share * (length / 2) * Math.sin((i / n) * 2 * Math.PI), z];
    for (let i = 0; i < n; i++) {
      this.face([[0, 0, z], ring(0.55, i), ring(0.55, i + 1)], inner, lamp, [0, 0, 1]);
      this.face([ring(0.55, i), ring(1, i), ring(1, i + 1), ring(0.55, i + 1)], [inner, outer, outer, inner], lamp, [0, 0, 1]);
    }
    return this;
  }

  build(): Float32Array { return new Float32Array(this.data); }
}

const cross = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const unit = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

function normalOf(c: V3[]): V3 {
  const [a, b, d] = [c[0]!, c[1]!, c[2]!];
  return unit(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [d[0] - a[0], d[1] - a[1], d[2] - a[2]]));
}

/** Red and yellow warning stripes in a V, as on the back of emergency vehicles. */
function chevrons(m: Mesh, y: number, halfWidth: number, [z0, z1]: [number, number], colours: [Colour, Colour]): void {
  const step = halfWidth / 6;
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [side * i * step, side * (i + 1) * step];
      const drop = (z1 - z0) * 0.35;
      const stripe: V3[] = [[a, y, z0 + drop], [b, y, z0], [b, y, z1 - drop], [a, y, z1]];
      m.face(side > 0 ? stripe : stripe.reverse(), colours[i % 2]!);
    }
  }
}

/** Blue on the left and red on the right, on a dark foot. */
function lightBar(m: Mesh, half: number, [y0, y1]: [number, number], z: number): void {
  m.box([-half - 0.03, half + 0.03], [y0 - 0.02, y1 + 0.02], [z, z + 0.08], DARK);
  m.box([-half, -0.12], [y0, y1], [z + 0.08, z + 0.3], BLUE_LAMP, LAMP).box([0.12, half], [y0, y1], [z + 0.08, z + 0.3], RED_LAMP, LAMP);
  m.box([-0.12, 0.12], [y0, y1], [z + 0.08, z + 0.26], WHITE);
}

/** A van ambulance. The rear and the roof carry the detail, because the map looks at it from behind and above. */
function ambulance(): Float32Array {
  const m = new Mesh();
  m.patch(3.6, 7.6, [0, 0, 0, 0.42]);
  for (const y of [-1.75, 1.95]) m.wheel(y, [-1.08, -0.78], 0.42).wheel(y, [0.78, 1.08], 0.42);
  // The cab slopes down at the front. The patient's part is taller.
  m.prism([[1.0, 0.42], [3.0, 0.42], [3.0, 1.12], [2.35, 1.4], [1.62, 2.28], [1.0, 2.28]], [-1, 1], WHITE);
  m.prism([[-3.0, 0.42], [1.2, 0.42], [1.2, 2.62], [0.95, 2.78], [-2.85, 2.78], [-3.0, 2.64]], [-1.07, 1.07], WHITE);
  m.box([-1.09, 1.09], [-3.02, 3.03], [0.34, 0.56], DARK);
  // Windows: a little outside the body, so they never flicker through it.
  m.face([[-0.88, 2.33, 1.46], [0.88, 2.33, 1.46], [0.8, 1.69, 2.23], [-0.8, 1.69, 2.23]], GLASS);
  for (const side of [-1, 1]) {
    const x = side * 1.015;
    const glass: V3[] = [[x, 1.28, 1.46], [x, 2.2, 1.46], [x, 1.6, 2.16], [x, 1.28, 2.16]];
    m.face(side > 0 ? glass : glass.reverse(), GLASS);
    m.box(side > 0 ? [1.07, 1.1] : [-1.1, -1.07], [-2.9, 1.15], [1.1, 1.42], RED);
    m.box(side > 0 ? [1.07, 1.09] : [-1.09, -1.07], [-1.6, -0.3], [1.72, 2.3], GLASS);
    // Rear lights, headlights.
    m.box(side > 0 ? [0.82, 1.04] : [-1.04, -0.82], [-3.05, -2.99], [1.42, 1.98], RED_LAMP, LAMP);
    m.box(side > 0 ? [0.6, 0.94] : [-0.94, -0.6], [2.98, 3.04], [0.72, 0.98], LIGHT, LAMP);
  }
  // Rear doors: windows above, then red and yellow warning stripes in a V.
  m.box([-0.76, -0.06], [-3.03, -2.99], [1.62, 2.32], GLASS).box([0.06, 0.76], [-3.03, -2.99], [1.62, 2.32], GLASS);
  chevrons(m, -3.04, 1.07, [0.6, 1.34], [RED, YELLOW]);
  // Roof: a cross that can be read from above, and the lamps.
  m.box([-0.86, 0.86], [-2.45, 0.1], [2.78, 2.8], SHADE);
  m.box([-0.2, 0.2], [-1.95, -0.4], [2.8, 2.84], RED).box([-0.775, 0.775], [-1.375, -0.975], [2.8, 2.84], RED);
  lightBar(m, 0.95, [0.42, 0.8], 2.78);
  m.box([-0.98, -0.62], [-2.86, -2.6], [2.78, 2.98], RED_LAMP, LAMP).box([0.62, 0.98], [-2.86, -2.6], [2.78, 2.98], BLUE_LAMP, LAMP);
  return m.build();
}

/** A fire engine: cab, equipment lockers with shutters, and a ladder on the roof. */
function fireTruck(): Float32Array {
  const m = new Mesh();
  m.patch(4.4, 10, [0, 0, 0, 0.42]);
  for (const y of [-2.55, -1.35, 2.55]) m.wheel(y, [-1.24, -0.86], 0.52).wheel(y, [0.86, 1.24], 0.52);
  m.box([-1.2, 1.2], [-3.95, 3.95], [0.42, 0.74], DARK);
  m.prism([[1.75, 0.6], [4, 0.6], [4, 1.5], [3.82, 2.72], [3.6, 2.82], [1.75, 2.82]], [-1.2, 1.2], FIRE);
  m.prism([[-4, 0.7], [1.62, 0.7], [1.62, 2.95], [-4, 2.95]], [-1.22, 1.22], FIRE);
  m.box([-1.15, 1.15], [1.6, 1.77], [0.8, 2.6], DARK);
  m.face([[-1.06, 4.02, 1.55], [1.06, 4.02, 1.55], [1.0, 3.86, 2.6], [-1.0, 3.86, 2.6]].reverse() as V3[], GLASS);
  for (const side of [-1, 1]) {
    const x = (a: number, b: number): [number, number] => (side > 0 ? [a, b] : [-b, -a]);
    m.box(x(1.2, 1.22), [2.75, 3.65], [1.6, 2.5], GLASS).box(x(1.2, 1.22), [1.95, 2.6], [1.6, 2.5], GLASS);
    // Shutters of the lockers, and a white band along the whole side.
    for (const y of [-3.8, -2.0, -0.2]) m.box(x(1.22, 1.25), [y, y + 1.62], [1.5, 2.7], STEEL);
    m.box(x(1.22, 1.25), [-4, 1.62], [1.12, 1.36], WHITE).box(x(1.2, 1.23), [1.75, 3.9], [1.12, 1.36], WHITE);
    m.box(x(0.72, 1.12), [3.98, 4.04], [0.86, 1.12], LIGHT, LAMP).box(x(0.9, 1.16), [-4.05, -3.99], [1.9, 2.4], RED_LAMP, LAMP);
    m.box(x(0.86, 1.2), [-3.9, 1.55], [2.95, 3.06], FIRE);
  }
  chevrons(m, -4.04, 0.86, [0.85, 2.6], [FIRE, YELLOW]);
  m.box([-0.86, 0.86], [-3.95, 1.55], [2.95, 2.98], DARK);
  // The ladder: light metal on a dark roof, so that it can be read from above.
  for (const x of [-0.62, -0.1]) m.box([x - 0.05, x + 0.05], [-3.9, 2.3], [3.14, 3.28], SHADE);
  for (let y = -3.7; y < 2.3; y += 0.46) m.box([-0.62, -0.1], [y, y + 0.09], [3.16, 3.24], SHADE);
  m.box([0.24, 0.72], [-3.3, -2.3], [2.98, 3.3], YELLOW).box([0.24, 0.72], [-1.7, 0.9], [2.98, 3.16], STEEL);
  lightBar(m, 1.02, [3.0, 3.42], 2.82);
  return m.build();
}

/** A police pickup with a double cab and a covered back. */
function police(): Float32Array {
  const m = new Mesh();
  m.patch(3.5, 7, [0, 0, 0, 0.42]);
  for (const y of [-1.62, 1.68]) m.wheel(y, [-0.98, -0.68], 0.42).wheel(y, [0.68, 0.98], 0.42);
  m.box([-0.96, 0.96], [-2.66, 2.66], [0.42, 0.62], DARK);
  m.prism([[-2.62, 0.5], [2.6, 0.5], [2.64, 0.95], [2.5, 1.16], [1.2, 1.28], [-2.62, 1.28]], [-0.95, 0.95], WHITE);
  m.cabin([-0.75, 1.3, 0.92, 1.24], [-0.62, 0.68, 0.78, 1.84], WHITE);
  // The covered back, in police blue.
  m.prism([[-2.6, 1.2], [-0.86, 1.2], [-0.86, 1.82], [-1.02, 1.92], [-2.46, 1.92], [-2.6, 1.8]], [-0.94, 0.94], NAVY);
  m.box([-0.8, 0.8], [-2.36, -1.08], [1.92, 1.94], rgb('#33538A'));
  for (const side of [-1, 1]) {
    const x = (a: number, b: number): [number, number] => (side > 0 ? [a, b] : [-b, -a]);
    m.box(x(0.95, 0.97), [-2.6, 2.5], [0.84, 1.0], NAVY).box(x(0.95, 0.97), [-2.6, 2.5], [0.72, 0.8], RED);
    m.box(x(0.56, 0.9), [2.58, 2.66], [0.74, 0.98], LIGHT, LAMP).box(x(0.72, 0.94), [-2.67, -2.61], [0.82, 1.2], RED_LAMP, LAMP);
  }
  m.box([-0.5, 0.5], [2.6, 2.68], [0.62, 0.94], DARK);
  // Blue and white squares across the back, as on patrol cars.
  for (let i = 0; i < 8; i++) for (const row of [0, 1]) m.box([-0.7 + i * 0.175, -0.7 + (i + 1) * 0.175], [-2.65, -2.61], [1.34 + row * 0.18, 1.52 + row * 0.18], (i + row) % 2 ? WHITE : NAVY);
  lightBar(m, 0.72, [0.16, 0.5], 1.9);
  return m.build();
}

/** An ordinary hatchback. */
function car(): Float32Array {
  const m = new Mesh();
  m.patch(3.1, 5.6, [0, 0, 0, 0.4]);
  for (const y of [-1.28, 1.3]) m.wheel(y, [-0.88, -0.64], 0.32).wheel(y, [0.64, 0.88], 0.32);
  m.box([-0.84, 0.84], [-2.02, 2.02], [0.24, 0.42], DARK);
  m.prism([[-2.06, 0.36], [2.04, 0.36], [2.1, 0.62], [1.98, 0.8], [1.0, 0.96], [-1.96, 0.98], [-2.1, 0.8]], [-0.86, 0.86], CAR);
  m.cabin([-1.86, 1.12, 0.82, 0.95], [-1.36, 0.36, 0.64, 1.42], CAR);
  m.box([-0.3, 0.3], [1.1, 1.92], [0.8, 0.83], CAR);
  for (const side of [-1, 1]) {
    const x = (a: number, b: number): [number, number] => (side > 0 ? [a, b] : [-b, -a]);
    m.box(x(0.5, 0.82), [1.98, 2.08], [0.58, 0.74], LIGHT, LAMP).box(x(0.5, 0.84), [-2.12, -2.04], [0.68, 0.86], RED_LAMP, LAMP);
    m.box(x(0.82, 1.0), [0.86, 1.02], [0.96, 1.1], CAR);
  }
  m.box([-0.26, 0.26], [-2.13, -2.08], [0.5, 0.62], WHITE);
  return m.build();
}

/**
 * A motorcycle after the TVS Ronin 225 in black: 2.04 m long with a 1.36 m
 * wheelbase, a round headlamp, a drop-shaped tank, a ribbed one-piece seat,
 * block tyres on black wheels, short fenders and a short black exhaust.
 */
function bike(): Float32Array {
  const m = new Mesh();
  // A pale patch, because a black motorcycle would vanish on a dark map.
  m.patch(1.5, 2.9, [0.94, 0.97, 0.97, 0.55]).patch(0.8, 2.2, [0, 0, 0, 0.4], LIT, 0.06);
  const [back, front, r] = [-0.62, 0.737, 0.31];
  for (const [y, w] of [[back, 0.075], [front, 0.06]] as const) {
    m.wheel(y, [-w, w], r);
    const disc = (radius: number, colour: Colour, x: [number, number]) => m.prism(Array.from({ length: 12 }, (_, i): [number, number] => [y + radius * Math.cos((i / 6) * Math.PI), r + radius * Math.sin((i / 6) * Math.PI)]), x, colour);
    disc(0.2, rgb('#3A4145'), [-w - 0.006, w + 0.006]);
    disc(0.13, STEEL, [w + 0.006, w + 0.022]);
    // Blocks of the tyre's tread.
    for (let i = 0; i < 14; i++) {
      const t = (i / 7) * Math.PI;
      const at: V3 = [0, y + (r + 0.004) * Math.cos(t), r + (r + 0.004) * Math.sin(t)];
      m.bar([-w * 0.8, at[1], at[2]], [w * 0.8, at[1], at[2]], 0.014, rgb('#3B4145'));
    }
  }
  for (const x of [-0.105, 0.105]) m.bar([x, front, r], [x, 0.47, 0.99], 0.034, rgb('#3A4145')).bar([x, 0.62, 0.62], [x, 0.49, 0.94], 0.042, BIKE);
  m.prism([[0.56, 0.6], [0.98, 0.585], [1.0, 0.61], [0.78, 0.665], [0.56, 0.65]], [-0.085, 0.085], BIKE);
  m.prism([[-0.98, 0.56], [-0.5, 0.64], [-0.5, 0.67], [-0.96, 0.62]], [-0.095, 0.095], BIKE);
  // Frame, engine and the plate below it.
  m.bar([0, 0.44, 0.9], [0, 0.1, 0.36], 0.045, BIKE).bar([0, -0.3, 0.68], [0, back, r], 0.05, BIKE);
  m.box([-0.15, 0.15], [-0.22, 0.26], [0.27, 0.5], rgb('#4A5256')).box([-0.11, 0.11], [0.02, 0.26], [0.48, 0.68], rgb('#646E73'));
  for (const z of [0.51, 0.56, 0.61]) m.box([-0.13, 0.13], [0.0, 0.28], [z, z + 0.018], STEEL);
  m.box([-0.1, 0.1], [-0.1, 0.34], [0.2, 0.28], STEEL);
  // The tank, with a bright edge on top where it catches the light.
  m.loft([{ y: -0.14, w: 0.1, z: [0.7, 0.83] }, { y: 0.02, w: 0.155, z: [0.68, 0.93] }, { y: 0.24, w: 0.185, z: [0.67, 0.97] }, { y: 0.38, w: 0.15, z: [0.7, 0.95] }, { y: 0.46, w: 0.08, z: [0.76, 0.9] }], TANK);
  m.box([-0.03, 0.03], [0.02, 0.36], [0.955, 0.985], rgb('#7C878C')).bar([0, 0.2, 0.96], [0, 0.2, 0.995], 0.042, STEEL);
  for (const side of [-1, 1]) m.box(side > 0 ? [0.165, 0.185] : [-0.185, -0.165], [0.1, 0.3], [0.8, 0.84], SHADE);
  // The seat with its ribs.
  m.loft([{ y: -0.86, w: 0.1, z: [0.74, 0.82] }, { y: -0.7, w: 0.135, z: [0.7, 0.84] }, { y: -0.34, w: 0.14, z: [0.7, 0.815] }, { y: -0.12, w: 0.105, z: [0.7, 0.81] }], SEAT);
  for (let y = -0.78; y < -0.14; y += 0.075) m.box([-0.1, 0.1], [y, y + 0.022], [0.812, y < -0.5 ? 0.848 : 0.828], rgb('#57504A'));
  // Handlebar, grips, mirrors and the round instrument, a little off the middle.
  m.bar([-0.3, 0.38, 1.05], [0.3, 0.38, 1.05], 0.016, STEEL);
  for (const side of [-1, 1]) {
    m.bar([side * 0.28, 0.38, 1.05], [side * 0.4, 0.33, 1.04], 0.026, DARK).bar([side * 0.29, 0.39, 1.05], [side * 0.37, 0.41, 1.16], 0.01, STEEL);
    m.bar([side * 0.37, 0.39, 1.16], [side * 0.37, 0.43, 1.16], 0.055, DARK);
    m.bar([side * 0.08, -0.78, 0.66], [side * 0.17, -0.82, 0.66], 0.02, AMBER_LAMP, LAMP);
  }
  m.bar([0.03, 0.47, 1.02], [0.03, 0.45, 1.07], 0.062, DARK).bar([0.03, 0.449, 1.071], [0.03, 0.446, 1.075], 0.048, rgb('#BFE3F2'), LAMP);
  // Headlamp with its T of light.
  m.bar([0, 0.5, 0.88], [0, 0.63, 0.87], 0.1, DARK).bar([0, 0.63, 0.87], [0, 0.634, 0.87], 0.085, rgb('#AEBBC0'));
  m.box([-0.075, 0.075], [0.634, 0.64], [0.875, 0.893], LIGHT, LAMP).box([-0.01, 0.01], [0.634, 0.64], [0.8, 0.875], LIGHT, LAMP);
  // Exhaust on the right, rear lamp, number plate.
  m.bar([0.1, 0.26, 0.5], [0.13, 0.3, 0.3], 0.024, STEEL).bar([0.13, 0.3, 0.3], [0.16, -0.18, 0.25], 0.026, rgb('#3A4145'));
  m.bar([0.16, -0.18, 0.25], [0.19, -0.6, 0.36], 0.055, rgb('#2E3437')).bar([0.19, -0.6, 0.36], [0.192, -0.63, 0.368], 0.045, STEEL);
  m.box([-0.07, 0.07], [-0.95, -0.91], [0.7, 0.76], RED_LAMP, LAMP).box([-0.08, 0.08], [-1.0, -0.99], [0.48, 0.58], WHITE);
  return m.build();
}

/** Three striped barriers across the road, facing along Y. */
function barricade(): Float32Array {
  const m = new Mesh();
  m.patch(10.5, 4.2, [0, 0, 0, 0.34]);
  for (const middle of [-2.5, 0, 2.5]) {
    const [left, right] = [middle - 1.12, middle + 1.12];
    for (const [z0, z1] of [[0.62, 0.98], [1.16, 1.52]] as const) {
      // Slanted stripes on both faces of a board, red and white in turn.
      m.box([left, right], [-0.045, 0.045], [z0, z1], WHITE);
      const n = 5;
      const w = (right - left) / n;
      for (let i = 0; i < n; i++) {
        const a = left + i * w;
        const front: V3[] = [[a, -0.05, z0], [a + w * 0.55, -0.05, z0], [a + w, -0.05, z1], [a + w * 0.45, -0.05, z1]];
        m.face(front, RED).face([...front].reverse().map(([x, , z]) => [x, 0.05, z]), RED);
      }
    }
    for (const x of [left + 0.14, right - 0.14]) {
      m.box([x - 0.05, x + 0.05], [-0.05, 0.05], [0, 1.6], STEEL).box([x - 0.06, x + 0.06], [-0.55, 0.55], [0, 0.1], STEEL);
      m.box([x - 0.11, x + 0.11], [-0.11, 0.11], [1.6, 1.84], AMBER_LAMP, LAMP);
    }
  }
  return m.build();
}

const BEAM_RADIUS = 1;
const BEAM_HEIGHT = 18;

/** A column of light over the destination, strongest at the ground. */
function beam(): Float32Array {
  const m = new Mesh();
  const strong = rgb('#FF4A45', 0.5);
  const gone = rgb('#FF4A45', 0);
  const n = 22;
  const at = (i: number, r: number, z: number): V3 => [r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI), z];
  m.patch(5.2, 5.2, rgb('#FF4A45', 0.5), LAMP);
  for (const [r, share] of [[BEAM_RADIUS, 0.55], [BEAM_RADIUS * 0.45, 1]] as const) {
    const foot: Colour = [strong[0], strong[1], strong[2], strong[3] * share];
    for (let i = 0; i < n; i++) m.face([at(i, r, 0), at(i + 1, r, 0), at(i + 1, r, BEAM_HEIGHT), at(i, r, BEAM_HEIGHT)], [foot, foot, gone, gone], LAMP);
  }
  return m.build();
}

export type ModelName = VehicleKind | 'barricade' | 'beam';

/** Size on screen in pixels, and the length in metres that it stands for. */
export const MODELS: Record<ModelName, { px: number; m: number; build: () => Float32Array }> = {
  ambulance: { px: 66, m: 6, build: ambulance },
  fire_truck: { px: 80, m: 8, build: fireTruck },
  police: { px: 62, m: 5.3, build: police },
  car: { px: 52, m: 4.2, build: car },
  bike: { px: 48, m: 2.04, build: bike },
  barricade: { px: 84, m: 7.4, build: barricade },
  beam: { px: 15, m: 2 * BEAM_RADIUS, build: beam },
};
