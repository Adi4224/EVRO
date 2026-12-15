import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification, RasterDEMSourceSpecification, StyleSpecification } from 'maplibre-gl';
import type { BaseStyle, Overlay, RoadKind } from '@evro/core';
import { PLACE } from './places.ts';
import { DECK_ZOOM } from './tiles.ts';

/**
 * The whole look of the map as one function of theme, base and layers. Routes
 * are part of it, so changing any of these can never drop them.
 */

const DAY = {
  land: '#EDF1F0', built: '#E4E9E9', green: '#D2E4D3', wood: '#C3DBC6', sand: '#EFE9D6', water: '#A6CBDB', waterText: '#33687F',
  building: '#D6DDDE', buildingTop: '#E1E7E7', boundary: '#8E9DA3', rail: '#A5B1B5',
  road: '#FFFFFF', roadEdge: '#C9D2D4', main: '#FFFFFF', mainEdge: '#B4C0C3', highway: '#F9D978', highwayEdge: '#CFA43A', path: '#B9C4C6',
  text: '#23282B', quiet: '#566770', halo: '#F7FAF9',
  route: '#007A55', routeEdge: '#FFFFFF', routeGlow: '#007A55', passed: '#94A4A8', other: '#6F848D', otherEdge: '#FFFFFF', blocked: '#C4161C',
  transit: '#1B5FAA', bicycle: '#7A3E9D', shade: '#4C6068', light: '#FFFFFF',
  wall: '#84949B', railing: '#93A3A9', over: '#5E6E75', routeArrow: '#FFFFFF',
};

const NIGHT: typeof DAY = {
  land: '#16232A', built: '#1A2931', green: '#18302D', wood: '#173430', sand: '#26302F', water: '#0D1821', waterText: '#6FA3BB',
  building: '#22343D', buildingTop: '#2A3F49', boundary: '#5C737D', rail: '#48606A',
  road: '#30444D', roadEdge: '#111C22', main: '#3D545E', mainEdge: '#111C22', highway: '#7A6833', highwayEdge: '#111C22', path: '#3A505A',
  text: '#DCE8E8', quiet: '#93A9B2', halo: '#111C22',
  route: '#3DD9A0', routeEdge: '#0A3A2B', routeGlow: '#3DD9A0', passed: '#4D626B', other: '#8CA3AD', otherEdge: '#111C22', blocked: '#FF6B66',
  transit: '#6FB1F2', bicycle: '#C792E8', shade: '#060D11', light: '#4A626D',
  wall: '#243740', railing: '#7F98A3', over: '#8CA3AD', routeArrow: '#0A3A2B',
};

const REGULAR = ['Noto Sans Regular'];
const BOLD = ['Noto Sans Bold'];
const ITALIC = ['Noto Sans Italic'];
const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];

const is = (...classes: string[]): ExpressionSpecification => ['match', ['get', 'class'], classes, true, false];
const width = (...stops: [zoom: number, px: number][]) =>
  ['interpolate', ['exponential', 1.5], ['zoom'], ...stops.flat()] as unknown as ExpressionSpecification;

type Stops = [zoom: number, px: number][];
/** Widths on screen. The raised roads of the 3D map use the same ones. */
const ROAD: Record<RoadKind, Stops> = {
  lane: [[14, 0.5], [18, 7]], street: [[11, 0.4], [14, 3], [18, 16]], main: [[8, 0.5], [12, 2.2], [14, 5], [18, 22]], highway: [[5, 0.7], [10, 2.4], [14, 6.5], [18, 26]], rail: [[9, 0.6], [16, 2.4]],
};
const ROUTE: Record<'main' | 'mainEdge' | 'other' | 'otherEdge', Stops> = {
  main: [[6, 4.5], [12, 6.5], [16, 11], [19, 20]], mainEdge: [[6, 8], [12, 10.5], [16, 16], [19, 27]],
  other: [[6, 3.2], [12, 5], [16, 8], [19, 15]], otherEdge: [[6, 5.8], [12, 8], [16, 12], [19, 21]],
};
const CLASSES: Record<Exclude<RoadKind, 'rail'>, string[]> = { lane: ['service', 'track'], street: ['minor', 'tertiary'], main: ['secondary', 'primary'], highway: ['trunk', 'motorway'] };
const DRIVEN = Object.keys(CLASSES) as (keyof typeof CLASSES)[];

/** The same curve as `width`, for code outside the style. */
function widthAt(stops: Stops, zoom: number): number {
  const i = stops.findIndex(([z]) => z >= zoom);
  if (i === 0) return stops[0]![1];
  if (i < 0) return stops.at(-1)![1];
  const [[z0, a], [z1, b]] = [stops[i - 1]!, stops[i]!];
  return a + (b - a) * ((1.5 ** (zoom - z0) - 1) / (1.5 ** (z1 - z0) - 1));
}
export const roadWidth = (kind: RoadKind, zoom: number) => widthAt(ROAD[kind], zoom);
/** The line and the line with its edge. */
export const routeWidth = (selected: boolean, zoom: number): [number, number] => [widthAt(ROUTE[selected ? 'main' : 'other'], zoom), widthAt(ROUTE[selected ? 'mainEdge' : 'otherEdge'], zoom)];

/** One layer for roads of every class. */
const everyRoad = (extra: number): ExpressionSpecification => width(...[5, 8, 10, 11, 12, 14, 16, 18].map((z) => [z, ['match', ['get', 'class'],
  ...DRIVEN.flatMap((k) => [CLASSES[k], z < ROAD[k][0]![0] ? 0 : roadWidth(k, z) + extra]), 0] as unknown as number] as [number, number]));

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
export interface DeckLook {
  night: boolean; tops: Record<RoadKind, Rgb>; wall: Rgb; rail: Rgb;
  route: Rgb; routeEdge: Rgb; other: Rgb; otherEdge: Rgb; passed: Rgb; blocked: Rgb; arrow: Rgb;
}
/** Colours for the raised roads and the routes on them, the same as on the ground. */
export function deckLook(dark: boolean, photo: boolean): DeckLook {
  const c = dark ? NIGHT : DAY;
  return {
    night: dark, tops: { highway: rgb(c.highway), main: rgb(c.main), street: rgb(c.road), lane: rgb(c.road), rail: rgb(c.rail) }, wall: rgb(c.wall), rail: rgb(c.railing),
    route: rgb(c.route), routeEdge: rgb(c.routeEdge), other: rgb(photo ? '#C9D6DA' : c.other), otherEdge: rgb(photo ? '#0D1821' : c.otherEdge), passed: rgb(c.passed), blocked: rgb(c.blocked), arrow: rgb(c.routeArrow),
  };
}

/** The glow around the Earth, gone before roads appear. */
const FAR_SKY: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.8, 8, 0];

export interface StyleInput {
  dark: boolean;
  base: BaseStyle;
  threeD: boolean;
  /** Flyovers and bridges are drawn at their height by another layer, from DECK_ZOOM on. */
  decks: boolean;
  overlays: Record<Overlay, boolean>;
  data: Record<'routes' | 'accuracy' | 'limits', GeoJSON.FeatureCollection>;
}

export function buildStyle({ dark, base, threeD, decks, overlays, data }: StyleInput): StyleSpecification {
  const photo = base === 'satellite' || base === 'hybrid';
  const c = dark ? NIGHT : DAY;
  // Over photographs, labels are light on dark whatever the theme.
  const label = photo ? { text: '#FFFFFF', quiet: '#E3ECEC', halo: 'rgba(12,20,24,.85)', water: '#CDE7F3', service: '#FFFFFF', sight: '#FFFFFF' }
    : { text: c.text, quiet: c.quiet, halo: c.halo, water: c.waterText, service: dark ? '#8DC1F5' : '#1B5FAA', sight: dark ? '#E0B48F' : '#80461B' };
  const layers: LayerSpecification[] = [{ id: 'land', type: 'background', paint: { 'background-color': photo ? '#0D1821' : dark ? ['interpolate', ['linear'], ['zoom'], 2.5, '#2C4C55', 6, c.land] : c.land } }];
  const add = (...l: LayerSpecification[]) => layers.push(...l);
  const tiles = (layer: string) => ({ source: 'osm', 'source-layer': layer }) as const;

  if (photo) {
    add({ id: 'photo', type: 'raster', source: 'photo', paint: { 'raster-brightness-max': dark ? 0.72 : 1, 'raster-saturation': dark ? -0.2 : 0, 'raster-contrast': 0.08 } });
  } else {
    add(
      { id: 'built', type: 'fill', ...tiles('landuse'), filter: is('residential', 'commercial', 'retail', 'industrial', 'school', 'university', 'hospital'), paint: { 'fill-color': c.built } },
      { id: 'cover', type: 'fill', ...tiles('landcover'), filter: is('grass', 'wood', 'wetland', 'sand', 'farmland'), paint: { 'fill-color': ['match', ['get', 'class'], 'wood', c.wood, 'sand', c.sand, c.green], 'fill-opacity': ['match', ['get', 'class'], 'farmland', 0.35, 0.8] } },
      { id: 'park', type: 'fill', ...tiles('park'), paint: { 'fill-color': c.green, 'fill-opacity': 0.75 } },
    );
    if (base === 'terrain' || threeD) {
      const depth = (base === 'terrain' ? 0.5 : 0.28) + (dark ? 0.2 : 0);
      add({ id: 'relief', type: 'hillshade', source: 'height', paint: { 'hillshade-exaggeration': depth, 'hillshade-shadow-color': c.shade, 'hillshade-highlight-color': c.light, 'hillshade-accent-color': c.shade } });
    }
    add(
      { id: 'water', type: 'fill', ...tiles('water'), paint: { 'fill-color': c.water } },
      { id: 'river', type: 'line', ...tiles('waterway'), paint: { 'line-color': c.water, 'line-width': width([8, 0.6], [14, 2.5], [18, 10]) } },
    );
  }
  add({ id: 'border', type: 'line', ...tiles('boundary'), filter: ['all', ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': photo ? '#FFFFFF' : c.boundary, 'line-opacity': photo ? 0.55 : 0.8, 'line-width': ['match', ['get', 'admin_level'], 2, 1.6, 0.9], 'line-dasharray': [4, 2] } });

  // Roads: satellite alone shows none.
  if (base !== 'satellite') {
    const solid = photo ? 0.55 : 1;
    const on = (...where: string[]): ExpressionSpecification => ['match', ['get', 'brunnel'], where, true, false];
    const ground: ExpressionSpecification = ['!', on('bridge', 'tunnel')];
    const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
    const butt = { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': ['coalesce', ['get', 'layer'], 0] as ExpressionSpecification } as const;
    const road = (id: keyof typeof CLASSES, fill: string, edge: string, minzoom: number) => {
      const filter: ExpressionSpecification = ['all', ground, is(...CLASSES[id])];
      const px = ROAD[id];
      add({ id: `${id}-edge`, type: 'line', ...tiles('transportation'), minzoom, filter, layout: round, paint: { 'line-color': edge, 'line-opacity': solid, 'line-width': width(...px.map(([z, w]) => [z, w + (z < 11 ? 0.8 : 1.8)] as [number, number])) } });
      return { id, type: 'line', ...tiles('transportation'), minzoom, filter, layout: round, paint: { 'line-color': fill, 'line-opacity': solid, 'line-width': width(...px) } } as LayerSpecification;
    };
    const colour: ExpressionSpecification = ['match', ['get', 'class'], CLASSES.highway, c.highway, CLASSES.main, c.main, c.road];
    const driven = is(...DRIVEN.flatMap((k) => CLASSES[k]));
    // Below the ground: dashed edges and a faint surface.
    add(
      { id: 'tunnel-edge', type: 'line', ...tiles('transportation'), minzoom: 11, filter: ['all', on('tunnel'), driven], layout: butt, paint: { 'line-color': c.over, 'line-opacity': 0.7, 'line-width': everyRoad(2), 'line-dasharray': [0.5, 0.35] } },
      { id: 'tunnel', type: 'line', ...tiles('transportation'), minzoom: 5, filter: ['all', on('tunnel'), driven], layout: butt, paint: { 'line-color': c.roadEdge, 'line-opacity': 0.85 * solid, 'line-width': everyRoad(-0.4) } },
    );
    const tops = [road('lane', c.road, c.roadEdge, 14), road('street', c.road, c.roadEdge, 11), road('main', c.main, c.mainEdge, 8), road('highway', c.highway, c.highwayEdge, 5)];
    const rail = (id: string, filter: ExpressionSpecification, maxzoom = 24): LayerSpecification =>
      ({ id, type: 'line', ...tiles('transportation'), minzoom: 9, maxzoom, filter: ['all', filter, is('rail')], paint: { 'line-color': c.rail, 'line-opacity': solid, 'line-width': width(...ROAD.rail) } });
    // Where the 3D layer takes over, only the shadow of a raised road is left on the ground.
    const maxzoom = decks ? DECK_ZOOM : 24;
    add(
      { id: 'path', type: 'line', ...tiles('transportation'), minzoom: 15, filter: is('path', 'pedestrian'), paint: { 'line-color': c.path, 'line-width': 1.2, 'line-dasharray': [2, 1.5] } },
      rail('rail', ['!', on('bridge')]),
      ...tops,
      ...(decks ? [{ id: 'bridge-shadow', type: 'line', ...tiles('transportation'), minzoom: DECK_ZOOM, filter: ['all', on('bridge'), driven], layout: butt, paint: { 'line-color': dark ? '#000000' : c.shade, 'line-opacity': 0.34, 'line-width': everyRoad(3), 'line-blur': 4 } } as LayerSpecification] : []),
      rail('rail-over', on('bridge'), maxzoom),
      // Dark edges show which road passes over the other, also without 3D.
      { id: 'bridge-edge', type: 'line', ...tiles('transportation'), minzoom: 5, maxzoom, filter: ['all', on('bridge'), driven], layout: butt, paint: { 'line-color': c.over, 'line-opacity': solid, 'line-width': everyRoad(3.4) } },
      { id: 'bridge', type: 'line', ...tiles('transportation'), minzoom: 5, maxzoom, filter: ['all', on('bridge'), driven], layout: { ...butt, 'line-cap': 'round' }, paint: { 'line-color': colour, 'line-opacity': solid, 'line-width': everyRoad(0) } },
    );
  }
  if (!threeD && !photo) {
    add({ id: 'buildings-flat', type: 'fill', ...tiles('building'), minzoom: 14.5, paint: { 'fill-color': c.building, 'fill-outline-color': dark ? c.buildingTop : c.boundary, 'fill-opacity': 0.8 } });
  }

  if (overlays.bicycle) {
    add({
      id: 'bicycle', type: 'line', ...tiles('transportation'), minzoom: 9,
      filter: ['any', ['==', ['get', 'subclass'], 'cycleway'], ['==', ['get', 'bicycle'], 'designated']],
      paint: { 'line-color': c.bicycle, 'line-width': width([9, 1], [14, 2.4], [18, 5]) },
    });
  }
  if (overlays.transit) {
    add(
      { id: 'transit-rail', type: 'line', ...tiles('transportation'), filter: is('rail', 'transit'), paint: { 'line-color': c.transit, 'line-width': width([6, 0.8], [12, 2], [18, 5]) } },
      {
        id: 'transit-stop', type: 'circle', ...tiles('poi'), minzoom: 11,
        filter: ['any', is('railway'), ['all', is('bus'), ['>=', ['zoom'], 15]]],
        paint: { 'circle-color': photo || !dark ? '#FFFFFF' : c.land, 'circle-stroke-color': c.transit, 'circle-stroke-width': 2, 'circle-radius': ['match', ['get', 'class'], 'railway', 4.5, 3] },
      },
    );
  }

  // Routes sit above the roads and below the names.
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
  const part = (kind: string): ExpressionSpecification => ['==', ['get', 'part'], kind];
  const [thick, edge, thin, thinEdge] = [width(...ROUTE.main), width(...ROUTE.mainEdge), width(...ROUTE.other), width(...ROUTE.otherEdge)];
  const otherColor: ExpressionSpecification = ['case', ['get', 'usable'], c.other, c.blocked];
  const mainColor: ExpressionSpecification = ['case', ['get', 'usable'], c.route, c.blocked];
  add({ id: 'accuracy', type: 'fill', source: 'accuracy', paint: { 'fill-color': '#1B5FAA', 'fill-opacity': 0.13, 'fill-outline-color': '#1B5FAA' } });
  const routeLine = (id: string, kind: string, paint: Extract<LayerSpecification, { type: 'line' }>['paint']) => {
    const base = { type: 'line', source: 'routes', layout: round, paint } as const;
    if (!decks) return add({ ...base, id, filter: part(kind) });
    // On a flyover, the 3D layer draws the line at the height of the road.
    add({ ...base, id, filter: ['all', part(kind), ['!', ['get', 'raised']]] }, { ...base, id: `${id}-raised`, filter: ['all', part(kind), ['get', 'raised']], maxzoom: DECK_ZOOM });
  };
  routeLine('other-edge', 'other', { 'line-color': photo ? '#0D1821' : c.otherEdge, 'line-width': thinEdge });
  routeLine('other', 'other', { 'line-color': photo ? '#C9D6DA' : otherColor, 'line-width': thin });
  routeLine('passed', 'passed', { 'line-color': c.passed, 'line-width': thin });
  routeLine('route-glow', 'main', { 'line-color': c.routeGlow, 'line-width': width([6, 16], [12, 24], [16, 38], [19, 56]), 'line-blur': width([6, 10], [12, 16], [19, 34]), 'line-opacity': dark || photo ? 0.42 : 0.2 });
  routeLine('route-edge', 'main', { 'line-color': c.routeEdge, 'line-width': edge });
  routeLine('route', 'main', { 'line-color': mainColor, 'line-width': thick });
  add(
    { id: 'route-arrow', type: 'symbol', source: 'routes', minzoom: 12, filter: decks ? ['all', part('main'), ['!', ['get', 'raised']]] : part('main'), layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': dark ? 'arrow|dark' : 'arrow|light', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 17, 1] } },
    // Invisible and wide, so thin lines are easy to tap.
    { id: 'route-hit', type: 'line', source: 'routes', filter: part('other'), paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 24 } },
  );

  // After the routes, so that a building in front of a road also stands in front of its line.
  if (threeD) {
    const tall: ExpressionSpecification = ['coalesce', ['get', 'render_height'], 5];
    add({
      id: 'buildings', type: 'fill-extrusion', ...tiles('building'), minzoom: 14, filter: ['!=', ['get', 'hide_3d'], true],
      paint: {
        'fill-extrusion-color': photo ? '#E8E4DA' : ['interpolate', ['linear'], tall, 3, c.building, 30, c.buildingTop],
        // They rise out of the ground while zooming in.
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, ['*', 1.25, tall]],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': photo ? 0.72 : 0.9,
      },
    });
  }

  if (base !== 'satellite') {
    const halo = (w = 1.4) => ({ 'text-halo-color': label.halo, 'text-halo-width': w, 'text-halo-blur': 0.3 });
    const under = { 'text-font': REGULAR, 'text-anchor': 'top', 'text-offset': [0, 1.05] as [number, number], 'text-max-width': 8, 'text-optional': true } as const;
    add(
      { id: 'water-name', type: 'symbol', ...tiles('water_name'), layout: { 'text-field': NAME, 'text-font': ITALIC, 'text-size': 12, 'text-max-width': 7 }, paint: { 'text-color': label.water, ...halo() } },
      { id: 'street-name', type: 'symbol', ...tiles('transportation_name'), minzoom: 12.5, layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': REGULAR, 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10.5, 18, 14], 'text-max-angle': 30, 'symbol-spacing': 320 }, paint: { 'text-color': label.quiet, ...halo(1.6) } },
      { id: 'road-number', type: 'symbol', ...tiles('transportation_name'), minzoom: 6.5, filter: ['all', ['has', 'ref'], ['step', ['zoom'], is('motorway', 'trunk'), 10, is('motorway', 'trunk', 'primary', 'secondary')]], layout: { 'symbol-placement': ['step', ['zoom'], 'point', 10, 'line'], 'symbol-spacing': 380, 'icon-image': ['concat', 'road|', ['get', 'ref']], 'icon-rotation-alignment': 'viewport', 'icon-padding': 12 } },
      ...(overlays.speed_limits ? [{
        id: 'limit', type: 'symbol', source: 'limits', minzoom: 14, filter: ['<=', ['get', 'size'], ['step', ['zoom'], 0, 15, 1, 17, 2]],
        layout: {
          'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 14, 260, 18, 420], 'icon-image': ['get', 'sign'], 'icon-rotation-alignment': 'viewport', 'icon-pitch-alignment': 'viewport',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.8, 17, 1.1], 'icon-padding': ['get', 'room'], 'symbol-sort-key': ['get', 'size'],
        },
      }] as LayerSpecification[] : []),
      ...(overlays.places ? [{
        id: 'place', type: 'symbol', ...tiles('poi'), minzoom: 14, filter: PLACE.filter,
        layout: { ...under, 'icon-image': PLACE.sign, 'icon-size': ['interpolate', ['linear'], ['zoom'], 14, 0.78, 17, 1], 'icon-padding': 3, 'text-field': NAME, 'text-size': 11, 'symbol-sort-key': PLACE.order },
        paint: { 'text-color': ['case', PLACE.isBrown, label.sight, label.service], ...halo(1.6) },
      }, {
        id: 'airport', type: 'symbol', ...tiles('aerodrome_label'), minzoom: 9, filter: ['has', 'iata'],
        layout: { ...under, 'text-font': BOLD, 'icon-image': 'sign|airport', 'text-field': NAME, 'text-size': 11.5 }, paint: { 'text-color': label.service, ...halo(1.6) },
      }] as LayerSpecification[] : []),
      {
        id: 'hospital', type: 'symbol', ...tiles('poi'), minzoom: 13, filter: ['all', is('hospital'), ['==', ['get', 'subclass'], 'hospital']],
        layout: { ...under, 'icon-image': 'sign|hospital', 'text-field': NAME, 'text-font': BOLD, 'text-size': 11.5, 'text-max-width': 9 },
        paint: { 'text-color': label.service, ...halo(1.6) },
      },
      { id: 'locality', type: 'symbol', ...tiles('place'), minzoom: 11, filter: is('suburb', 'quarter', 'neighbourhood', 'village', 'hamlet'), layout: { 'text-field': NAME, 'text-font': REGULAR, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 16, 14.5], 'text-max-width': 8, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, paint: { 'text-color': label.quiet, ...halo() } },
      { id: 'town', type: 'symbol', ...tiles('place'), minzoom: 7, maxzoom: 15, filter: is('town'), layout: { 'text-field': NAME, 'text-font': REGULAR, 'text-size': ['interpolate', ['linear'], ['zoom'], 7, 11, 14, 17], 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, paint: { 'text-color': label.text, ...halo(1.6) } },
      { id: 'state', type: 'symbol', ...tiles('place'), minzoom: 4, maxzoom: 8, filter: is('state'), layout: { 'text-field': NAME, 'text-font': REGULAR, 'text-size': 13, 'text-max-width': 8 }, paint: { 'text-color': label.quiet, ...halo() } },
      { id: 'city', type: 'symbol', ...tiles('place'), minzoom: 4, maxzoom: 14, filter: is('city'), layout: { 'text-field': NAME, 'text-font': BOLD, 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11.5, 12, 21], 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, paint: { 'text-color': label.text, ...halo(1.8) } },
      { id: 'country', type: 'symbol', ...tiles('place'), maxzoom: 5.5, filter: is('country'), layout: { 'text-field': NAME, 'text-font': BOLD, 'text-size': 15, 'text-max-width': 7 }, paint: { 'text-color': label.quiet, ...halo(1.8) } },
    );
  }

  const geo = (d: GeoJSON.FeatureCollection): GeoJSONSourceSpecification => ({ type: 'geojson', data: d });
  const height: RasterDEMSourceSpecification = { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 13, attribution: 'Elevation: Mapzen, AWS Terrain Tiles' };
  // A street's name would show through the route line, so names lie beneath it.
  const names = layers.findIndex((l) => l.id === 'street-name');
  if (names > 0) layers.splice(layers.findIndex((l) => l.id === 'accuracy'), 0, ...layers.splice(names, 1));

  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      ...(photo && { photo: { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14, attribution: '<a href="https://s2maps.eu" target="_blank" rel="noreferrer">Sentinel-2 cloudless</a> by EOX (contains modified Copernicus Sentinel data 2020)' } }),
      ...((threeD || base === 'terrain') && { height }),
      ...(threeD && { ground: { ...height } }),
      routes: geo(data.routes),
      accuracy: geo(data.accuracy),
      limits: geo(data.limits),
    },
    ...(threeD && { terrain: { source: 'ground', exaggeration: 1.35 } }),
    // Seen from far away in 3D, the map is the round Earth.
    projection: { type: threeD ? 'globe' : 'mercator' },
    light: dark ? { anchor: 'map', color: '#BFE3F2', intensity: 0.28, position: [1.3, 310, 42] } : { anchor: 'map', color: '#FFFAF0', intensity: 0.36, position: [1.3, 310, 38] },
    sky: dark
      ? { 'sky-color': '#0B151B', 'horizon-color': '#24404A', 'fog-color': '#16232A', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.7, 'atmosphere-blend': FAR_SKY }
      : { 'sky-color': '#8FC1DC', 'horizon-color': '#E6F0F2', 'fog-color': '#EDF1F0', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.7, 'atmosphere-blend': FAR_SKY },
    layers,
  };
}

// ---------------------------------------------------------------- Pictures drawn on request

/** Splits "NH16;NH65" or "NH 16" into a class and a number. */
export function roadNumber(ref: string): { kind: 'NH' | 'SH' | 'other'; prefix: string; number: string } {
  const first = ref.split(/[;,]/)[0]!.trim();
  const m = first.match(/^(NH|NE|SH|MDR|ODR|AH)\s?-?\s?(\w+)$/i);
  if (!m) return { kind: 'other', prefix: '', number: first };
  const prefix = m[1]!.toUpperCase();
  return { kind: prefix === 'NH' || prefix === 'NE' ? 'NH' : prefix === 'SH' ? 'SH' : 'other', prefix, number: m[2]!.toUpperCase() };
}

const SCALE = 2;

/** Draws the icons the style asks for, except the signs of places: road milestones, speed limits and arrows. */
export function drawIcon(id: string): ImageData | null {
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d')!;
  const begin = (w: number, h: number) => { canvas.width = w * SCALE; canvas.height = h * SCALE; g.scale(SCALE, SCALE); };
  const end = () => g.getImageData(0, 0, canvas.width, canvas.height);
  const [kind, rest = ''] = id.split(/\|(.*)/s);

  if (kind === 'arrow') {
    begin(16, 16);
    g.strokeStyle = rest === 'dark' ? '#0A3A2B' : '#FFFFFF';
    g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(6, 4); g.lineTo(10.5, 8); g.lineTo(6, 12); g.stroke();
    return end();
  }
  if (kind === 'limit') {
    const [number = '', how] = rest.split('|');
    begin(24, 24);
    const circle = (r: number, colour: string) => { g.fillStyle = colour; g.beginPath(); g.arc(12, 12, r, 0, 7); g.fill(); };
    circle(12, '#FFFFFF');
    circle(11.2, how === 'legal' ? '#7B8B92' : '#C4161C');
    circle(8.4, '#FFFFFF');
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillStyle = how === 'legal' ? '#55666E' : '#23282B';
    g.font = `800 ${number.length > 2 ? 8.6 : 11.5}px "Overpass Variable", "Noto Sans", sans-serif`;
    g.fillText(number, 12, number.length > 2 ? 15.2 : 16.2);
    return end();
  }
  if (kind === 'road') {
    const { kind: road, prefix, number } = roadNumber(rest);
    const font = '800 11px "Overpass Variable", "Noto Sans", sans-serif';
    g.font = font;
    const w = Math.max(prefix ? 24 : 20, Math.ceil(g.measureText(number).width) + 10);
    const h = prefix ? 27 : 19;
    begin(w, h);
    // An Indian milestone: rounded head in the colour of the road class.
    g.beginPath(); g.roundRect(0.75, 0.75, w - 1.5, h - 1.5, prefix ? [8, 8, 2, 2] : 4);
    g.fillStyle = '#FFFFFF'; g.fill(); g.save(); g.clip();
    if (prefix) { g.fillStyle = road === 'NH' ? '#F2B705' : road === 'SH' ? '#0B7A4B' : '#23282B'; g.fillRect(0, 0, w, 12); }
    g.restore();
    g.lineWidth = 1.5; g.strokeStyle = '#23282B'; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    if (prefix) { g.font = '800 7.5px "Overpass Variable", sans-serif'; g.fillStyle = road === 'NH' ? '#23282B' : '#FFFFFF'; g.fillText(prefix, w / 2, 9.6); }
    g.font = font; g.fillStyle = '#23282B'; g.fillText(number, w / 2, h - (prefix ? 4 : 5.5));
    return end();
  }
  return null;
}

export const ICON_SCALE = SCALE;
