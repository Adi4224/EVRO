import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { distanceM, soundsLike, SOUNDS_SAME, type LatLng } from '@evro/core';
import { fetchJson } from '../upstream.ts';

/**
 * Names of the towns, neighbourhoods and villages around the user, from
 * OpenStreetMap. Used to understand names that were misspelled or misheard.
 * Loaded once per area and kept on this computer.
 */

export interface LocalName { name: string; kind: string; location: LatLng; id: string }

const RADIUS_M = 45_000;
const KEEP_MS = 60 * 24 * 60 * 60_000;
/** Larger places come first when two are about as far away. In kilometres. */
const WEIGHT: Record<string, number> = { city: 0, town: 3, suburb: 5, beach: 8, quarter: 14, village: 12, neighbourhood: 18, locality: 22, hamlet: 26 };

/** Words that start a sentence, and so have a capital letter without being a name. */
const OPENING = /^(hey|hello|there|take|skip|add|let|the|what|where|when|how|can|please|stop|find|show|road|roadblock|actually|then|and|but|that|this|okay|yes)$/i;

interface Saved { at: number; names: LocalName[] }
interface Element { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }

export function createGazetteer(url: string, folder: string | null) {
  const areas = new Map<string, { names: LocalName[]; loading: Promise<void> | null; failedAt: number }>();

  // About 28 km. Neighbouring areas overlap, so the edge is never empty.
  const keyOf = (p: LatLng) => `${(Math.round(p.lat * 4) / 4).toFixed(2)}_${(Math.round(p.lng * 4) / 4).toFixed(2)}`;

  function area(p: LatLng): LocalName[] {
    const key = keyOf(p);
    let entry = areas.get(key);
    if (!entry) {
      entry = { names: [], loading: null, failedAt: 0 };
      areas.set(key, entry);
      try {
        const saved = JSON.parse(readFileSync(resolve(folder!, `${key}.json`), 'utf8')) as Saved;
        entry.names = saved.names;
        if (Date.now() - saved.at < KEEP_MS) return entry.names;
      } catch { /* Not saved yet. */ }
    }
    // An old list is still useful while a new one loads.
    if (!entry.loading && Date.now() - entry.failedAt > 5 * 60_000 && !(entry.names.length && entry.failedAt === -1)) {
      entry.loading = load(key).then((names) => { entry.names = names; entry.failedAt = -1; })
        .catch(() => { entry.failedAt = Date.now(); }).finally(() => { entry.loading = null; });
    }
    return entry.names;
  }

  async function load(key: string): Promise<LocalName[]> {
    const around = `(around:${RADIUS_M},${key.replace('_', ',')})`;
    const query = `[out:json][timeout:90];(node[place~"^(city|town|suburb|quarter|neighbourhood|village|locality|hamlet)$"][name]${around};nwr[natural=beach][name]${around};);out center tags;`;
    const { status, body } = await fetchJson<{ elements?: Element[] }>(url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ data: query }).toString(),
    }, { name: 'The list of place names', timeoutMs: 100_000 });
    if (status !== 200 || !body.elements) throw new Error('No place names');
    const names = body.elements.flatMap((e): LocalName[] => {
      const name = e.tags?.['name:en'] ?? e.tags?.name;
      const at = e.center ?? e;
      if (!name || at.lat === undefined || at.lon === undefined) return [];
      return [{ name: name.replace(/\s*\(.*\)\s*/, ' ').trim(), kind: e.tags!.place ?? 'beach', location: { lat: at.lat, lng: at.lon }, id: `osm:${e.type[0]!.toUpperCase()}${e.id}` }];
    });
    if (folder) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(resolve(folder, `${key}.json`), JSON.stringify({ at: Date.now(), names } satisfies Saved));
    }
    return names;
  }

  const cost = (n: LocalName, near: LatLng) => distanceM(n.location, near) / 1000 + (WEIGHT[n.kind] ?? 20);

  return {
    /** Starts loading the names around a place, so they are there when someone speaks. */
    prepare: (near: LatLng) => void area(near),
    /** Places whose name sounds like this, best first. */
    match(query: string, near: LatLng): (LocalName & { score: number })[] {
      return area(near)
        .map((n) => ({ ...n, score: soundsLike(query, n.name) }))
        .filter((n) => n.score >= SOUNDS_SAME)
        // A nearer, larger place wins only against one that fits about as well.
        .sort((a, b) => (b.score - a.score) * 100 + cost(a, near) - cost(b, near))
        .slice(0, 4);
    },
    /** Names that sound like a name in this sentence. A few good hints help the speech model, a long list misleads it. */
    like(text: string, near: LatLng): string[] {
      const words = text.split(/[^\p{L}]+/u).filter(Boolean);
      // The speech model writes names with a capital letter. Some are heard as two words.
      const heard = words.flatMap((w, i) => (/^\p{Lu}/u.test(w) && !OPENING.test(w) ? [w, ...(/^\p{Lu}/u.test(words[i + 1] ?? '') ? [`${w} ${words[i + 1]}`] : [])] : [])).filter((w) => w.length > 3);
      const names = [...new Set(area(near).map((n) => n.name))].filter((n) => /^[\x20-\x7e]+$/.test(n));
      const close = heard.flatMap((w) => names.map((name) => ({ name, score: soundsLike(w, name) })).filter((n) => n.score >= 0.7).sort((a, b) => b.score - a.score).slice(0, 3));
      return [...new Set(close.sort((a, b) => b.score - a.score).map((n) => n.name))].slice(0, 8);
    },
  };
}
export type Gazetteer = ReturnType<typeof createGazetteer>;
