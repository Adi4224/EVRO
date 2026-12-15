import type { Language, LatLng, NearbyKind, NearbyPlace, Place, PlaceSuggestion, ProviderCapabilities, ProviderId, Route, VehicleKind, Via } from '@evro/core';

export interface RouteRequest {
  origin: LatLng;
  destination: LatLng;
  /** Places to pass on the way, in order. */
  via: Via[];
  /** Only the best route, for a first answer while the others are still being worked out. */
  quick: boolean;
  /** Direction of travel, so a moving vehicle is not told to turn round. */
  headingDeg: number | null;
  language: Language;
  /** Its size and weight decide which roads it may use. */
  vehicle: VehicleKind;
  /** Closed areas as rings of points. */
  avoid: LatLng[][];
  /** Ask for traffic levels along the line. Costs more with Google. */
  trafficDetail: boolean;
}

/** Replace this to try another routing engine or your own road network. */
export interface RoutingProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  computeRoutes(request: RouteRequest): Promise<Route[]>;
  /** Driving time and distance from one place to several. Null where there is no road. */
  drivingTimes(from: LatLng, to: LatLng[], vehicle: VehicleKind): Promise<({ seconds: number; meters: number } | null)[]>;
  /** The nearest point on a road for cars. Null if there is none close by, or if the service cannot tell. */
  nearestRoad?(location: LatLng): Promise<LatLng | null>;
  /** The junctions at both ends of the stretch of road a vehicle is on. */
  junctions?(location: LatLng): Promise<LatLng[]>;
}

export interface PlacesProvider {
  search(query: string, near: LatLng | null, language: Language, session: string | null): Promise<PlaceSuggestion[]>;
  /** Looks up the location of a suggestion that came without one. */
  locate(id: string, session: string | null): Promise<LatLng>;
  describe(location: LatLng, language: Language): Promise<Place | null>;
  nearby(kind: NearbyKind, near: LatLng, language: Language, vehicle: VehicleKind): Promise<Omit<NearbyPlace, 'driveSeconds' | 'driveMeters'>[]>;
  /** Names of places around here that sound like words in this text. Empty while unknown. */
  namesLike(text: string, near: LatLng): string[];
}

const SPECIALIST = /\b(eye|\w*vision|netra\w*|nethra\w*|ophthalm\w*|dental|dentist|dento|skin|derma\w*|diabet\w*|homo?eo\w*|ayurved\w*|vaidya\w*|unani|veterinary|animal|pet|physio\w*|fertility|ivf|cosmetic|plastic surgery|hair|laser|de-?addiction|rehab\w*|maternity|mother|child\w*|women\w*|diagnostic\w*|scans?|scanning|x-?ray|lab|labs|laborator\w*|blood bank|pharmac\w*|medicals)\b/i;

const ONE_FIELD_ONLY = /\b(eye|netra\w*|dental|dentist|skin|veterinary|animal)\b/i;
/** "Maternity and Multi Speciality" treats everyone, but "Multi Speciality Dental" does not. */
export const looksSpecialist = (name: string) => SPECIALIST.test(name) && (ONE_FIELD_ONLY.test(name) || !/\b(multi|general)\b|multi-?special/i.test(name));
