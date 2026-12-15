import { NEARBY, NEARBY_KINDS } from './nearby.ts';

/**
 * Matches place names by how they sound. Indian names are spelled many ways
 * (Gajuwaka, Gajuvaka), and speech recognition adds more (Sindhia for Scindia).
 */

/** Two names with the same key sound alike. */
export function soundKey(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '')
    .replace(/^the(?=[^aeiou])/, '')
    .replace(/sch|sh|ss|sc(?=[ieh])|c(?=[iey])|z|x/g, 's')
    .replace(/ph/g, 'f').replace(/ck|c(?!h)|q/g, 'k').replace(/ch/g, 'c')
    .replace(/([bdgjkpt])h/g, '$1')
    .replace(/w|f/g, 'v').replace(/y|ee|ea|ie/g, 'i').replace(/oo|ou|au|aw/g, 'u')
    .replace(/h/g, '')
    .replace(/(.)\1+/g, '$1');
}

/** Vowels are the least reliable part of both spelling and hearing. */
const skeleton = (key: string) => key.replace(/[aeiou]/g, '');

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** 1 for the same sound, 0 for nothing in common. */
export function soundsLike(a: string, b: string): number {
  const x = soundKey(a);
  const y = soundKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const whole = 1 - distance(x, y) / Math.max(x.length, y.length);
  const p = skeleton(x);
  const q = skeleton(y);
  const bones = p.length >= 2 && q.length >= 2 ? 1 - distance(p, q) / Math.max(p.length, q.length) : whole;
  // "Subbivrum" keeps the consonants of Sabbavaram, "Simhadralam" the vowels of Simhachalam.
  return Math.min(0.99, Math.max(whole * 0.6 + bones * 0.4, whole * 0.4 + bones * 0.6));
}

/** Similar enough to believe that the same place is meant. */
export const SOUNDS_SAME = 0.74;

/** Kinds of place people ask for without a name: "the beach", "a petrol pump". The tags are OpenStreetMap's. */
const PLACE_KINDS: { words: RegExp; tags: string[]; label: string }[] = [
  { words: /^beach(es)?$/, tags: ['natural:beach'], label: 'Beach' },
  ...NEARBY_KINDS.map((k) => ({ words: new RegExp(`^(?:${NEARBY[k].words})$`), tags: NEARBY[k].tags, label: NEARBY[k].label })),
  { words: /^(railway|train) stations?$/, tags: ['railway:station'], label: 'Railway station' },
  { words: /^bus (stand|station|stop|depot)s?$/, tags: ['amenity:bus_station', 'highway:bus_stop'], label: 'Bus stand' },
  { words: /^airports?$/, tags: ['aeroway:aerodrome'], label: 'Airport' },
  { words: /^(shopping )?malls?$/, tags: ['shop:mall'], label: 'Shopping mall' },
  { words: /^parks?$/, tags: ['leisure:park'], label: 'Park' },
];

export function placeKind(query: string): { tags: string[]; label: string } | null {
  const plain = query.toLowerCase()
    .replace(/^(the|a|an|any|some|nearest|closest|nearby) (nearest |closest |nearby )?/, '')
    .replace(/ (near|around|close to) (me|here|by)$|[.!?]+$/g, '').trim();
  return PLACE_KINDS.find((k) => k.words.test(plain)) ?? null;
}

/** "beach" when the request names only a kind of place, otherwise null. */
export function kindWord(query: string): string | null {
  const label = placeKind(query)?.label;
  return label === undefined ? null : label === 'ATM' ? label : label.toLowerCase();
}
