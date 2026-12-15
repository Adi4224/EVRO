import type { LatLng } from './types.ts';

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: LatLng, b: LatLng): number {
  const dLng = rad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat))
    - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(dLng);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export function offsetPoint(from: LatLng, bearing: number, meters: number): LatLng {
  const d = meters / EARTH_RADIUS_M;
  const b = rad(bearing);
  const lat1 = rad(from.lat);
  const lat = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng = rad(from.lng)
    + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat));
  return { lat: deg(lat), lng: ((deg(lng) + 540) % 360) - 180 };
}

export function interpolate(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** Distance from the start of the path to each of its points. */
export function cumulativeDistances(path: LatLng[]): number[] {
  const out = [0];
  for (let i = 1; i < path.length; i++) out.push(out[i - 1]! + distanceM(path[i - 1]!, path[i]!));
  return out;
}

export interface PathPosition {
  /** Closest point on the path. */
  point: LatLng;
  /** Distance from the path to the point asked about. */
  offsetM: number;
  /** Distance along the path from its start. */
  alongM: number;
  segment: number;
}

/**
 * Finds the closest place on a path. `window` limits the search to part of the
 * path, so a route that crosses or doubles back on itself is not matched to the
 * wrong stretch.
 */
export function locateOnPath(
  path: LatLng[],
  cumulative: number[],
  p: LatLng,
  window?: { fromM: number; toM: number },
): PathPosition | null {
  let best: PathPosition | null = null;
  const kx = Math.cos(rad(p.lat)) * rad(1) * EARTH_RADIUS_M;
  const ky = rad(1) * EARTH_RADIUS_M;
  for (let i = 0; i < path.length - 1; i++) {
    if (window && (cumulative[i + 1]! < window.fromM || cumulative[i]! > window.toM)) continue;
    const a = path[i]!;
    const b = path[i + 1]!;
    // A flat approximation around p is accurate to well under a metre here.
    const ax = (a.lng - p.lng) * kx;
    const ay = (a.lat - p.lat) * ky;
    const dx = (b.lng - a.lng) * kx;
    const dy = (b.lat - a.lat) * ky;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const offsetM = Math.hypot(ax + dx * t, ay + dy * t);
    if (!best || offsetM < best.offsetM) {
      best = {
        point: interpolate(a, b, t),
        offsetM,
        alongM: cumulative[i]! + (cumulative[i + 1]! - cumulative[i]!) * t,
        segment: i,
      };
    }
  }
  return best;
}

/**
 * Where a vehicle joins a path. A trip with stops often uses the same road out
 * and back, so this takes the first pass in the vehicle's own direction instead
 * of the pass that happens to be a metre closer.
 */
export function joinPath(
  path: LatLng[],
  cumulative: number[],
  fix: { location: LatLng; headingDeg: number | null },
  options: { withinM: number; fromM?: number },
): PathPosition | null {
  const from = options.fromM ?? 0;
  const fits = (at: PathPosition | null): at is PathPosition => {
    if (!at || at.offsetM > options.withinM) return false;
    if (fix.headingDeg === null) return true;
    const turn = Math.abs(((bearingDeg(path[at.segment]!, path[at.segment + 1]!) - fix.headingDeg + 540) % 360) - 180);
    return turn < 70;
  };
  const total = cumulative.at(-1) ?? 0;
  // Pieces overlap, so a match on the edge of one is found whole in the next.
  for (let start = from; start < total; start += 150) {
    const at = locateOnPath(path, cumulative, fix.location, { fromM: start, toM: start + 300 });
    if (fits(at)) return at;
  }
  return null;
}

export function pointAtDistance(path: LatLng[], cumulative: number[], alongM: number): { point: LatLng; headingDeg: number } {
  const last = path.length - 1;
  let i = 0;
  while (i < last - 1 && cumulative[i + 1]! <= alongM) i++;
  const a = path[i]!;
  const b = path[Math.min(i + 1, last)]!;
  const span = cumulative[Math.min(i + 1, last)]! - cumulative[i]!;
  const t = span === 0 ? 0 : Math.max(0, Math.min(1, (alongM - cumulative[i]!) / span));
  return { point: interpolate(a, b, t), headingDeg: bearingDeg(a, b) };
}

/** Decodes an encoded polyline. Google uses 5 decimal digits, Valhalla uses 6. */
export function decodePolyline(encoded: string, precision: 5 | 6): LatLng[] {
  const factor = 10 ** precision;
  const out: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    out.push({ lat: lat / factor, lng: lng / factor });
  }
  return out;
}

/** The opposite of `decodePolyline`. */
export function encodePolyline(path: LatLng[], precision: 5 | 6): string {
  const factor = 10 ** precision;
  let out = '';
  let [lat, lng] = [0, 0];
  const put = (change: number) => {
    let rest = change < 0 ? ~(change << 1) : change << 1;
    while (rest >= 0x20) { out += String.fromCharCode((0x20 | (rest & 0x1f)) + 63); rest >>= 5; }
    out += String.fromCharCode(rest + 63);
  };
  for (const p of path) {
    const [y, x] = [Math.round(p.lat * factor), Math.round(p.lng * factor)];
    put(y - lat);
    put(x - lng);
    [lat, lng] = [y, x];
  }
  return out;
}

/** Where in a list of places an extra one adds the least distance. Never before the first or after the last. */
export function cheapestPosition(places: LatLng[], extra: LatLng): number {
  let best = Math.max(1, places.length - 1);
  let least = Infinity;
  for (let i = 1; i < places.length; i++) {
    const added = distanceM(places[i - 1]!, extra) + distanceM(extra, places[i]!) - distanceM(places[i - 1]!, places[i]!);
    if (added < least) { least = added; best = i; }
  }
  return best;
}

export interface Bounds { south: number; west: number; north: number; east: number }

export function boundsOf(points: LatLng[]): Bounds | null {
  if (points.length === 0) return null;
  const b = { south: 90, west: 180, north: -90, east: -180 };
  for (const p of points) {
    b.south = Math.min(b.south, p.lat);
    b.north = Math.max(b.north, p.lat);
    b.west = Math.min(b.west, p.lng);
    b.east = Math.max(b.east, p.lng);
  }
  return b;
}

/** Reads "16.5062, 80.6480" and similar. Returns null for anything else. */
export function parseCoordinates(text: string): LatLng | null {
  const m = text.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?$/i);
  if (!m) return null;
  let lat = Number(m[1]);
  let lng = Number(m[3]);
  if (m[2]?.toUpperCase() === 'S') lat = -lat;
  if (m[4]?.toUpperCase() === 'W') lng = -lng;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
