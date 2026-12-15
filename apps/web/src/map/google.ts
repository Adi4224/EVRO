import { boundsOf, interpolate, offsetPoint, type LatLng } from '@evro/core';
import { get, notify } from '../state.ts';
import { vehicleOffset, viewPadding, type MapAdapter, type MapEvents, type Scene } from './control.ts';
import { FAR_ZOOM, markersFor, type MarkerSpec, pressed, splitPath } from './markers.ts';

/**
 * The Google version of the map. Checked against Google's documentation and
 * types, but it has not run yet, because that needs a key.
 */

const CALLBACK = 'evroGoogleReady';
let loading: Promise<void> | null = null;

function loadGoogle(key: string): Promise<void> {
  loading ??= new Promise((resolve, reject) => {
    const w = window as unknown as Record<string, () => void>;
    w[CALLBACK] = () => resolve();
    // Google calls this by name when the key is refused.
    w.gm_authFailure = () => {
      const message = 'Google refused the browser key. Check its allowed websites, that billing is on, and that the Maps JavaScript API is enabled.';
      reject(new Error(message));
      notify(message, 'problem');
    };
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key, v: 'quarterly', loading: 'async', callback: CALLBACK, libraries: 'marker', region: 'IN', language: 'en' })}`;
    script.onerror = () => { loading = null; reject(new Error('Google Maps could not be loaded. Check the internet connection.')); };
    document.head.append(script);
  });
  return loading;
}

interface Placed {
  marker: google.maps.marker.AdvancedMarkerElement;
  body: HTMLElement;
  spec: MarkerSpec;
  shown: { at: LatLng; heading: number };
  glide: { from: LatLng; fromHeading: number; started: number } | null;
}

const COLOR = {
  light: { route: '#007A55', edge: '#FFFFFF', other: '#6F848D', passed: '#94A4A8', blocked: '#C4161C', slow: '#E08A00', jam: '#C4161C' },
  dark: { route: '#3DD9A0', edge: '#0A3A2B', other: '#8CA3AD', passed: '#4D626B', blocked: '#FF6B66', slow: '#F2B84B', jam: '#FF6B66' },
};

export async function createGoogleMap(container: HTMLElement, first: Scene, events: MapEvents): Promise<MapAdapter> {
  const settings = get().config?.google;
  if (!settings) throw new Error('The Google browser key is missing on the server.');
  await loadGoogle(settings.browserKey);
  const { Map: GoogleMap, TrafficLayer, TransitLayer, BicyclingLayer, Polyline, Circle } = await google.maps.importLibrary('maps') as google.maps.MapsLibrary;
  const { AdvancedMarkerElement } = await google.maps.importLibrary('marker') as google.maps.MarkerLibrary;

  const layers = { traffic: new TrafficLayer(), transit: new TransitLayer(), bicycle: new BicyclingLayer() };
  const placed = new Map<string, Placed>();
  let lines: google.maps.Polyline[] = [];
  let accuracy: google.maps.Circle | null = null;
  let scene = first;
  let frame = 0;
  let camera: { from: google.maps.CameraOptions; to: google.maps.CameraOptions; started: number; ms: number } | null = null;
  let map = build();

  // Google fixes the colour scheme when a map is created, so a theme change builds it again.
  function build(): google.maps.Map {
    const m = new GoogleMap(container, {
      center: { lat: 21.5, lng: 80.5 }, zoom: 5, mapId: settings!.mapId, colorScheme: scene.dark ? 'DARK' : 'LIGHT', mapTypeId: scene.base,
      disableDefaultUI: true, scaleControl: true, gestureHandling: 'greedy', clickableIcons: false, tiltInteractionEnabled: true, headingInteractionEnabled: true,
    });
    m.addListener('click', (e: google.maps.MapMouseEvent) => {
      if (!e.latLng) return;
      const box = container.getBoundingClientRect();
      const d = e.domEvent as MouseEvent;
      events.onClick(e.latLng.toJSON(), { x: d.clientX - box.left, y: d.clientY - box.top });
    });
    m.addListener('dragstart', () => { camera = null; events.onUserMove(); });
    m.addListener('heading_changed', () => placed.forEach(turn));
    m.addListener('zoom_changed', () => container.classList.toggle('is-far', (m.getZoom() ?? 5) < FAR_ZOOM));
    return m;
  }

  function draw(): void {
    const c = COLOR[scene.dark ? 'dark' : 'light'];
    lines.forEach((l) => l.setMap(null));
    lines = [];
    const add = (path: LatLng[], strokeColor: string, strokeWeight: number, zIndex: number, id?: string) => {
      const l = new Polyline({ map, path, strokeColor, strokeWeight, zIndex, clickable: id !== undefined });
      if (id) l.addListener('click', () => events.onRouteClick(id));
      lines.push(l);
    };
    for (const { route, selected, usable } of scene.routes) {
      if (!selected) {
        add(route.path, scene.dark ? '#111C22' : '#FFFFFF', 9, 1, route.id);
        add(route.path, usable ? c.other : c.blocked, 5.5, 2, route.id);
        continue;
      }
      const { passed, ahead } = splitPath(route, scene.passedM);
      if (passed.length > 1) add(passed, c.passed, 6, 3);
      add(ahead, c.edge, 12, 4);
      add(ahead, usable ? c.route : c.blocked, 8, 5);
      const cut = route.path.length - ahead.length;
      for (const span of scene.overlays.traffic ? route.congestion : []) {
        if (span.level !== 'normal' && span.toIndex > cut) add(route.path.slice(Math.max(span.fromIndex, cut), span.toIndex + 1), span.level === 'jam' ? c.jam : c.slow, 8, 6);
      }
    }
  }

  function drawAccuracy(): void {
    accuracy?.setMap(null);
    accuracy = null;
    if (scene.me && !scene.me.driving && scene.me.accuracyM > 15) {
      accuracy = new Circle({ map, center: scene.me.location, radius: scene.me.accuracyM, fillColor: '#1B5FAA', fillOpacity: 0.13, strokeColor: '#1B5FAA', strokeWeight: 1, clickable: false });
    }
  }

  // ---------------------------------------------------------------- Markers

  function turn(p: Placed): void {
    if (p.spec.headingDeg !== null) p.body.style.transform = `rotate(${p.shown.heading - (map.getHeading() ?? 0)}deg)`;
  }

  function show(p: Placed, at: LatLng, heading: number): void {
    p.shown = { at, heading };
    p.marker.position = at;
    turn(p);
  }

  function place(specs: MarkerSpec[]): void {
    const keep = new Set(specs.map((s) => s.key));
    for (const [key, p] of placed) if (!keep.has(key)) { p.marker.map = null; placed.delete(key); }
    for (const spec of specs) {
      const old = placed.get(spec.key);
      if (!old) { placed.set(spec.key, createMarker(spec)); continue; }
      if (old.spec.html !== spec.html) old.body.innerHTML = spec.html;
      old.marker.title = spec.label;
      old.marker.zIndex = spec.z;
      const moved = old.spec.at.lat !== spec.at.lat || old.spec.at.lng !== spec.at.lng || old.spec.headingDeg !== spec.headingDeg;
      old.spec = spec;
      if (!moved) continue;
      if (spec.moveMs > 0 && !document.hidden) {
        old.glide = { from: old.shown.at, fromHeading: old.shown.heading, started: performance.now() };
        wake();
      } else { old.glide = null; show(old, spec.at, spec.headingDeg ?? 0); }
    }
  }

  function createMarker(spec: MarkerSpec): Placed {
    const body = document.createElement('div');
    body.className = `marker-body${spec.anchor === 'center' ? ' is-centred' : ''}`;
    body.innerHTML = spec.html;
    const { click, drag } = spec;
    const marker = new AdvancedMarkerElement({ map, position: spec.at, content: body, title: spec.label, zIndex: spec.z, gmpDraggable: drag !== null, gmpClickable: click !== null });
    if (click) marker.addEventListener('gmp-click', () => pressed(click, events));
    if (drag) {
      marker.addListener('dragend', () => {
        const p = marker.position;
        if (!p) return;
        events.onMarkerMoved(drag, new google.maps.LatLng(p as google.maps.LatLngLiteral).toJSON());
      });
    }
    const result: Placed = { marker, body, spec, shown: { at: spec.at, heading: spec.headingDeg ?? 0 }, glide: null };
    turn(result);
    return result;
  }

  // ---------------------------------------------------------------- Movement

  const wake = () => { if (!frame) frame = requestAnimationFrame(step); };
  const between = (a: number, b: number, t: number) => a + ((b - a + 540) % 360 - 180) * t;

  function step(now: number): void {
    frame = 0;
    let busy = false;
    for (const p of placed.values()) {
      if (!p.glide) continue;
      const t = Math.min(1, (now - p.glide.started) / p.spec.moveMs);
      show(p, interpolate(p.glide.from, p.spec.at, t), between(p.glide.fromHeading, p.spec.headingDeg ?? 0, t));
      if (t >= 1) p.glide = null; else busy = true;
    }
    if (camera) {
      const { from, to, started, ms } = camera;
      const t = Math.min(1, (now - started) / ms);
      map.moveCamera({
        center: interpolate(from.center as LatLng, to.center as LatLng, t), zoom: from.zoom! + (to.zoom! - from.zoom!) * t,
        heading: between(from.heading!, to.heading!, t), tilt: from.tilt! + (to.tilt! - from.tilt!) * t,
      });
      if (t >= 1) camera = null; else busy = true;
    }
    if (busy) wake();
  }

  function moveTo(to: Partial<{ center: LatLng; zoom: number; heading: number; tilt: number }>, ms: number): void {
    const from = { center: map.getCenter()!.toJSON(), zoom: map.getZoom() ?? 5, heading: map.getHeading() ?? 0, tilt: map.getTilt() ?? 0 };
    camera = { from, to: { ...from, ...to }, started: performance.now(), ms: Math.max(1, ms) };
    wake();
  }

  function refresh(all: boolean, before: Scene): void {
    if (all || scene.base !== before.base) map.setMapTypeId(scene.base);
    for (const id of ['traffic', 'transit', 'bicycle'] as const) layers[id].setMap(scene.overlays[id] ? map : null);
    if (all || scene.routes !== before.routes || scene.passedM !== before.passedM || scene.overlays.traffic !== before.overlays.traffic) draw();
    if (all || scene.me !== before.me) drawAccuracy();
    place(markersFor(scene));
    map.setOptions({ draggableCursor: scene.picking ? 'crosshair' : undefined });
    if (!all && scene.threeD !== before.threeD) moveTo({ tilt: scene.threeD ? 50 : 0 }, 600);
  }
  refresh(true, scene);

  return {
    update(next) {
      const before = scene;
      scene = next;
      if (next.dark === before.dark) return refresh(false, before);
      const view = { center: map.getCenter()!, zoom: map.getZoom()!, heading: map.getHeading() ?? 0, tilt: map.getTilt() ?? 0 };
      google.maps.event.clearInstanceListeners(map);
      placed.forEach((p) => { p.marker.map = null; });
      placed.clear();
      container.replaceChildren();
      map = build();
      map.moveCamera(view);
      refresh(true, before);
    },
    fit(points) {
      const b = boundsOf(points);
      camera = null;
      if (!b) return;
      map.moveCamera({ heading: 0, tilt: 0 });
      map.fitBounds(b, viewPadding());
    },
    focus: (center, zoom) => moveTo({ center, zoom: Math.max(zoom, Math.min(map.getZoom() ?? zoom, 17)) }, 700),
    follow(p, heading, ms) {
      // Google has no pixel offset here, so aim at a point further along the road.
      const metersPerPixel = (156_543 * Math.cos((p.lat * Math.PI) / 180)) / 2 ** 17;
      const center = offsetPoint(p, heading, vehicleOffset(container.clientHeight) * metersPerPixel);
      moveTo({ center, heading, tilt: scene.threeD ? 58 : 0, zoom: 17 }, ms);
    },
    zoom: (by) => map.setZoom((map.getZoom() ?? 5) + by),
    northUp: () => moveTo({ heading: 0 }, 400),
    center: () => map.getCenter()!.toJSON(),
    destroy() {
      cancelAnimationFrame(frame);
      google.maps.event.clearInstanceListeners(map);
      container.replaceChildren();
    },
  };
}
