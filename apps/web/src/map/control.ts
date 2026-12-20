import type { BaseStyle, Incident, LatLng, NearbyKind, NearbyPlace, Overlay, ProviderCapabilities, RaisedPart, Route, VehicleKind, VehiclePosition } from '@evro/core';

/** What the map should show. Adapters draw this; they decide nothing. */
export interface Scene {
  dark: boolean;
  base: BaseStyle;
  /** Raised roads, buildings, hills and a tilted camera. */
  threeD: boolean;
  overlays: Record<Overlay, boolean>;
  capabilities: ProviderCapabilities;
  /** `raised` are the parts of a route on flyovers, bridges and their ramps. */
  routes: { route: Route; selected: boolean; usable: boolean; position: number; raised: RaisedPart[] }[];
  /** Tiles of speed limits that have arrived so far. */
  limits: number;
  /** The heights of some roads are known, so raised roads can be drawn as such. */
  hasLevels: boolean;
  /** What the user drives. */
  vehicle: VehicleKind;
  /** How much of the selected route is behind the vehicle. */
  passedM: number;
  origin: LatLng | null;
  destination: LatLng | null;
  /** Places on the way, numbered from 1. */
  stops: { id: string; location: LatLng; done: boolean; number: number }[];
  /** Places of one kind to choose from. */
  nearby: { kind: NearbyKind; places: NearbyPlace[]; focusedId: string | null } | null;
  incidents: Incident[];
  focusedIncidentId: string | null;
  draft: LatLng | null;
  /** Where a recorded ride was held up. */
  heldUpAt: LatLng | null;
  me: { location: LatLng; headingDeg: number; accuracyM: number; driving: boolean; simulated: boolean } | null;
  others: VehiclePosition[];
  /** Time between position updates, so movement can be smoothed over it. */
  stepMs: number;
  picking: boolean;
}

export type DragTarget = 'origin' | 'destination' | 'draft' | `via:${string}`;

/** A place whose sign on the map was tapped. */
export interface TappedPlace { name: string; label: string; location: LatLng }

export interface MapEvents {
  onClick(p: LatLng, at: { x: number; y: number }, place?: TappedPlace): void;
  onRouteClick(id: string): void;
  onMarkerMoved(which: DragTarget, p: LatLng): void;
  onIncidentClick(id: string): void;
  onNearbyClick(id: string): void;
  /** The person moved the map by hand. */
  onUserMove(): void;
  onProblem(message: string): void;
}

/** Implement this to add another map provider. */
export interface MapAdapter {
  update(scene: Scene): void;
  fit(points: LatLng[]): void;
  focus(p: LatLng, zoom: number): void;
  follow(p: LatLng, headingDeg: number, stepMs: number): void;
  zoom(by: number): void;
  northUp(): void;
  center(): LatLng;
  destroy(): void;
}

/** The map on screen, if any. Commands use it for camera moves only. */
export const mapControl: { current: MapAdapter | null } = { current: null };

/** Space covered by panels, so routes are never hidden behind them. */
export function viewPadding(): { top: number; right: number; bottom: number; left: number } {
  const phone = matchMedia('(max-width: 820px)').matches;
  if (!phone) return { top: 90, right: 90, bottom: 90, left: (document.querySelector('.panel')?.getBoundingClientRect().right ?? 0) + 60 };
  const sheet = document.querySelector('.sheet')?.getBoundingClientRect();
  const covered = sheet ? Math.max(0, innerHeight - sheet.top) : 0;
  return { top: 110, right: 64, bottom: Math.min(covered + 30, innerHeight * 0.6), left: 40 };
}

/**
 * How far below the middle of the map the vehicle sits, in pixels. Low, to show
 * more road ahead, but always above the trip bar and the sheet.
 */
export function vehicleOffset(height: number): number {
  const tops = [...document.querySelectorAll('.sheet, .trip')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top);
  const free = Math.min(height, ...tops);
  return Math.max(height * 0.28, Math.min(height * 0.7, free - 75)) - height / 2;
}
