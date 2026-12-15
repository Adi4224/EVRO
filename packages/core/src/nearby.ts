import type { Place } from './types.ts';

/** Kinds of place that someone on the road may need in a hurry, in the order they are shown. */
export const NEARBY_KINDS = [
  'hospital', 'police', 'fire_station', 'fuel', 'pharmacy', 'blood_bank',
  'mechanic', 'tyres', 'ev_charging', 'atm', 'toilets', 'food',
] as const;
export type NearbyKind = (typeof NEARBY_KINDS)[number];

export interface NearbyPlace extends Place {
  /** Its name suggests one specialty, such as eyes or teeth, so it is listed last. Hospitals only. */
  specialist: boolean;
  /** Straight-line distance. */
  distanceM: number;
  /** Driving time, when the provider could work it out. */
  driveSeconds: number | null;
  driveMeters: number | null;
}

interface NearbyInfo {
  /** Name for one of them, also used where the map has no name. */
  label: string;
  plural: string;
  /** For a small sign. */
  short: string;
  /** What people say, as a pattern. */
  words: string;
  /** OpenStreetMap tags. */
  tags: string[];
  /** Different tags on two wheels. */
  bikeTags?: string[];
  /** What the map does not know, so that nobody relies on it. */
  note: string | null;
}

const HOURS = 'The map does not show opening hours.';

export const NEARBY: Record<NearbyKind, NearbyInfo> = {
  hospital: {
    label: 'Hospital', plural: 'hospitals', short: 'Hospital', words: 'hospitals?', tags: ['amenity:hospital'],
    note: 'Call ahead. The map does not show which hospitals can take an emergency.',
  },
  police: { label: 'Police station', plural: 'police stations', short: 'Police', words: 'police(?: (?:stations?|posts?|outposts?))?', tags: ['amenity:police'], note: null },
  fire_station: { label: 'Fire station', plural: 'fire stations', short: 'Fire station', words: 'fire (?:stations?|brigades?|departments?)', tags: ['amenity:fire_station'], note: null },
  fuel: {
    label: 'Petrol pump', plural: 'petrol pumps', short: 'Fuel', tags: ['amenity:fuel'], note: HOURS,
    words: '(?:petrol|gas|fuel|diesel)(?: (?:pumps?|stations?|bunks?))?|(?:filling|service) stations?',
  },
  pharmacy: { label: 'Pharmacy', plural: 'pharmacies', short: 'Pharmacy', words: 'pharmac(?:y|ies)|chemists?|medical (?:shops?|stores?)|drug ?stores?', tags: ['amenity:pharmacy'], note: HOURS },
  blood_bank: { label: 'Blood bank', plural: 'blood banks', short: 'Blood bank', words: 'blood banks?', tags: ['healthcare:blood_bank', 'healthcare:blood_donation'], note: HOURS },
  mechanic: {
    label: 'Mechanic', plural: 'mechanics', short: 'Mechanic', tags: ['shop:car_repair'], bikeTags: ['shop:motorcycle_repair'], note: HOURS,
    words: 'mechanics?|(?:(?:car|bike|motorcycle|vehicle) )?(?:repair|service) (?:shops?|cent(?:re|er)s?)|(?:car|bike|motorcycle|vehicle) repairs?|garages?|workshops?',
  },
  tyres: { label: 'Tyre shop', plural: 'tyre shops', short: 'Tyres', words: '(?:tyre|tire|puncture)(?: repair)?(?: shops?)?|tyres|tires', tags: ['shop:tyres'], note: HOURS },
  ev_charging: { label: 'Charging station', plural: 'charging stations', short: 'EV charging', words: '(?:(?:ev|electric|electric vehicle|car) )?charging (?:stations?|points?)|ev chargers?', tags: ['amenity:charging_station'], note: HOURS },
  atm: { label: 'ATM', plural: 'ATMs', short: 'ATM', words: 'atms?|cash machines?', tags: ['amenity:atm'], note: null },
  toilets: { label: 'Public toilet', plural: 'public toilets', short: 'Toilet', words: '(?:public )?(?:toilets?|washrooms?|restrooms?|bathrooms?)', tags: ['amenity:toilets'], note: null },
  food: { label: 'Restaurant', plural: 'restaurants', short: 'Food', words: 'restaurants?|food|(?:places?|somewhere) to eat|dhabas?', tags: ['amenity:restaurant'], note: HOURS },
};

const CLOSE = /\b(nearest|closest|near ?by|(?:near|around|close to) (?:me|us|here)|close by)\b/;
const LISTING = /^(?:show|list|find|look for|search for|where are|are there|any|i need|we need|need)\b/;
/** "Where can I fix a flat tyre?" */
const WHERE = /^where (?:can|could|do) (?:i|we)\b/;
const HUNGRY = /\b(?:i'm|i am|we're|we are) (?:\w+ )?(?:hungry|starving)\b|^where (?:can|could) (?:i|we) eat\b/;
const GOING = /\b(take|go|going|route|navigate|drive|directions|way|bring|head|get (?:me|us) to)\b/;

/** Says whether someone asks to go to a place, not only where it is. */
export const wantsToGo = (text: string): boolean => GOING.test(text.toLowerCase());

/** "Go to the nearest ...", in any part of a longer sentence. */
export const goesToNearest = (text: string): boolean =>
  /\b(?:go|going|drive|navigate|head|(?:take|get|bring) (?:me|us)) to (?:the |a |an )?(?:nearest|closest)\b/i.test(text);

/** "Nearest police station" shows them. "Take me to the nearest police station" goes there. */
export function nearbyIn(text: string): { kind: NearbyKind; go: boolean } | null {
  const t = text.toLowerCase().trim();
  if (HUNGRY.test(t)) return { kind: 'food', go: false };
  for (const kind of NEARBY_KINDS) {
    const { words } = NEARBY[kind];
    const said = t.match(new RegExp(`\\b(?:${words})\\b`))?.[0];
    if (!said) continue;
    const several = /s$/.test(said) && said !== 'gas';
    const asked = CLOSE.test(t) || WHERE.test(t)
      || (LISTING.test(t) && new RegExp(`^(?:show|list|find|look for|search for|where are|are there|any|i need|we need|need)(?: (?:me|us|all|the|some|any|a|an))* (?:${words})$`).test(t))
      || (several && new RegExp(`\\b(?:${words}) (?:near|around|close to)\\b`).test(t));
    if (asked) return { kind, go: GOING.test(t) && !several };
  }
  return null;
}
