import type { Incident, LatLng, NearbyKind, NearbyPlace, Place, PlaceSuggestion, RoadLimit, Route, Via } from '@evro/core';
import { get, type AppConfig } from '../state.ts';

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
    res = await fetch(path, {
      method,
      signal: options.signal,
      headers: { 'x-evro-client': 'web', ...(options.body !== undefined && { 'content-type': 'application/json' }) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError('offline', 'The app server cannot be reached. Check that it is still running.');
  }
  const body = await res.json().catch(() => null) as (T & { error?: string; message?: string }) | null;
  if (!res.ok || body === null) throw new ApiError(body?.error ?? 'unknown', body?.message ?? 'The server gave an unexpected answer.');
  return body;
}

const query = (params: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v == null ? [] : [[k, String(v)]]))).toString();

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
      body: { ...body, language: get().language, vehicle: get().vehicle, simulated: get().practice }, signal,
    }),

  /** `key` is a map tile, as "x/y". */
  limits: (key: string) => request<(Omit<RoadLimit, 'path'> & { line: string })[]>('GET', `/api/limits/${key}`),

  junctions: (location: LatLng) => request<{ junctions: LatLng[] }>('POST', '/api/junctions', { body: { location } }),

  incidents: () => request<Incident[]>('GET', '/api/incidents'),
  report: (body: object) => request<Incident>('POST', '/api/incidents', { body }),
  changeIncident: (id: string, to: 'blocked' | 'open' | 'cleared') => request<Incident>('POST', `/api/incidents/${id}/change`, { body: { to } }),

  startSession: (body: object) => request('POST', '/api/sessions', { body: { ...body, vehicle: get().vehicle } }),
  sessionEvent: (id: string, body: object) => request('POST', `/api/sessions/${id}/events`, { body }),
  endSession: (id: string, body: object) => request('POST', `/api/sessions/${id}/end`, { body }),
  position: (body: object) => request('POST', '/api/vehicle/position', { body: { ...body, vehicle: get().vehicle } }),

  /** `wav` is base64. The names of chosen places help to recognise them when they are said again. */
  /** `quick` is for words shown while someone is still talking. */
  speech: (wav: string, quick = false) => request<{ text: string }>('POST', '/api/speech', {
    body: { wav, quick, near: near(), names: [get().destination, ...get().via].flatMap((p) => (p?.kind === 'place' ? [p.name.slice(0, 100)] : [])) },
  }),
  assistant: (body: object) => request<{ text: string; toolCalls: { id: string; name: string; input: unknown }[] }>('POST', '/api/assistant', { body }),
};
