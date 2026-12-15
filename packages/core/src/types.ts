/** Shared vocabulary. Nothing here knows about a map provider, a browser or a database. */

export interface LatLng {
  lat: number;
  lng: number;
}

export type ProviderId = 'google' | 'valhalla';
export type MapProfile = 'google' | 'open';

/**
 * Where a fact came from and how old it is. The interface shows this, and the
 * voice module uses it to decide what may be spoken.
 */
export interface Provenance {
  source: 'google' | 'openstreetmap' | 'report' | 'device' | 'simulation' | 'app';
  /** When the underlying fact was true, as far as we know. ISO 8601. */
  asOf: string;
  freshness: 'live' | 'cached' | 'typical' | 'simulated';
}

export interface Place {
  id: string;
  name: string;
  detail: string;
  location: LatLng;
  /** Google place ID. May be stored; Google names and addresses may not. */
  googlePlaceId?: string;
  /** A town, village or neighbourhood. A route passes through it instead of stopping at one point. */
  area?: boolean;
}

/** A search match. Google gives the location only after the user picks one. */
export interface PlaceSuggestion extends Omit<Place, 'location'> {
  location: LatLng | null;
}

export type ManeuverKind =
  | 'depart' | 'arrive' | 'stop' | 'straight'
  | 'slight_right' | 'right' | 'sharp_right' | 'uturn_right'
  | 'slight_left' | 'left' | 'sharp_left' | 'uturn_left'
  | 'ramp_right' | 'ramp_left' | 'merge' | 'roundabout' | 'ferry';

export interface Maneuver {
  kind: ManeuverKind;
  instruction: string;
  /** Text meant for speech. Null when the provider's terms do not allow speech. */
  spoken: string | null;
  road: string | null;
  roundaboutExit: number | null;
  /** Index into Route.path where the maneuver happens. */
  pathIndex: number;
  /** Distance and time from this maneuver to the next one. */
  distanceM: number;
  durationS: number;
}

export type CongestionLevel = 'normal' | 'slow' | 'jam';

/** A place the route must pass on its way to the destination. */
export interface Via {
  id: string;
  name: string;
  location: LatLng;
  area: boolean;
}

export interface CongestionSpan {
  fromIndex: number;
  toIndex: number;
  level: CongestionLevel;
}

export interface RoadSpan {
  /** Road number if there is one, otherwise its name. */
  name: string;
  distanceM: number;
}

export interface Route {
  id: string;
  provider: ProviderId;
  /** The provider's own order. 0 is its first choice. */
  providerRank: number;
  isShortestOption: boolean;
  path: LatLng[];
  /** Where the path passes each stop on the way, in order. The destination is not one of them. */
  stops: { id: string; pathIndex: number }[];
  distanceM: number;
  /** Expected driving time, including traffic when the provider has it. */
  durationS: number;
  /** Driving time without traffic. Null when there is no live traffic to compare with. */
  freeFlowS: number | null;
  congestion: CongestionSpan[];
  maneuvers: Maneuver[];
  mainRoads: RoadSpan[];
  hasToll: boolean;
  hasFerry: boolean;
  provenance: Provenance;
}

export interface ProviderCapabilities {
  liveTraffic: boolean;
  /** Can be told to route around a closed area. */
  excludeAreas: boolean;
  speakableInstructions: boolean;
  /** Speed limits of roads can be shown. */
  speedLimits: boolean;
  storableRoutes: boolean;
}

export type RoutePreference =
  | 'fastest' | 'shortest' | 'least_congested' | 'most_reliable' | 'emergency_priority';

export const INCIDENT_CATEGORIES = [
  'traffic_congestion', 'road_accident', 'road_closure', 'construction',
  'flooding', 'fallen_object', 'vehicle_obstruction', 'other',
] as const;
export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

export const SEVERITIES = ['low', 'moderate', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export type VerificationStatus = 'unverified' | 'corroborated' | 'verified' | 'rejected';
export type ResolutionStatus = 'active' | 'clearing' | 'resolved' | 'expired';

export interface Incident {
  id: string;
  category: IncidentCategory;
  severity: Severity;
  description: string | null;
  location: LatLng;
  affectedRoad: string | null;
  source: 'manual' | 'authority_feed' | 'internet_api' | 'lora' | 'sensor' | 'simulation';
  isSimulated: boolean;
  verification: VerificationStatus;
  resolution: ResolutionStatus;
  /** The report says that nothing can pass. Routes avoid it at once. */
  blocksRoad: boolean;
  observedAt: string;
  updatedAt: string;
}

export interface GpsFix {
  location: LatLng;
  accuracyM: number;
  headingDeg: number | null;
  speedMps: number | null;
  at: number;
  simulated: boolean;
}

export const VEHICLE_KINDS = ['ambulance', 'fire_truck', 'police', 'car', 'bike'] as const;
export type VehicleKind = (typeof VEHICLE_KINDS)[number];

export interface VehiclePosition {
  vehicleId: string;
  callSign: string;
  kind: VehicleKind;
  location: LatLng;
  headingDeg: number | null;
  speedMps: number | null;
  at: string;
  simulated: boolean;
}
