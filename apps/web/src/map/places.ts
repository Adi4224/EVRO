import type { ExpressionSpecification } from 'maplibre-gl';
import { BROWN, signSvg, SYMBOL, type SignName } from './facilities.ts';

/**
 * Places drawn on the map: which sign each kind gets, and how early it appears.
 * The kinds are those of the map tiles, which follow OpenStreetMap.
 */

interface Kind {
  sign: SignName;
  /** For the menu, under the name. */
  label: string;
  /** Wins a spot on the map over places with a higher number. */
  order: number;
}
const kind = (sign: SignName, label: string, order: number): Kind => ({ sign, label, order });

const KINDS: Record<string, Kind> = {
  police: kind('police', 'Police station', 0),
  fire_station: kind('fire_station', 'Fire station', 0),
  station: kind('train', 'Railway station', 1),
  halt: kind('train', 'Railway station', 1),
  subway: kind('train', 'Metro station', 1),
  ferry_terminal: kind('ferry', 'Ferry terminal', 1),
  bus_station: kind('bus', 'Bus station', 2),
  fuel: kind('fuel', 'Petrol pump', 2),
  university: kind('school', 'University', 3),
  college: kind('school', 'College', 4),
  educational_institution: kind('school', 'College or institute', 6),
  school: kind('school', 'School', 5),
  kindergarten: kind('school', 'Nursery school', 7),
  library: kind('library', 'Library', 6),
  attraction: kind('attraction', 'Attraction', 2),
  theme_park: kind('attraction', 'Amusement park', 3),
  viewpoint: kind('attraction', 'Viewpoint', 3),
  museum: kind('museum', 'Museum', 2),
  gallery: kind('museum', 'Gallery', 4),
  arts_centre: kind('museum', 'Arts centre', 5),
  monument: kind('monument', 'Monument', 3),
  castle: kind('monument', 'Fort', 2),
  ruins: kind('monument', 'Ruins', 3),
  zoo: kind('zoo', 'Zoo', 2),
  aquarium: kind('aquarium', 'Aquarium', 3),
  stadium: kind('stadium', 'Stadium', 3),
  hindu: kind('temple', 'Temple', 4),
  buddhist: kind('temple', 'Buddhist temple', 4),
  jain: kind('temple', 'Jain temple', 4),
  christian: kind('church', 'Church', 4),
  muslim: kind('mosque', 'Mosque', 4),
  sikh: kind('gurdwara', 'Gurdwara', 4),
  park: kind('park', 'Park', 5),
  garden: kind('park', 'Garden', 6),
  townhall: kind('government', 'Town hall', 4),
  courthouse: kind('government', 'Court', 4),
  government: kind('government', 'Government office', 6),
  clinic: kind('clinic', 'Clinic', 4),
  pharmacy: kind('pharmacy', 'Pharmacy', 6),
  chemist: kind('pharmacy', 'Pharmacy', 6),
  bank: kind('bank', 'Bank', 7),
  atm: kind('atm', 'ATM', 9),
  mall: kind('shop', 'Shopping mall', 4),
  supermarket: kind('shop', 'Supermarket', 6),
  department_store: kind('shop', 'Department store', 6),
  marketplace: kind('shop', 'Market', 5),
  cinema: kind('cinema', 'Cinema', 5),
  theatre: kind('cinema', 'Theatre', 5),
  hotel: kind('hotel', 'Hotel', 7),
  guest_house: kind('hotel', 'Guest house', 8),
  motel: kind('hotel', 'Motel', 8),
  hostel: kind('hotel', 'Hostel', 9),
  restaurant: kind('food', 'Restaurant', 6),
  fast_food: kind('food', 'Fast food', 7),
  food_court: kind('food', 'Food court', 7),
  cafe: kind('cafe', 'Café', 7),
  bakery: kind('cafe', 'Bakery', 8),
  ice_cream: kind('cafe', 'Ice cream', 9),
  post_office: kind('post', 'Post or courier office', 6),
  charging_station: kind('ev_charging', 'Charging station', 6),
  car_repair: kind('mechanic', 'Mechanic', 7),
  motorcycle_repair: kind('mechanic', 'Bike mechanic', 7),
  tyres: kind('tyres', 'Tyre shop', 7),
  parking: kind('parking', 'Parking', 9),
  toilets: kind('toilets', 'Public toilet', 8),
  bus_stop: kind('bus', 'Bus stop', 9),
};
const ANY_WORSHIP = kind('worship', 'Place of worship', 5);
const HOSPITAL: Kind = kind('hospital', 'Hospital', 0);
const AIRPORT: Kind = kind('airport', 'Airport', 0);

const isBrown = (sign: SignName) => BROWN.has(sign);
const byKind = <T extends string | number>(value: (k: Kind) => T, worship: T, other: T): ExpressionSpecification => {
  const groups = new Map<T, string[]>();
  for (const [name, k] of Object.entries(KINDS)) groups.set(value(k), [...groups.get(value(k)) ?? [], name]);
  return ['match', ['get', 'subclass'], ...[...groups].flatMap(([v, names]) => [names, v]), ['case', ['==', ['get', 'class'], 'place_of_worship'], worship, other]] as unknown as ExpressionSpecification;
};

/** The parts of the style that depend on the kind of place. */
export const PLACE = {
  sign: byKind((k) => `sign|${k.sign}`, 'sign|worship', ''),
  order: ['+', ['*', 8, byKind((k) => k.order, ANY_WORSHIP.order, 9)], ['coalesce', ['get', 'rank'], 99]] as ExpressionSpecification,
  isBrown: ['any', ['==', ['get', 'class'], 'place_of_worship'], ['match', ['get', 'subclass'], Object.keys(KINDS).filter((n) => isBrown(KINDS[n]!.sign)), true, false]] as ExpressionSpecification,
  /**
   * What a driver looks for shows from afar. The rest follows closer in, the
   * most important ones of each block first, so that the map stays readable.
   */
  filter: (() => {
    const upTo = (order: number) => [...Object.keys(KINDS)].filter((n) => KINDS[n]!.order <= order);
    const one = (names: string[]): ExpressionSpecification => ['match', ['get', 'subclass'], names, true, false];
    const worship: ExpressionSpecification = ['==', ['get', 'class'], 'place_of_worship'];
    // Signs without a name say enough only for these.
    const clear = one(['police', 'fire_station', 'fuel', 'atm', 'toilets', 'parking', 'bus_station', 'pharmacy', 'charging_station']);
    const rank = (n: number): ExpressionSpecification => ['<=', ['coalesce', ['get', 'rank'], 99], n];
    return ['all', ['any', ['has', 'name'], clear], ['step', ['zoom'],
      one(upTo(2)),
      15, ['any', one(upTo(2)), ['all', rank(20), ['any', one(upTo(6)), worship]]],
      16, ['any', one(upTo(3)), ['all', rank(60), ['any', one(upTo(8)), worship]]],
      17, ['any', one(Object.keys(KINDS)), worship]]] as unknown as ExpressionSpecification;
  })(),
};

/** "Petrol pump", for a place tapped on the map. */
export function placeLabel(layer: string, p: { class?: string; subclass?: string }): string {
  if (layer === 'airport') return AIRPORT.label;
  if (p.subclass === 'hospital') return HOSPITAL.label;
  return (KINDS[p.subclass ?? ''] ?? (p.class === 'place_of_worship' ? ANY_WORSHIP : null))?.label ?? 'Place';
}

const SIZE = 24;

/** Draws a sign as a picture for the map. */
export async function drawSign(name: string, scale: number): Promise<ImageData | null> {
  if (!Object.hasOwn(SYMBOL, name)) return null;
  const px = SIZE * scale;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d')!;
  const picture = new Image(px, px);
  picture.src = `data:image/svg+xml,${encodeURIComponent(signSvg(name as SignName).replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" `))}`;
  await picture.decode();
  g.drawImage(picture, 0, 0, px, px);
  return g.getImageData(0, 0, px, px);
}
