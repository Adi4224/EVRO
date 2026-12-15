import { MercatorCoordinate, type CustomLayerInterface, type Map as GlMap } from 'maplibre-gl';
import type { RaisedPart } from '@evro/core';
import { createDecks, link, metresPerPixel, multiply, type DeckScene } from './decks.ts';
import { FLOATS_PER_CORNER, MODELS, type ModelName } from './models.ts';

/**
 * Draws the 3D objects into the map itself, so they turn, tilt and scale with
 * it. They stand still: without a change on the map, nothing is drawn again.
 */

export interface Thing {
  model: ModelName;
  lng: number;
  lat: number;
  headingDeg: number;
  /** The raised parts of the road it is on, and how far along the route it is when that is known. */
  on: { parts: RaisedPart[]; alongM: number | null } | null;
}

/** Further out than this, the ordinary signs and symbols are easier to read. */
export const NEAR_ZOOM = 14;

const VERTEX = `#version 300 es
in vec3 position; in vec3 normal; in vec4 colour; in float lamp;
uniform mat4 place; uniform vec2 turn; uniform float night;
out vec4 shade;
void main() {
  gl_Position = place * vec4(position, 1.0);
  // The sun stands in the north-west, like the light on the buildings.
  vec3 n = vec3(normal.x * turn.y + normal.y * turn.x, -normal.x * turn.x + normal.y * turn.y, normal.z);
  float sun = max(0.0, dot(n, normalize(vec3(-0.45, 0.35, 0.82))));
  vec3 lit = lamp > 0.5 ? colour.rgb : colour.rgb * mix(0.62 + 0.42 * sun, 0.46 + 0.42 * sun, night);
  shade = vec4(min(lit, 1.0) * colour.a, colour.a);
}`;
const FRAGMENT = `#version 300 es
precision mediump float; in vec4 shade; out vec4 result; void main() { result = shade; }`;

type Layer = CustomLayerInterface & { id: string };

/** Two layers: raised roads below the names on the map, and vehicles and barriers above everything. */
export function createLayers(things: () => Thing[], roads: () => DeckScene, isNight: () => boolean): { decks: Layer; models: Layer } {
  const decks = createDecks(roads);
  let map: GlMap;
  let program: WebGLProgram | null = null;
  let decksOn = false;
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  const meshes = new Map<ModelName, { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number }>();

  /** Loaded when first needed. Most trips show one kind of vehicle. */
  function meshOf(gl: WebGL2RenderingContext, name: ModelName) {
    const known = meshes.get(name);
    if (known) return known;
    const data = MODELS[name].build();
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    let offset = 0;
    for (const [attribute, size] of [['position', 3], ['normal', 3], ['colour', 4], ['lamp', 1]] as const) {
      const at = gl.getAttribLocation(program!, attribute);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, FLOATS_PER_CORNER * 4, offset * 4);
      offset += size;
    }
    gl.bindVertexArray(null);
    const mesh = { vao, buffer, count: data.length / FLOATS_PER_CORNER };
    meshes.set(name, mesh);
    return mesh;
  }

  return {
    decks: {
      id: 'decks', type: 'custom', renderingMode: '3d',
      onAdd(m, gl) { decks.start(m, gl as WebGL2RenderingContext); decksOn = true; },
      onRemove() { decks.stop(); decksOn = false; },
      render(_gl, { defaultProjectionData }) { decks.draw(defaultProjectionData.mainMatrix as ArrayLike<number>); },
    },
    models: {
      id: 'models', type: 'custom', renderingMode: '3d',
      onAdd(m, gl) {
        map = m;
        // The map works without these objects.
        program = link(gl as WebGL2RenderingContext, VERTEX, FRAGMENT);
        if (program) for (const name of ['place', 'turn', 'night']) uniforms.set(name, gl.getUniformLocation(program, name));
      },
      onRemove(_map, context) {
        const gl = context as WebGL2RenderingContext;
        for (const { vao, buffer } of meshes.values()) { gl.deleteVertexArray(vao); gl.deleteBuffer(buffer); }
        meshes.clear();
        if (program) gl.deleteProgram(program);
        program = null;
      },
      render(context, { defaultProjectionData }) {
        const gl = context as WebGL2RenderingContext;
        const zoom = map.getZoom();
        const matrix = defaultProjectionData.mainMatrix as ArrayLike<number>;
        const view = map.getBounds();
        const list = program && zoom >= NEAR_ZOOM ? things().filter((t) => view.contains([t.lng, t.lat])) : [];
        gl.disable(gl.CULL_FACE);
        if (list.length) {
          gl.useProgram(program);
          gl.uniform1f(uniforms.get('night')!, isNight() ? 1 : 0);
          const placed = list.map((t) => {
            const { px, m } = MODELS[t.model];
            const height = (decksOn && t.on ? decks.heightOn(t.on.parts, t, t.on.alongM) : null) ?? map.queryTerrainElevation([t.lng, t.lat]) ?? 0;
            const ground = MercatorCoordinate.fromLngLat([t.lng, t.lat], height);
            // Never drawn smaller than it really is.
            const k = ground.meterInMercatorCoordinateUnits() * Math.max(1, (px * metresPerPixel(t.lat, zoom)) / m);
            const angle = (t.headingDeg * Math.PI) / 180;
            const [s, c] = [Math.sin(angle), Math.cos(angle)];
            return { s, c, mesh: meshOf(gl, t.model), clear: t.model === 'beam', place: multiply(matrix, [c * k, s * k, 0, 0, s * k, -c * k, 0, 0, 0, 0, k, 0, ground.x, ground.y, ground.z, 1]) };
          });
          const draw = (cut: boolean) => {
            for (const { s, c, mesh, clear, place } of placed) {
              gl.uniformMatrix4fv(uniforms.get('place')!, false, place);
              gl.uniform2f(uniforms.get('turn')!, s, c);
              // See-through shapes must not hide what is drawn after them.
              gl.depthMask(cut || !clear);
              gl.bindVertexArray(mesh.vao);
              gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
            }
          };
          // A vehicle must never be hidden behind a building. So its outline is first cut out of
          // what stands in front, and then it is drawn there with its own depth.
          const [near, far] = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
          gl.colorMask(false, false, false, false);
          gl.depthRange(1, 1);
          gl.depthFunc(gl.ALWAYS);
          draw(true);
          gl.colorMask(true, true, true, true);
          gl.depthRange(near!, far!);
          gl.depthFunc(gl.LEQUAL);
          draw(false);
          gl.depthMask(true);
          gl.bindVertexArray(null);
        }
        if (decksOn) decks.drawGlass(matrix);
      },
    },
  };
}
