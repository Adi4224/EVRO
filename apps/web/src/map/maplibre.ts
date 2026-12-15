import { GeoJSONSource, Map as GlMap, Marker, ScaleControl, setWorkerUrl, type PointLike } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { bearingDeg, boundsOf, cumulativeDistances, distanceM, interpolate, isRoadblock, locateOnPath, offsetPoint, type LatLng } from '@evro/core';
import { vehicleOffset, viewPadding, type MapAdapter, type MapEvents, type Scene, type TappedPlace } from './control.ts';
import { tilesInView, type DeckScene } from './decks.ts';
import { createLayers, NEAR_ZOOM, type Thing } from './layer3d.ts';
import { wantLevels } from './levels.ts';
import { limitLines, LIMITS_FROM_ZOOM, wantLimits } from './limits.ts';
import { FAR_ZOOM, isShown, markersFor, type MarkerSpec, pressed, stretch } from './markers.ts';
import { drawSign, placeLabel } from './places.ts';
import { buildStyle, deckLook, drawIcon, ICON_SCALE, type StyleInput } from './style.ts';

setWorkerUrl(workerUrl);

const INDIA = { center: [80.5, 21.5] as [number, number], zoom: 4.2 };
/** In 3D the app opens with the Earth and flies to India. */
const EARTH = { center: [72, 12] as [number, number], zoom: 1.7 };
const FOLLOW_ZOOM = 17;
/** Closer in 3D, where the levels of a flyover have to be told apart. */
const FOLLOW_ZOOM_3D = 17.4;
/** How far the camera leans in 3D: over the whole route, and behind the vehicle. */
const LEAN = 48;
const LEAN_DRIVING = 62;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** Satellite alone shows no roads, so there are none to raise. */
const hasDecks = (scene: Scene) => scene.threeD && scene.hasLevels && scene.base !== 'satellite';
const styleFor = (scene: Scene) => buildStyle({ ...scene, decks: hasDecks(scene), data: dataFor(scene) });
const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

interface Placed {
  marker: Marker;
  spec: MarkerSpec;
  /** A glide in progress. */
  glide: { from: LatLng; fromHeading: number; started: number } | null;
}

/** The OpenStreetMap version of the map. */
export function createMapLibre(container: HTMLElement, first: Scene, events: MapEvents): MapAdapter {
  let scene = first;
  const intro = first.threeD && !calm.matches && !document.hidden && !first.origin && !first.destination;
  const map = new GlMap({
    container,
    ...(intro ? EARTH : INDIA),
    style: styleFor(first),
    maxPitch: 75,
    attributionControl: { customAttribution: 'Routes: Valhalla by FOSSGIS. Search: Photon by komoot.' },
    canvasContextAttributes: { antialias: true },
  });
  map.addControl(new ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-right');
  // Debugging in the browser console only. Nothing in the app reads this.
  if (import.meta.env.DEV) Object.assign(window, { evroMap: map });

  map.setMissingStyleImageResolver(async (id) => {
    // Road numbers are drawn in the interface's own typeface.
    await document.fonts.load('800 11px "Overpass Variable"').catch(() => undefined);
    const image = id.startsWith('sign|') ? await drawSign(id.slice(5), ICON_SCALE) : drawIcon(id);
    if (image && !map.hasImage(id)) map.addImage(id, image, { pixelRatio: ICON_SCALE });
  });

  let warnedAt = 0;
  let settlesAt = 0;
  /** What the camera was last told to follow. Null once anything else has moved it. */
  let followed: { at: LatLng; headingDeg: number; down: number } | null = null;
  let following = false;
  map.on('movestart', () => { if (!following) followed = null; });
  map.on('resize', () => { followed = null; });
  map.on('error', (e) => {
    const error = e.error as Error & { status?: number };
    if (error?.name === 'AbortError' || Date.now() - warnedAt < 30_000) return;
    warnedAt = Date.now();
    console.warn('Map:', error);
    events.onProblem('Part of the map could not be loaded. Routes and navigation still work.');
  });

  /** The sign of a place under the pointer, with its name. */
  const placeAt = ({ x, y }: { x: number; y: number }): TappedPlace | null => {
    const layers = ['hospital', 'airport', 'place'].filter((id) => map.getLayer(id));
    const hit = layers.length ? map.queryRenderedFeatures([[x - 3, y - 3], [x + 3, y + 3]], { layers })[0] : undefined;
    if (hit?.geometry.type !== 'Point') return null;
    const { properties: p, geometry } = hit;
    const label = placeLabel(hit.layer.id, p);
    return { name: String(p['name:en'] ?? p.name_en ?? p['name:latin'] ?? p.name ?? label), label, location: { lat: geometry.coordinates[1]!, lng: geometry.coordinates[0]! } };
  };

  map.on('click', (e) => {
    const { x, y } = e.point;
    const place = placeAt(e.point);
    if (place) return events.onClick({ lat: e.lngLat.lat, lng: e.lngLat.lng }, { x, y }, place);
    if (!scene.picking && map.getLayer('route-hit')) {
      const box: [PointLike, PointLike] = [[x - 4, y - 4], [x + 4, y + 4]];
      const hit = map.queryRenderedFeatures(box, { layers: ['route-hit'] })[0];
      if (hit) return events.onRouteClick(String(hit.properties.id));
    }
    events.onClick({ lat: e.lngLat.lat, lng: e.lngLat.lng }, { x, y });
  });
  map.on('mousemove', (e) => {
    const over = !scene.picking && (placeAt(e.point) !== null || (map.getLayer('route-hit') && map.queryRenderedFeatures(e.point, { layers: ['route-hit'] }).length > 0));
    map.getCanvas().style.cursor = scene.picking ? 'crosshair' : over ? 'pointer' : '';
  });
  map.on('movestart', (e) => { if (e.originalEvent) { settlesAt = 0; events.onUserMove(); } });

  const placed = new Map<string, Placed>();

  /** How far along the route is drawn as driven. */
  let drawnPassedM = 0;
  const showData = () => {
    const data = dataFor(scene);
    drawnPassedM = scene.passedM;
    map.getSource<GeoJSONSource>('routes')?.setData(data.routes);
    map.getSource<GeoJSONSource>('accuracy')?.setData(data.accuracy);
  };
  const showLimits = () => map.getSource<GeoJSONSource>('limits')?.setData(limitsFor(scene));
  const loadLimits = () => wantLimits('view', scene.overlays.speed_limits && scene.base !== 'satellite' ? tilesInView(map, LIMITS_FROM_ZOOM) : []);
  // A style loads a moment after it is set, and has no sources to update until
  // then. Whatever changed in between is drawn here.
  map.on('style.load', () => { showData(); showLimits(); });

  const markZoom = () => {
    container.classList.toggle('is-far', map.getZoom() < FAR_ZOOM);
    container.classList.toggle('has-models', scene.threeD && map.getZoom() >= NEAR_ZOOM && map.getLayer('models') !== undefined);
  };
  map.on('zoom', markZoom);

  // ---------------------------------------------------------------- 3D objects

  const roadDirection = new Map<string, number>();

  /** Barriers stand across the road, so this finds its direction: on a route, else on the map's own roads. */
  function directionAt(id: string, at: LatLng): number {
    const known = roadDirection.get(id);
    if (known !== undefined) return known;
    let best = { gap: 40, bearing: 0 };
    const consider = (path: LatLng[]) => {
      const on = path.length > 1 ? locateOnPath(path, path.map(() => 0), at) : null;
      if (on && on.offsetM < best.gap) best = { gap: on.offsetM, bearing: bearingDeg(path[on.segment]!, path[on.segment + 1]!) };
    };
    for (const r of scene.routes) consider(r.route.path);
    if (best.gap > 12 && map.getZoom() >= NEAR_ZOOM && map.isSourceLoaded('osm')) {
      for (const f of map.querySourceFeatures('osm', { sourceLayer: 'transportation' })) {
        const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
        for (const l of lines) if (l[0] && distanceM({ lat: l[0][1]!, lng: l[0][0]! }, at) < 4000) consider(l.map(([lng, lat]) => ({ lat: lat!, lng: lng! })));
      }
    }
    if (best.gap < 40) roadDirection.set(id, best.bearing);
    return best.bearing;
  }

  function things(): Thing[] {
    const list: Thing[] = [];
    const own = scene.routes.find((r) => r.selected);
    if (scene.destination) list.push({ model: 'beam', ...scene.destination, headingDeg: 0, on: null });
    for (const i of scene.incidents) {
      if (isRoadblock(i) && isShown(i, scene)) list.push({ model: 'barricade', ...i.location, headingDeg: directionAt(i.id, i.location), on: { parts: scene.routes.flatMap((r) => r.raised), alongM: null } });
    }
    for (const [key, { marker }] of placed) {
      const mine = key === 'me:driving';
      if (!mine && !key.startsWith('vehicle:')) continue;
      const { lng, lat } = marker.getLngLat();
      const other = scene.others.find((v) => key === `vehicle:${v.vehicleId}`);
      list.push({ model: mine ? scene.vehicle : other?.kind ?? 'ambulance', lng, lat, headingDeg: marker.getRotation(), on: mine && own ? { parts: own.raised, alongM: scene.passedM } : null });
    }
    return list;
  }

  /** The same list for as long as the routes stay the same, so that nothing is rebuilt without need. */
  let roads: { from: Scene['routes']; routes: DeckScene['routes'] } = { from: [], routes: [] };
  const roadScene = (): DeckScene => {
    if (roads.from !== scene.routes) roads = { from: scene.routes, routes: scene.routes.map((r) => ({ path: r.route.path, parts: r.raised, selected: r.selected, usable: r.usable })) };
    return { routes: roads.routes, passedM: scene.passedM, look: deckLook(scene.dark, scene.base === 'hybrid') };
  };
  const { decks, models } = createLayers(things, roadScene, () => scene.dark);
  // Setting a style drops layers it does not name, so these are put back.
  const keepModels = () => {
    try {
      // Raised roads lie above the buildings' shapes and below the names.
      const names = ['water-name', 'road-number'].find((id) => map.getLayer(id));
      for (const [layer, wanted, before] of [[decks, hasDecks(scene), names], [models, scene.threeD, undefined]] as const) {
        const there = map.getLayer(layer.id) !== undefined;
        if (wanted && !there) map.addLayer(layer, before);
        if (!wanted && there) map.removeLayer(layer.id);
      }
    } catch { /* The style is still loading. "style.load" comes next. */ }
    markZoom();
  };
  map.on('style.load', keepModels);
  // The layer for raised roads is added once the first heights are known.
  map.on('moveend', () => {
    if (scene.threeD && scene.base !== 'satellite') wantLevels(tilesInView(map));
    loadLimits();
  });
  if (intro) {
    map.once('load', () => {
      // Not when something has already moved the map.
      if (map.getZoom() === EARTH.zoom && !scene.origin && !scene.destination) map.flyTo({ ...INDIA, duration: 3200, essential: false });
    });
  }
  map.on('styledata', keepModels);

  // ---------------------------------------------------------------- Markers

  let frame = 0;

  function place(specs: MarkerSpec[]): void {
    const keep = new Set(specs.map((s) => s.key));
    for (const [key, p] of placed) if (!keep.has(key)) { p.marker.remove(); placed.delete(key); }
    for (const spec of specs) {
      const old = placed.get(spec.key);
      if (!old) { placed.set(spec.key, { marker: createMarker(spec), spec, glide: null }); continue; }
      const el = old.marker.getElement();
      if (old.spec.html !== spec.html) el.querySelector('.marker-body')!.innerHTML = spec.html;
      if (old.spec.label !== spec.label) { el.title = spec.label; el.setAttribute('aria-label', spec.label); }
      if (old.spec.z !== spec.z) el.style.zIndex = String(spec.z);
      const moved = old.spec.at.lat !== spec.at.lat || old.spec.at.lng !== spec.at.lng || old.spec.headingDeg !== spec.headingDeg;
      if (moved) {
        const shown = old.marker.getLngLat();
        // Standing at a light, the position still shifts by a hair. Nothing is redrawn for that.
        if (spec.moveMs > 0 && isSamePlace(old.spec.at, old.spec.headingDeg ?? 0, spec.at, spec.headingDeg ?? 0)) { old.spec = { ...spec, at: old.spec.at, headingDeg: old.spec.headingDeg }; continue; }
        if (spec.moveMs > 0 && !calm.matches && !document.hidden) {
          old.glide = { from: { lat: shown.lat, lng: shown.lng }, fromHeading: old.marker.getRotation(), started: performance.now() };
          if (!frame) frame = requestAnimationFrame(glide);
        } else {
          old.glide = null;
          old.marker.setLngLat(spec.at).setRotation(spec.headingDeg ?? 0);
        }
      }
      old.spec = spec;
    }
  }

  function glide(now: number): void {
    frame = 0;
    let busy = false;
    for (const p of placed.values()) {
      if (!p.glide) continue;
      const t = Math.min(1, (now - p.glide.started) / p.spec.moveMs);
      const turn = ((p.spec.headingDeg ?? 0) - p.glide.fromHeading + 540) % 360 - 180;
      p.marker.setLngLat(interpolate(p.glide.from, p.spec.at, t)).setRotation(p.glide.fromHeading + turn * Math.min(1, t * 1.6));
      if (t >= 1) p.glide = null; else busy = true;
    }
    if (scene.threeD) map.triggerRepaint();
    if (busy) frame = requestAnimationFrame(glide);
  }

  function createMarker(spec: MarkerSpec): Marker {
    const el = document.createElement(spec.click ? 'button' : 'div');
    el.className = 'marker';
    el.title = spec.label;
    el.setAttribute('aria-label', spec.label);
    if (!spec.click) el.setAttribute('role', 'img');
    el.style.zIndex = String(spec.z);
    // The map moves the outer element, so any effects go on the inner one.
    const body = document.createElement('div');
    body.className = 'marker-body';
    body.innerHTML = spec.html;
    el.append(body);
    const { click, drag, key } = spec;
    if (click) {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        pressed(click, events);
      });
    }
    const flat = spec.headingDeg !== null;
    const marker = new Marker({ element: el, anchor: spec.anchor, draggable: drag !== null, rotationAlignment: flat ? 'map' : 'viewport', pitchAlignment: flat ? 'map' : 'viewport', rotation: spec.headingDeg ?? 0 })
      .setLngLat(spec.at).addTo(map);
    if (drag) {
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLngLat();
        const p = placed.get(key);
        if (p) p.spec = { ...p.spec, at: { lat, lng } };
        events.onMarkerMoved(drag, { lat, lng });
      });
    }
    return marker;
  }

  place(markersFor(scene));

  // ---------------------------------------------------------------- Interface

  return {
    update(next) {
      const before = scene;
      scene = next;
      const restyle = next.dark !== before.dark || next.base !== before.base || next.threeD !== before.threeD || hasDecks(next) !== hasDecks(before)
        || (['transit', 'bicycle', 'places', 'speed_limits'] as const).some((id) => next.overlays[id] !== before.overlays[id]);
      if (restyle) map.setStyle(styleFor(next), { diff: true });
      else {
        // Sending lines to the map redraws it for a third of a second, so not for centimetres.
        const ring = (next.me !== null && !next.me.driving) || (before.me !== null && !before.me.driving);
        if (next.routes !== before.routes || Math.abs(next.passedM - drawnPassedM) > 0.5 || (ring && next.me !== before.me)) showData();
      }
      if (next.limits !== before.limits || next.vehicle !== before.vehicle || next.me?.driving !== before.me?.driving) showLimits();
      if (next.overlays.speed_limits !== before.overlays.speed_limits || next.base !== before.base) loadLimits();
      place(markersFor(next));
      if (next.threeD !== before.threeD) {
        keepModels();
        map.easeTo({ pitch: !next.threeD ? 0 : next.me?.driving ? LEAN_DRIVING : LEAN, duration: 900 });
      } else if (next.threeD) map.triggerRepaint();
      if (next.picking !== before.picking) map.getCanvas().style.cursor = next.picking ? 'crosshair' : '';
    },
    fit(points) {
      const b = boundsOf(points);
      if (b) map.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: viewPadding(), maxZoom: 15.5, pitch: scene.threeD ? LEAN : 0, bearing: 0, duration: 1200 });
    },
    focus(p, zoom) {
      const pad = viewPadding();
      map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(zoom, Math.min(map.getZoom(), 17)), offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], ...(scene.threeD && { pitch: Math.max(LEAN, map.getPitch()) }), duration: 1400 });
    },
    follow(p, headingDeg, stepMs) {
      const now = performance.now();
      // Let the move to the vehicle finish before following each update.
      if (now < settlesAt) return;
      const zoom = scene.threeD ? FOLLOW_ZOOM_3D : FOLLOW_ZOOM;
      const close = Math.abs(map.getZoom() - zoom) < 1.2;
      // The vehicle sits low on the screen, so more of the road ahead is visible.
      const down = vehicleOffset(map.getContainer().clientHeight);
      if (close && followed && followed.down === down && isSamePlace(followed.at, followed.headingDeg, p, headingDeg)) return;
      if (!close) settlesAt = now + 1100;
      following = true;
      map.easeTo({
        center: [p.lng, p.lat], bearing: headingDeg, pitch: scene.threeD ? LEAN_DRIVING : 0, ...(!close && { zoom }),
        offset: [0, down], duration: close ? stepMs : 1100, easing: (t) => t,
      });
      following = false;
      followed = { at: p, headingDeg, down };
    },
    zoom: (by) => { map.easeTo({ zoom: map.getZoom() + by, duration: 250 }); },
    northUp: () => { map.easeTo({ bearing: 0, duration: 500 }); },
    center: () => { const { lat, lng } = map.getCenter(); return { lat, lng }; },
    destroy() {
      cancelAnimationFrame(frame);
      map.remove();
    },
  };
}

/** Less than half a metre and one degree apart. */
const isSamePlace = (a: LatLng, aDeg: number, b: LatLng, bDeg: number) =>
  distanceM(a, b) < 0.5 && Math.abs(((aDeg - bDeg + 540) % 360) - 180) < 1;

// ---------------------------------------------------------------- Scene to map data

const line = (path: LatLng[], properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature =>
  ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: path.map((p) => [p.lng, p.lat]) } });

const NONE = collection([]);
let lines: { made: string; data: GeoJSON.FeatureCollection } | null = null;
/** The same object until more limits arrive, since there are thousands of lines. */
function limitsFor({ limits, vehicle, overlays, me }: Scene): GeoJSON.FeatureCollection {
  if (!overlays.speed_limits) return NONE;
  const driving = me?.driving ?? false;
  const made = `${limits} ${vehicle} ${driving}`;
  if (lines?.made !== made) lines = { made, data: limitLines(vehicle, driving) };
  return lines!.data;
}

function dataFor(scene: Scene): StyleInput['data'] {
  const limits = limitsFor(scene);
  const features: GeoJSON.Feature[] = [];
  for (const { route, selected, usable, raised } of scene.routes) {
    const total = cumulativeDistances(route.path);
    // Cut where the vehicle is, and where the route goes up and comes down.
    const cuts = [0, Infinity, ...(selected && scene.passedM > 0 ? [scene.passedM] : []), ...raised.flatMap((p) => [p.fromM, p.toM])].sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const [from, to] = [cuts[i - 1]!, cuts[i]!];
      const path = stretch(route.path, total, from, to);
      if (path.length < 2) continue;
      const middle = (from + Math.min(to, total.at(-1)!)) / 2;
      features.push(line(path, {
        id: route.id, usable, part: !selected ? 'other' : middle < scene.passedM ? 'passed' : 'main', raised: raised.some((p) => middle > p.fromM && middle < p.toM),
      }));
    }
  }
  const circle: GeoJSON.Feature[] = [];
  if (scene.me && !scene.me.driving && scene.me.accuracyM > 15) {
    const ring = Array.from({ length: 49 }, (_, i) => offsetPoint(scene.me!.location, (i * 360) / 48, scene.me!.accuracyM));
    circle.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring.map((q) => [q.lng, q.lat])] } });
  }
  return { routes: collection(features), accuracy: collection(circle), limits };
}
