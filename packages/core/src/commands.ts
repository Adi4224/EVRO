import { z } from 'zod';
import { NEARBY_KINDS } from './nearby.ts';
import { INCIDENT_CATEGORIES, SEVERITIES, VEHICLE_KINDS } from './types.ts';

/**
 * Everything the app can do, whoever asks: a button, a voice command or the
 * assistant. The assistant's tools are generated from this list, so it cannot
 * request anything that is not here.
 */

export const BASE_STYLES = ['roadmap', 'satellite', 'hybrid', 'terrain'] as const;
export type BaseStyle = (typeof BASE_STYLES)[number];
export const OVERLAYS = ['places', 'speed_limits', 'traffic', 'transit', 'bicycle', 'incidents', 'closures', 'vehicles'] as const;
export type Overlay = (typeof OVERLAYS)[number];

export const MAX_STOPS = 8;
const place = z.string().trim().min(1).max(200);
const coordinates = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const where = {
  query: z.string().trim().min(1).max(200).optional()
    .describe('Address, landmark, place name, or "lat, lng". Omit it when useCurrentLocation is true.'),
  useCurrentLocation: z.boolean().optional().describe('Use the current GPS position'),
  coordinates: coordinates.optional(),
};

export const commandSchemas = {
  searchLocation: z.object({ query: z.string().trim().min(1).max(200) })
    .describe('Show where a place is. Only for questions like "where is X". Never use it before another command: those find places themselves'),
  planTrip: z.object({
    destination: place.describe('Where the trip ends. A name ("Yarada Beach"), or a kind of place ("beach", "petrol pump")'),
    stops: z.array(place).max(MAX_STOPS).optional().describe('Places to pass on the way, in the order the user said them'),
    from: place.optional().describe('Only if the user named a starting place. Omit it to start from where they are'),
  }).describe('Plan a trip to a new destination, with any places to go through. Replaces the stops chosen before. Works during navigation too'),
  addStops: z.object({
    places: z.array(place).min(1).max(MAX_STOPS),
    position: z.enum(['first', 'last']).optional().describe('"first" to go there before the other stops. Omit it to use the shortest order'),
  }).describe('Add places to pass on the way and keep the destination'),
  removeStop: z.object({ place: place.describe('Name of the stop, or "all"') })
    .describe('Drop one stop, or all of them, and keep the destination'),
  setOrigin: z.object(where).describe('Set the starting point'),
  setDestination: z.object(where).describe('Change only the destination and keep the stops'),
  swapEnds: z.object({}).describe('Swap the start and the destination'),
  clearRoute: z.object({}).describe('Clear the start, the destination and all routes'),
  getCurrentLocation: z.object({}).describe('Find and show the current GPS position'),
  calculateRoutes: z.object({}).describe('Calculate routes between the chosen start and destination'),
  recalculateRoute: z.object({}).describe('Calculate fresh routes from the current position'),
  selectRoute: z.object({
    option: z.union([z.number().int().min(1).max(9), z.enum(['recommended', 'next', 'original', 'fastest', 'shortest'])]).optional()
      .describe('Position in the displayed list starting at 1, or: next = the other route, original = the route first chosen'),
    via: z.string().trim().min(1).max(100).optional().describe('Choose the route that uses this road, such as "NH 16"'),
  }).describe('Take another route to the same destination. During navigation this changes the route from the current position at once'),
  setPreference: z.object({
    preference: z.enum(['fastest', 'shortest', 'least_congested', 'most_reliable', 'emergency_priority']),
  }).describe('Change how routes are ranked'),
  compareRoutes: z.object({}).describe('Compare the calculated routes'),
  getRouteInformation: z.object({}).describe('Distance, time and arrival for the selected route'),
  getSpeed: z.object({}).describe('How fast the vehicle is going, and the speed limit of the road it is on'),
  getTrafficInformation: z.object({}).describe('Known delays and reported incidents on the selected route'),
  findNearby: z.object({
    kind: z.enum(NEARBY_KINDS).describe('police = police station, fuel = petrol pump, mechanic = repair shop, tyres = tyre or puncture shop'),
    goToNearest: z.boolean().optional().describe('True only if the user wants to go to the nearest one'),
  }).describe('Find the nearest hospitals, police stations, petrol pumps and so on, ordered by driving time'),
  setVehicle: z.object({ vehicle: z.enum(VEHICLE_KINDS) }).describe('Change the vehicle the user drives. Routes then suit that vehicle'),
  listIncidents: z.object({ onlyRoadblocks: z.boolean().optional() }).describe('List open reported incidents'),
  reportIncident: z.object({
    category: z.enum(INCIDENT_CATEGORIES),
    severity: z.enum(SEVERITIES).optional(),
    description: z.string().trim().max(1000).optional(),
    blocksRoad: z.boolean().optional().describe('True if nothing can get past. Routes then avoid it'),
    aheadM: z.number().min(0).max(20_000).optional().describe('How far ahead on the route it is, in metres, if the user said so'),
    coordinates: coordinates.optional().describe('Omit to use the road just ahead, or the current position'),
  }).describe('Report something on the road. If it blocks the road, the app offers other routes by itself'),
  clearIncident: z.object({}).describe('The roadblock or incident reported last is gone, so the road is open again'),
  setBaseStyle: z.object({ style: z.enum(BASE_STYLES) }).describe('Change the base map'),
  setMapLayer: z.object({ layer: z.enum(OVERLAYS), visible: z.boolean() }).describe('Show or hide a map layer. places = restaurants, petrol pumps, schools, temples and other icons'),
  setTheme: z.object({ theme: z.enum(['light', 'dark', 'system']) }).describe('Change the colour theme'),
  zoomMap: z.object({ direction: z.enum(['in', 'out']) }).describe('Zoom the map'),
  showRouteOverview: z.object({}).describe('Show the whole route on the map'),
  undo: z.object({}).describe('Take back the last change of route, stops or report'),
  startNavigation: z.object({}).describe('Start navigation on the selected route'),
  stopNavigation: z.object({}).describe('Stop navigation'),
} as const;

export type CommandName = keyof typeof commandSchemas;
export type CommandInput<N extends CommandName> = z.infer<(typeof commandSchemas)[N]>;
export type Command = { [N in CommandName]: { name: N; input: CommandInput<N> } }[CommandName];

export function parseCommand(name: string, input: unknown): Command | { error: string } {
  if (!Object.hasOwn(commandSchemas, name)) return { error: `Unknown command: ${name}` };
  const parsed = commandSchemas[name as CommandName].safeParse(input ?? {});
  if (!parsed.success) return { error: parsed.error.issues.map((i) => `${i.path.join('.') || name}: ${i.message}`).join('; ') };
  return { name, input: parsed.data } as Command;
}

/**
 * A model sometimes splits a new trip into its destination and its places on
 * the way. Planned as one trip, a vague name is matched along the whole way.
 */
export function asOneTrip<C extends { name: string; input: unknown }>(calls: C[]): C[] {
  const end = calls.find((c) => c.name === 'setDestination');
  const way = calls.find((c) => c.name === 'addStops');
  const to = end && commandSchemas.setDestination.safeParse(end.input).data?.query;
  const stops = way && commandSchemas.addStops.safeParse(way.input).data?.places;
  if (!to || !stops) return calls;
  return calls.filter((c) => c !== way).map((c) => (c === end ? { ...c, name: 'planTrip', input: { destination: to, stops } } : c));
}

/**
 * Actions that end a running trip, so a person confirms them first. Changes of
 * route, stops and reports happen at once, and "undo" takes them back.
 */
export function needsConfirmation(command: Command, context: { navigating: boolean }): boolean {
  switch (command.name) {
    case 'stopNavigation':
    case 'setOrigin':
    case 'swapEnds':
    case 'clearRoute': return context.navigating;
    case 'planTrip': return context.navigating && command.input.from !== undefined;
    default: return false;
  }
}

/** Tool definitions in the form that LLM providers expect. */
export function commandTools(): { name: CommandName; description: string; parameters: Record<string, unknown> }[] {
  return (Object.keys(commandSchemas) as CommandName[]).map((name) => {
    const { $schema: _unused, description, ...parameters } = z.toJSONSchema(commandSchemas[name]) as Record<string, unknown>;
    return { name, description: String(description ?? ''), parameters };
  });
}
