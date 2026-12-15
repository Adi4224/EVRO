import { distanceM, NEARBY, placeKind, soundsLike, type LatLng, type Place } from '@evro/core';
import { fetchJson, ShortCache, UserError } from '../upstream.ts';
import type { Gazetteer } from './gazetteer.ts';
import { looksSpecialist, type PlacesProvider } from './types.ts';

interface Feature {
  properties: {
    osm_type: string; osm_id: number; osm_key: string; osm_value: string; type?: string;
    name?: string; housenumber?: string; street?: string; district?: string; locality?: string;
    city?: string; county?: string; state?: string; country?: string; countrycode?: string;
  };
  geometry: { coordinates: [number, number] };
}
interface Response { features?: Feature[] }

/** Some names are entered without capitals, such as "yarada Beach". */
const tidyCase = (name: string) => (/^[a-z]/.test(name) ? name.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : name);

function toPlace(f: Feature): Place {
  const p = f.properties;
  // "Anakapalli - Visakhapatnam - Anandapuram Main Road" is known well enough by its two ends.
  const ends = p.street?.split(/\s+-\s+/) ?? [];
  const street = [p.housenumber, ends.length > 2 ? `${ends[0]} - ${ends.at(-1)}` : p.street].filter(Boolean).join(' ');
  const name = p.name ? tidyCase(p.name) : (street || p.locality || p.district || p.city || p.county || 'Unnamed place');
  // "Vijayawada Urban" and "Guntur Mandal" are administrative, not what people say.
  const parts = [street, (p.district ?? p.locality)?.split(',')[0], p.city, p.state, p.countrycode === 'IN' ? undefined : p.country];
  const detail = [...new Set(parts.filter((x): x is string => !!x && x !== name))].join(', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  return {
    id: `osm:${p.osm_type}${p.osm_id}`,
    name,
    detail,
    location: { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] },
    ...((p.osm_key === 'place' || p.osm_key === 'boundary') && p.osm_value !== 'house' && { area: true }),
  };
}

function unique(places: Place[]): Place[] {
  const seen = new Set<string>();
  return places.filter((p) => {
    const key = `${p.name}|${p.detail}`;
    return seen.has(key) || seen.has(p.id) ? false : seen.add(key).add(p.id);
  });
}

/** Search over OpenStreetMap data. */
export function createPhoton(baseUrl: string, gazetteer: Gazetteer | null = null): PlacesProvider {
  const cache = new ShortCache<Feature[]>(5 * 60_000, 500);
  const get = (path: string, params: Record<string, string | number>) => {
    const url = `${baseUrl}${path}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
    return cache.get(url, async () => {
      const { status, body } = await fetchJson<Response>(url, {}, { name: 'Place search', firstMs: 3_000, timeoutMs: 8_000 });
      if (status !== 200) throw new UserError(502, 'upstream', 'Place search could not handle that request.');
      return body.features ?? [];
    });
  };
  // Rounding makes the cache useful and keeps exact positions out of requests.
  const near = (p: LatLng, digits: number) => ({ lat: p.lat.toFixed(digits), lon: p.lng.toFixed(digits) });

  return {
    async search(query, around) {
      const kind = around && placeKind(query);
      if (kind) {
        const features = (await Promise.all(kind.tags.map((osm_tag) => get('/reverse', { ...near(around, 3), osm_tag, radius: 60, limit: 10 }).catch(() => [])))).flat();
        const found = features.map((f) => ({ ...toPlace(f), metres: distanceM(around, { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }), named: !!f.properties.name && !new RegExp(`^${kind.label}$`, 'i').test(f.properties.name) }))
          // A place with a real name is easier to recognise, so it may be a little further away.
          .sort((a, b) => a.metres + (a.named ? 0 : 15_000) - b.metres - (b.named ? 0 : 15_000));
        if (found.length) return unique(found.map(({ metres: _metres, named, ...p }) => ({ ...p, name: named ? p.name : kind.label }))).slice(0, 6);
      }
      const local = around ? gazetteer?.match(query, around) ?? [] : [];
      const asked = get('/api/', { q: query, limit: 8, ...(around && { ...near(around, 1), zoom: 10 }) });
      // A town known from the list kept here does not have to wait for a slow search service.
      const certain = local.some((n) => n.score >= 0.97);
      const answer = certain ? await Promise.race([asked.catch(() => []), new Promise<Feature[]>((r) => setTimeout(r, 1200, []))]) : await asked;
      const places = answer.map(toPlace);
      const sameName = (p: Place) => soundsLike(p.name, query) >= 1;
      const exact = places.filter((p) => sameName(p) && (!around || distanceM(p.location, around) < 100_000)).sort((a, b) => Number(b.area ?? false) - Number(a.area ?? false));
      // The search service needs the right spelling. These names only have to sound right.
      const similar = exact.some((p) => p.area) ? [] : local;
      const heard = similar.map((n): Place => ({
        id: n.id, name: n.name, detail: n.kind.charAt(0).toUpperCase() + n.kind.slice(1), location: n.location, ...(n.kind !== 'beach' && { area: true }),
      }));
      return unique([...exact, ...heard, ...places.filter((p) => !exact.includes(p))]).slice(0, 8);
    },

    namesLike: (text, p) => gazetteer?.like(text, p) ?? [],

    async locate() {
      throw new UserError(400, 'not_needed', 'This place already has a location.');
    },

    async describe(location) {
      gazetteer?.prepare(location);
      const feature = (await get('/reverse', { ...near(location, 5), limit: 1 }))[0];
      return feature ? { ...toPlace(feature), location } : null;
    },

    async nearby(kind, center, _language, vehicle) {
      const { label, tags, bikeTags } = NEARBY[kind];
      const wanted = (vehicle === 'bike' && bikeTags) || tags;
      const find = async (radius: number) => (await Promise.all(wanted.map((osm_tag) => get('/reverse', { ...near(center, 3), osm_tag, radius, limit: 25 })))).flat();
      let features = await find(15);
      if (features.length < 4) features = await find(60);
      const out: Awaited<ReturnType<PlacesProvider['nearby']>> = [];
      for (const f of features) {
        // A hospital without a name may be anything. A petrol pump without one is still a petrol pump.
        if (!f.properties.name && kind === 'hospital') continue;
        // Roadside counters of vehicles are mapped as police buildings here and there.
        if (kind === 'police' && /traffic count/i.test(f.properties.name ?? '')) continue;
        const place = toPlace({ ...f, properties: { ...f.properties, name: f.properties.name ?? label } });
        // The same place is often mapped as both a point and a building.
        if (out.some((o) => distanceM(o.location, place.location) < 60 && (kind === 'hospital' || soundsLike(o.name, place.name) > 0.9 || o.name === label || place.name === label))) continue;
        out.push({ ...place, distanceM: distanceM(center, place.location), specialist: kind === 'hospital' && looksSpecialist(place.name) });
      }
      return out;
    },
  };
}
