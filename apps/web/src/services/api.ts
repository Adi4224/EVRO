import type { Incident, LatLng, MatchedPart, NearbyKind, NearbyPlace, Place, PlaceSuggestion, RoadLimit, Route, VehicleKind, Via } from '@evro/core';
import { get, type AppConfig } from '../state.ts';
import * as kept from './kept.ts';
import { native, SERVER } from './native.ts';

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, options: { body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(SERVER + path, {
      method,
      signal: options.signal,
      headers: { 'x-evro-client': 'web', ...(options.body !== undefined && { 'content-type': 'application/json' }) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError('offline', onThisComputer ? 'The app server cannot be reached. Check that it is still running.' : 'No connection. Check your mobile data or Wi-Fi, then try again.');
  }
  const body = await res.json().catch(() => null) as (T & { error?: string; message?: string }) | null;
  if (!res.ok || body === null) throw new ApiError(body?.error ?? 'unknown', body?.message ?? 'The server gave an unexpected answer.');
  return body;
}

const query = (params: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v == null ? [] : [[k, String(v)]]))).toString();

const onThisComputer = !native && ['localhost', '127.0.0.1'].includes(location.hostname);
const hosted = () => get().config?.hosted === true;
const nothing = Promise.resolve();

const near = () => { const s = get(); return s.nav?.progress?.position ?? s.gps.fix?.location ?? s.origin?.location ?? s.destination?.location ?? null; };

export const api = {
  config: () => request<AppConfig>('GET', '/api/config'),
  openInBrowser: () => request<{ ok: true }>('POST', '/api/open-in-browser'),

  search: (q: string, near: LatLng | null, session: string, signal?: AbortSignal) =>
    request<PlaceSuggestion[]>('GET', `/api/places/search?${query({ q, lat: near?.lat, lng: near?.lng, session, lang: get().language })}`, { signal }),
  locate: (id: string, session: string) => request<LatLng>('GET', `/api/places/locate?${query({ id, session })}`),
  describe: (p: LatLng) => request<Place | { none: true }>('GET', `/api/places/describe?${query({ ...p, lang: get().language })}`)
    .then((r) => ('none' in r ? null : r)),
  nearby: (kind: NearbyKind, p: LatLng) => request<NearbyPlace[]>('GET', `/api/places/nearby?${query({ kind, ...p, lang: get().language, vehicle: get().vehicle })}`),

  routes: (body: { origin: LatLng; via?: Via[]; destination: LatLng; headingDeg?: number | null; trafficDetail?: boolean; quick?: boolean; awayFrom?: LatLng[]; mustAvoid?: boolean }, signal?: AbortSignal) =>
    request<{ routes: Route[]; closuresAvoided: number; closuresUnavoidable: boolean }>('POST', '/api/routes', {
      body: { ...body, language: get().language, vehicle: get().vehicle, simulated: get().practice, ...(hosted() && { blocked: kept.roadblocks(body.origin, get().practice) }) }, signal,
    }),

  /** `key` is a map tile, as "x/y". */
  limits: (key: string) => request<(Omit<RoadLimit, 'path'> & { line: string })[]>('GET', `/api/limits/${key}`),

  junctions: (location: LatLng) => request<{ junctions: LatLng[] }>('POST', '/api/junctions', { body: { location } }),

  incidents: async () => (hosted() ? kept.reports() : request<Incident[]>('GET', '/api/incidents')),
  report: async (body: kept.NewReport) => (hosted() ? kept.report(body, road) : request<Incident>('POST', '/api/incidents', { body })),
  changeIncident: async (id: string, to: 'blocked' | 'open' | 'cleared') => (hosted() ? kept.change(id, to, road) : request<Incident>('POST', `/api/incidents/${id}/change`, { body: { to } })),

  /** The roads under a part of a recorded ride. The server looks them up and keeps nothing. */
  matchRide: (part: LatLng[], vehicle: VehicleKind) => request<MatchedPart>('POST', '/api/rides/match', { body: { part, vehicle } }),

  // This log of trips exists only on your own computer. Recorded rides are separate, see rides.ts.
  startSession: (body: object) => (hosted() ? nothing : request('POST', '/api/sessions', { body: { ...body, vehicle: get().vehicle } })),
  sessionEvent: (id: string, body: object) => (hosted() ? nothing : request('POST', `/api/sessions/${id}/events`, { body })),
  endSession: (id: string, body: object) => (hosted() ? nothing : request('POST', `/api/sessions/${id}/end`, { body })),
  position: (body: object) => (hosted() ? nothing : request('POST', '/api/vehicle/position', { body: { ...body, vehicle: get().vehicle } })),

  /** `wav` is base64. The names of chosen places help to recognise them when they are said again. */
  /** `quick` is for words shown while someone is still talking. */
  speech: (wav: string, quick = false) => request<{ text: string }>('POST', '/api/speech', {
    body: { wav, quick, near: near(), names: [get().destination, ...get().via].flatMap((p) => (p?.kind === 'place' ? [p.name.slice(0, 100)] : [])) },
  }),
  assistant: (body: object) => request<{ text: string; toolCalls: { id: string; name: string; input: unknown }[] }>('POST', '/api/assistant', { body }),
};

/** The nearest point on a road, so that a roadblock closes that road only. Null when it is not known in time. */
const road = (location: LatLng) => Promise.race([
  request<{ road: LatLng | null }>('POST', '/api/road', { body: { location } }).then((r) => r.road, () => null),
  new Promise<null>((r) => { setTimeout(r, 4000, null); }),
]);
