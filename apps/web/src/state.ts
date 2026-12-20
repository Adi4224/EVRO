import { create } from 'zustand';
import {
  rankRoutes, scoreRoute, VEHICLE_KINDS, VEHICLES,
  type BaseStyle, type Command, type GpsFix, type Incident, type IncidentCategory, type Language, type Limit, type LatLng,
  type MapProfile, type NavProgress, type NearbyKind, type NearbyPlace, type Overlay, type PlaceSuggestion, type ProviderCapabilities, type Route, type RoutePreference,
  type ScoredRoute, type Severity, type RiderAnswer, type SlowSpot, type VehicleKind, type VehiclePosition,
} from '@evro/core';
import type { PhoneAllows } from './services/native.ts';

export interface AppConfig {
  profile: MapProfile;
  capabilities: ProviderCapabilities;
  google: { browserKey: string; mapId: string } | null;
  /** The language model and speech recognition, which may still be starting. */
  ai: { assistant: AiState; speech: AiState };
  /** On a web host. Reports then stay in this browser, and trips are not recorded. */
  hosted: boolean;
  /** Where people sign in and rides are sent. Null where none is set up. */
  account: { url: string; key: string } | null;
}
export type AiState = 'off' | 'starting' | 'ready' | 'failed';

export interface Stop {
  name: string;
  detail: string;
  location: LatLng;
  kind: 'place' | 'gps' | 'pin';
  googlePlaceId?: string;
  /** A town or neighbourhood, passed through instead of stopped at. */
  area?: boolean;
}

/** A place to pass between the start and the destination. */
export interface ViaStop extends Stop { id: string; done: boolean }

export type ThemeChoice = 'light' | 'dark' | 'system';
export type Tab = 'route' | 'incidents' | 'assistant';
export type PickTarget = 'origin' | 'destination' | 'via' | 'incident';

export interface ReportDraft {
  category: IncidentCategory;
  severity: Severity;
  description: string;
  location: LatLng | null;
  /** Nothing can get past, so routes must avoid it. */
  blocksRoad: boolean;
}

export interface Suggestion {
  reason: 'closure' | 'faster' | 'asked' | 'off_route';
  title: string;
  detail: string;
  /** Routes to choose from, best first. Empty when none was found. */
  options: { route: Route; differenceS: number }[];
}

export interface ChatMessage {
  id: number;
  from: 'user' | 'app';
  text: string;
  choices?: PlaceSuggestion[];
  nearby?: { kind: NearbyKind; places: NearbyPlace[] };
  canUndo?: boolean;
}

export interface NavState {
  sessionId: string;
  route: Route;
  /** The route chosen when the trip began, for "go back to the original route". */
  original: Route;
  progress: NavProgress | null;
  startedAt: number;
  simulated: boolean;
  speedFactor: number;
  following: boolean;
  suggestion: Suggestion | null;
  arrived: boolean;
}

/** A recorded ride, without its positions. */
export interface RideSummary {
  id: string;
  vehicle: VehicleKind;
  startedAt: number;
  endedAt: number;
  distanceM: number;
  /** Null until the roads under it have been looked up. */
  slow: SlowSpot[] | null;
  /** What the rider said about them. */
  answers: RiderAnswer[];
  /** It is in the team's database. */
  sent: boolean;
  /** Recorded on another device. */
  elsewhere?: boolean;
}

export type GpsStatus = 'off' | 'asking' | 'ok' | 'weak' | 'denied' | 'unavailable' | 'insecure';

export interface State {
  config: AppConfig | null;
  startupError: string | null;
  online: boolean;

  theme: ThemeChoice;
  dark: boolean;
  /** Positions and reports are simulated and kept apart from real ones. */
  practice: boolean;
  language: Language;
  vehicle: VehicleKind;

  origin: Stop | null;
  /** Places to pass on the way, in order. */
  via: ViaStop[];
  destination: Stop | null;
  routes: Route[];
  /** The first route is shown while others are still being worked out. */
  moreRoutesComing: boolean;
  routeStatus: 'idle' | 'loading' | 'ready' | 'error';
  routeError: string | null;
  closuresAvoided: number;
  closuresUnavoidable: boolean;
  preference: RoutePreference;
  selectedId: string | null;
  /** The route first recommended, for "return to the original route". */
  originalId: string | null;

  base: BaseStyle;
  /** Raised roads, buildings, hills and a tilted camera. */
  threeD: boolean;
  /** How many map tiles have the heights of their roads worked out. Grows as they arrive. */
  levels: number;
  /** How many tiles of speed limits have arrived. Grows as they do. */
  limits: number;
  /** Null while nothing moves. `kmh` is null when the device cannot tell. */
  speed: { kmh: number | null; limit: Limit | null; over: boolean } | null;
  overlays: Record<Overlay, boolean>;

  incidents: Incident[];
  /** Reports waiting for a connection. */
  waitingReports: number;
  vehicles: VehiclePosition[];

  gps: { status: GpsStatus; fix: GpsFix | null; message: string | null };
  nav: NavState | null;

  /** Who is signed in. */
  person: { id: string; email: string } | null;
  /** Record every ride without being asked. */
  recordRides: boolean;
  rides: { recordingSince: number | null; list: RideSummary[]; problem: string | null };
  /** Where a recorded ride was held up, while EVRO asks what it was. */
  heldUpAt: LatLng | null;
  /** What the phone app may do in the background. Null in a browser. */
  phoneAllows: PhoneAllows | null;

  tab: Tab;
  pick: PickTarget | null;
  /** The stop that the next tap on the map moves. Null adds a new one. */
  pickStop: string | null;
  /** Places of one kind around the vehicle or the start, shown in the panel and on the map. */
  nearby: { kind: NearbyKind; status: 'loading' | 'ready' | 'error'; message: string | null; places: NearbyPlace[]; focusedId: string | null } | null;
  draft: ReportDraft | null;
  focusedIncidentId: string | null;
  layersOpen: boolean;
  /** How much of the phone screen the panel covers. */
  sheet: 'low' | 'mid' | 'high';

  chat: ChatMessage[];
  thinking: boolean;
  confirm: { command: Command; question: string; yes: string } | null;
  lastMentionedRoute: number | null;

  voice: {
    listening: boolean;
    /** Recording is over and the words are being worked out. */
    working: boolean;
    /** Loudness from 0 to 1. */
    level: number;
    speaking: boolean; heard: string; muted: boolean; message: string | null;
    /** The chosen microphone, or null for the one the device uses by default. */
    microphone: string | null;
    microphones: { id: string; name: string }[];
  };
  notice: { id: number; text: string; tone: 'info' | 'problem'; canUndo: boolean } | null;
}

const saved = {
  get<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    try {
      const v = localStorage.getItem(`evro.${key}`) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    } catch { return fallback; }
  },
  text(key: string): string | null {
    try { return localStorage.getItem(`evro.${key}`) || null; } catch { return null; }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(`evro.${key}`, value); } catch { /* Private browsing: the choice lasts until the page closes. */ }
  },
};

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const theme = saved.get<ThemeChoice>('theme', ['light', 'dark', 'system'], 'system');

export const useApp = create<State>()(() => ({
  config: null,
  startupError: null,
  online: navigator.onLine,
  theme,
  dark: theme === 'dark' || (theme === 'system' && systemDark.matches),
  practice: saved.get('practice', ['on', 'off'], 'off') === 'on',
  language: saved.get<Language>('language', ['en-IN', 'hi-IN'], 'en-IN'),
  vehicle: saved.get<VehicleKind>('vehicle', VEHICLE_KINDS, 'ambulance'),
  person: null,
  recordRides: saved.get('recordRides', ['on', 'off'], 'on') === 'on',
  rides: { recordingSince: null, list: [], problem: null },
  heldUpAt: null,
  phoneAllows: null,
  origin: null,
  via: [],
  destination: null,
  routes: [],
  moreRoutesComing: false,
  routeStatus: 'idle',
  routeError: null,
  closuresAvoided: 0,
  closuresUnavoidable: false,
  preference: 'fastest',
  selectedId: null,
  originalId: null,
  base: 'roadmap',
  threeD: saved.get('threeD', ['on', 'off'], 'on') === 'on',
  levels: 0,
  limits: 0,
  speed: null,
  overlays: { places: true, speed_limits: true, traffic: true, transit: false, bicycle: false, incidents: true, closures: true, vehicles: true },
  incidents: [],
  waitingReports: 0,
  vehicles: [],
  gps: { status: 'off', fix: null, message: null },
  nav: null,
  tab: 'route',
  pick: null,
  pickStop: null,
  nearby: null,
  draft: null,
  focusedIncidentId: null,
  layersOpen: false,
  sheet: 'mid',
  chat: [],
  thinking: false,
  confirm: null,
  lastMentionedRoute: null,
  voice: {
    listening: false, working: false, level: 0, speaking: false, heard: '', muted: saved.get('muted', ['on', 'off'], 'off') === 'on', message: null,
    microphone: saved.text('microphone'), microphones: [],
  },
  notice: null,
}));

export const get = useApp.getState;
export const set = useApp.setState;

// ---------------------------------------------------------------- Small updates used in many places

export function setTheme(choice: ThemeChoice): void {
  const dark = choice === 'dark' || (choice === 'system' && systemDark.matches);
  saved.set('theme', choice);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  set({ theme: choice, dark });
}
systemDark.addEventListener('change', () => { if (get().theme === 'system') setTheme('system'); });

export function setThreeD(threeD: boolean): void {
  saved.set('threeD', threeD ? 'on' : 'off');
  set({ threeD });
}

export function saveVehicle(vehicle: VehicleKind): void {
  saved.set('vehicle', vehicle);
  // Only emergency vehicles can rank routes this way.
  set((s) => ({ vehicle, ...(!VEHICLES[vehicle].emergency && s.preference === 'emergency_priority' && { preference: 'fastest' as const }) }));
}

export function setPractice(practice: boolean): void {
  saved.set('practice', practice ? 'on' : 'off');
  set({ practice });
}

export function setRecordRides(recordRides: boolean): void {
  saved.set('recordRides', recordRides ? 'on' : 'off');
  set({ recordRides });
}

export const saveMicrophone = (id: string | null) => saved.set('microphone', id ?? '');

export function setLanguage(language: Language): void {
  saved.set('language', language);
  set({ language });
}

export function setMuted(muted: boolean): void {
  saved.set('muted', muted ? 'on' : 'off');
  set((s) => ({ voice: { ...s.voice, muted } }));
}

let nextId = 1;
export const newId = () => nextId++;

export function notify(text: string, tone: 'info' | 'problem' = 'info', canUndo = false): void {
  const id = newId();
  set({ notice: { id, text, tone, canUndo } });
  setTimeout(() => { if (get().notice?.id === id) set({ notice: null }); }, tone === 'problem' || canUndo ? 9000 : 5000);
}

// ---------------------------------------------------------------- Derived values

/** Practice incidents exist only in practice mode, and real ones always count. */
export const visibleIncidents = memo((incidents: Incident[], practice: boolean) =>
  incidents.filter((i) => practice || !i.isSimulated));

const ranked = memo((routes: Route[], incidents: Incident[], preference: RoutePreference): ScoredRoute[] => {
  const settings = { sirenDelayFactor: 1, now: Date.now() };
  return rankRoutes(routes.map((r) => scoreRoute(r, incidents, settings)), preference);
});

export const currentIncidents = (s: State) => visibleIncidents(s.incidents, s.practice);
export const rankedRoutes = (s: State) => ranked(s.routes, currentIncidents(s), s.preference);
export const selectedRoute = (s: State) => rankedRoutes(s).find((r) => r.route.id === s.selectedId) ?? null;

/** Remembers the last answer, so unchanged inputs give the same object and React can skip work. */
function memo<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args) => {
    if (!last || args.some((a, i) => a !== last!.args[i])) last = { args, result: fn(...args) };
    return last.result;
  };
}
