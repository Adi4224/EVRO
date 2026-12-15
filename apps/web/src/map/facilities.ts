import type { NearbyKind } from '@evro/core';

/** Signs for places. Those beside roads in India are blue for services and brown for sights. */
export type SignName = NearbyKind | 'clinic' | 'school' | 'library' | 'cafe' | 'bank' | 'hotel' | 'bus' | 'train' | 'shop' | 'cinema' | 'post' | 'government' | 'parking' | 'airport' | 'ferry'
  | 'temple' | 'church' | 'mosque' | 'gurdwara' | 'worship' | 'museum' | 'monument' | 'attraction' | 'park' | 'zoo' | 'aquarium' | 'stadium';

const INK = '#23282B';
const RED = '#C4161C';
const NAVY = '#1F3B70';
const EARTH = '#80461B';
const words = (text: string, size: number) => `<text x="16" y="${16 + size * 0.36}" text-anchor="middle" font-family="Overpass Variable, Overpass, sans-serif" font-weight="850" font-size="${size}" fill="${INK}">${text}</text>`;

const thin = (d: string, colour: string, width = 1.6) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const solid = (d: string, colour: string) => `<path d="${d}" fill="${colour}" fill-rule="evenodd"/>`;
const DOME = 'M16 9c.5 1.900 5.600 3.500 5.600 7.600 0 .9-.2 1.700-.6 2.400H11c-.4-.7-.6-1.500-.6-2.400 0-4.100 5.100-5.700 5.600-7.600zM10 20h12v5.600h-4.200V23a1.800 1.800 0 0 0-3.600 0v2.600H10z';
const COLUMNS = 'M16 7 25 11.800v1.700H7v-1.700zM8.800 14.700h2.500v6.500H8.800zM14.750 14.700h2.500v6.500h-2.500zM20.700 14.700h2.500v6.500h-2.500zM7 22.300h18V25H7z';

/** Symbols for the white window of a blue sign or straight on a brown one, drawn in a 32 by 32 box. */
export const SYMBOL: Record<SignName, string> = {
  hospital: `<path d="M13.300 8.500h5.400v4.800h4.800v5.400h-4.800v4.800h-5.400v-4.800H8.500v-5.400h4.800z" fill="${RED}"/>`,
  police: `<path d="m16 7.200 7.300 2.600v5.700c0 4.900-2.900 7.800-7.300 9.700-4.400-1.900-7.300-4.800-7.300-9.700V9.800z" fill="${NAVY}"/><path d="m16 10.800 1.450 3.100 3.400.4-2.500 2.300.7 3.400L16 18.300 12.950 20l.7-3.400-2.500-2.300 3.400-.4z" fill="#fff"/>`,
  fire_station: `<path d="M16.800 6.800c.6 3.700 5.900 5.600 5.900 11.200a6.700 6.700 0 0 1-13.400 0c0-2.900 1.500-4.500 2.500-6.300.5 1.700 1.100 2.400 2 2.900-.1-3.300.8-5.900 3-7.800z" fill="${RED}"/><path d="M16.300 15.600c.3 1.900 2.700 2.600 2.700 5a3 3 0 0 1-6 0c0-2.200 2.600-2.700 3.300-5z" fill="#F2B705"/>`,
  fuel: `<path d="M9.500 9.200q0-1.400 1.400-1.400h5.700q1.400 0 1.400 1.400V23h1v1.700H8.500V23h1zm1.900.6v4.400h4.700V9.800z" fill="${INK}" fill-rule="evenodd"/><path d="M18 15.800h1.500q1 0 1 1v4a1.500 1.500 0 0 0 3 0v-7.900L20.800 10" fill="none" stroke="${INK}" stroke-width="1.500" stroke-linejoin="round"/>`,
  pharmacy: `<g transform="rotate(45 16 16)"><path d="M11.800 16v-4a4.200 4.200 0 0 1 8.400 0v4z" fill="${RED}"/><path d="M12.600 16v4a3.400 3.400 0 0 0 6.800 0v-4z" fill="#fff" stroke="${INK}" stroke-width="1.600"/></g>`,
  blood_bank: `<path d="M16 6.800c3.700 4.600 6 7.700 6 11.200a6 6 0 0 1-12 0c0-3.500 2.300-6.600 6-11.200z" fill="${RED}"/><path d="M12.700 18.300a3.400 3.400 0 0 0 2.900 3.200" fill="none" stroke="#fff" stroke-width="1.500" stroke-linecap="round"/>`,
  mechanic: `<path d="M22.900 11.300a4.700 4.700 0 0 1-6.200 5.800l-5.500 6.600a2 2 0 0 1-2.900-2.900l6.600-5.500a4.700 4.700 0 0 1 5.800-6.200l-2.800 2.900.5 1.700 1.700.5z" fill="${INK}"/>`,
  tyres: `<circle cx="16" cy="16" r="6.600" fill="none" stroke="${INK}" stroke-width="4"/><circle cx="16" cy="16" r="8.900" fill="none" stroke="${INK}" stroke-width="1.300" stroke-dasharray="2.800 1.860"/><circle cx="16" cy="16" r="2" fill="${INK}"/>`,
  ev_charging: '<path d="M18.600 6.800 9.700 17.600h5.100l-1.500 7.600 9-10.900h-5.200z" fill="#00694A"/>',
  atm: words('ATM', 9.2),
  toilets: words('WC', 11.5),
  food: `<path d="M10.200 7.500v5.400c0 1.200.7 2 1.700 2.300V24.500h1.800v-9.300c1-.3 1.700-1.100 1.700-2.300V7.500h-1.100v4.700h-.9V7.500h-1.200v4.700h-.9V7.500z" fill="${INK}"/><path d="M18.700 7.500c2.300.7 3.500 4 3.500 8.700h-1.700v8.300h-1.800z" fill="${INK}"/>`,

  clinic: thin('M13.600 8.800h4.800v4.800h4.800v4.800h-4.800v4.800h-4.800v-4.800H8.800v-4.800h4.800z', RED, 1.9),
  school: solid('M16 8.300 26 13l-10 4.700L6 13z', NAVY) + solid('M10.400 16.300 16 19l5.600-2.700v4.400c0 1.700-2.700 2.900-5.600 2.900s-5.600-1.200-5.600-2.900z', NAVY) + thin('M24.200 13.900v6', NAVY, 1.5),
  library: solid('M15.400 11.300C13.400 9.900 11 9.300 7.600 9.300v12.400c3.400 0 5.800.5 7.800 1.900zM16.600 11.300c2-1.400 4.400-2 7.800-2v12.400c-3.400 0-5.800.5-7.800 1.900z', NAVY),
  cafe: solid('M8.500 12h12v5.400a4.800 4.800 0 0 1-4.800 4.800h-2.400a4.800 4.800 0 0 1-4.800-4.800zM8 23.400h13V25H8z', INK) + thin('M20.500 13.700h1.300a2.300 2.300 0 0 1 0 4.600h-1.500', INK) + thin('M12.500 10V7.800M16.500 10V7.800', INK, 1.5),
  bank: solid(COLUMNS, INK),
  hotel: solid('M7 9.500h2v7.200h16.200V24h-2v-2.800H9V24H7z', INK) + solid('M14.300 12h7.500a3.300 3.300 0 0 1 3.300 3.300v.4H14.300z', INK) + `<circle cx="11.700" cy="13.800" r="1.900" fill="${INK}"/>`,
  bus: solid('M11 7.300h10a2.200 2.200 0 0 1 2.200 2.200v12.800H22v2.300h-2.700v-2.300h-6.600v2.300H10v-2.300H8.800V9.500A2.200 2.200 0 0 1 11 7.300zm-.2 3.200v5.300h10.400v-5.300zm1 7.200a1.200 1.200 0 1 0 0 2.400 1.200 1.200 0 0 0 0-2.400zm8.400 0a1.200 1.200 0 1 0 0 2.400 1.200 1.200 0 0 0 0-2.400z', INK),
  train: solid('M12 7h8a3 3 0 0 1 3 3v8.800a2.700 2.700 0 0 1-2.700 2.700h-8.600A2.700 2.700 0 0 1 9 18.800V10a3 3 0 0 1 3-3zm-.9 3.400v4.900h9.800v-4.900zm4.900 6.500a1.300 1.300 0 1 0 0 2.600 1.300 1.300 0 0 0 0-2.600z', INK) + thin('m11.700 22.700-2 2.500M20.300 22.700l2 2.500M11 24.200h10', INK, 1.5),
  shop: solid('M8.800 12.500h14.400l1 12H7.800z', INK) + thin('M12.400 15v-3.400a3.600 3.600 0 0 1 7.200 0V15', INK) + thin('M12.400 13.600v1.700M19.600 13.600v1.700', '#fff', 1.4),
  cinema: solid('M7 9h18v14H7zm1.700 1.600v1.800h1.900v-1.800zm4.200 0v1.800h1.900v-1.800zm4.200 0v1.800H19v-1.800zm4.200 0v1.800h1.900v-1.800zM8.700 19.600v1.800h1.900v-1.800zm4.200 0v1.800h1.900v-1.800zm4.200 0v1.800H19v-1.800zm4.200 0v1.800h1.900v-1.800zM14.200 13.500v5l4.300-2.500z', INK),
  post: solid('M7 10h18v12.500H7z', RED) + thin('m7.800 10.900 8.200 6.300 8.200-6.300', '#fff', 1.7),
  government: solid('M15.400 6h1.200v.2l4.200 1.500-4.200 1.600v1.800L25 14.500v1.300H7v-1.300l8.400-3.400zM8.800 17h2.500v4.800H8.800zM14.750 17h2.500v4.800h-2.500zM20.700 17h2.500v4.800h-2.500zM7 22.900h18V25H7z', NAVY),
  parking: solid('M10.500 6.500h7a5.900 5.900 0 0 1 0 11.800h-3.300v7.200h-3.700zm3.700 3.300V15h3a2.600 2.600 0 0 0 0-5.200z', '#fff'),
  airport: solid('M16 4.800c1.200 0 1.900 1.200 1.900 2.700v5.300l8.600 5.200v2.400L17.900 17.700v4.600l2.600 2v1.900L16 25.100l-4.500 1.100v-1.900l2.600-2v-4.600l-8.600 2.700V18l8.600-5.200V7.500c0-1.500.7-2.700 1.900-2.700z', '#fff'),
  ferry: solid('M11 8.500h10v4.300l3.800 1.400-2.300 6.600c-1 0-1.900-.4-2.700-1-1.100.8-2.400 1.200-3.800 1.200s-2.700-.4-3.800-1.200c-.8.600-1.700 1-2.700 1l-2.300-6.600 3.800-1.400zm1.800 1.800v1.800l3.200-1.200 3.200 1.200v-1.800z', NAVY) + thin('M7.500 23.400c1.700 0 1.700 1 3.400 1s1.700-1 3.400-1 1.700 1 3.400 1 1.700-1 3.400-1 1.700 1 3.400 1', NAVY, 1.4),

  temple: thin('M16 4.500V9', '#fff', 1.3) + solid('M16 4.200 20.300 5.800 16 7.400zM16 8.500c2.400 2.200 4 5.200 4.600 8.800h-9.200C12 13.700 13.600 10.700 16 8.500zM8.800 18.300h14.400v2H8.800zM10 21.300h12v5h-4.200V24a1.800 1.800 0 0 0-3.600 0v2.300H10z', '#fff'),
  church: solid('M15.100 5h1.800v2h1.900v1.700h-1.900V11l4.900 4v2.200l4.200 2.100v7h-7.600v-3.600a2.400 2.400 0 0 0-4.800 0v3.600H6v-7l4.200-2.100V15l4.900-4V8.700h-1.900V7h1.900z', '#fff'),
  mosque: solid(DOME, '#fff') + solid('M5.500 12 7 8.800 8.500 12v13.600h-3zM23.500 12 25 8.800l1.500 3.200v13.600h-3z', '#fff') + thin('M16 5.500V9', '#fff', 1.3),
  gurdwara: solid(DOME, '#fff') + thin('M24.700 5.500v20M7 25h18', '#fff', 1.4) + solid('M24.700 5.500v5.600L19.500 8.300z', '#fff') + thin('M16 6.500V9', '#fff', 1.3),
  worship: solid('M16 6.500c2.200 2.800 3.500 4.600 3.500 6.700a3.500 3.500 0 0 1-7 0c0-2.100 1.300-3.900 3.500-6.700zM6 18.300h20c-.7 4.200-4.600 6.700-10 6.700S6.700 22.500 6 18.300z', '#fff'),
  museum: solid(COLUMNS, '#fff'),
  monument: solid('m16 4.800 2.500 3.600 1.100 11.800h-7.200l1.100-11.800zM10.200 21.300h11.600v2.200H10.200zM7.800 24.500h16.400v2.200H7.800z', '#fff'),
  attraction: solid('M12.500 8.500h7l1.600 2.800h3.700a1.700 1.700 0 0 1 1.700 1.700v9.800a1.700 1.700 0 0 1-1.700 1.700H7.200a1.700 1.700 0 0 1-1.700-1.700V13a1.700 1.700 0 0 1 1.700-1.700h3.700zM16 12.700a4.800 4.800 0 1 0 0 9.600 4.800 4.800 0 0 0 0-9.600zm0 2.100a2.700 2.700 0 1 1 0 5.400 2.700 2.700 0 0 1 0-5.400z', '#fff'),
  park: solid('M16 5c3.700 0 6.100 2.400 6.100 5.300 1.800.9 2.900 2.400 2.900 4.400 0 3-2.400 5-5.500 5h-2.200v7h-2.600v-7h-2.200C9.400 19.700 7 17.700 7 14.700c0-2 1.100-3.500 2.900-4.400C9.900 7.400 12.300 5 16 5z', '#fff'),
  zoo: solid('M16 15.300c3 0 6.200 3.600 6.200 6.500 0 2-1.500 3-3.200 3-1.200 0-2-.6-3-.6s-1.800.6-3 .6c-1.700 0-3.200-1-3.200-3 0-2.900 3.200-6.500 6.200-6.500z', '#fff')
    + '<g fill="#fff"><ellipse cx="12.600" cy="9.600" rx="2.200" ry="3"/><ellipse cx="19.400" cy="9.600" rx="2.200" ry="3"/><ellipse cx="7.700" cy="14.700" rx="2" ry="2.700"/><ellipse cx="24.300" cy="14.700" rx="2" ry="2.700"/></g>',
  aquarium: solid('M4.800 16c2.900-4.500 6.400-6.700 10.200-6.700 3.300 0 6 1.700 8 4.500l4.700-3.600v11.600L23 18.200c-2 2.800-4.700 4.500-8 4.500-3.800 0-7.300-2.200-10.200-6.700zm6-2.900a1.400 1.400 0 1 0 0 2.800 1.400 1.400 0 0 0 0-2.800z', '#fff'),
  stadium: `<circle cx="16" cy="16" r="10" fill="#fff"/>${thin('M11.800 7.500c3 5.200 3 11.800 0 17M20.200 7.500c-3 5.200-3 11.800 0 17', EARTH, 1.5)}`,
};

/** Places to see and places of worship have the brown sign of a sight. */
export const BROWN: ReadonlySet<SignName> = new Set<SignName>(['temple', 'church', 'mosque', 'gurdwara', 'worship', 'museum', 'monument', 'attraction', 'park', 'zoo', 'aquarium', 'stadium']);

/** A blue sign with a white window, as beside Indian roads for a hospital or a petrol pump ahead, or a brown one for a sight. */
export function signSvg(name: SignName): string {
  const plain = BROWN.has(name) || name === 'parking' || name === 'airport';
  return '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6" fill="#fff"/>'
    + `<rect x="1.500" y="1.500" width="29" height="29" rx="5" fill="${BROWN.has(name) ? EARTH : '#1B5FAA'}"/>${plain ? '' : '<rect x="5" y="5" width="22" height="22" rx="1.500" fill="#fff"/>'}${SYMBOL[name]}</svg>`;
}
export const facilitySvg = (kind: NearbyKind) => signSvg(kind);
