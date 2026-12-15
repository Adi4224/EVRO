import type { VehicleKind } from './types.ts';

/**
 * What the user drives. The sizes are typical ones, and routes keep to the
 * height, width and weight limits that the map knows for them. Change them here
 * to match your own vehicles.
 */
export interface VehicleProfile {
  label: string;
  /** May rank routes by emergency priority. */
  emergency: boolean;
  wheels: 2 | 4 | 6;
  heightM: number;
  widthM: number;
  lengthM: number;
  weightT: number;
}

export const VEHICLES: Record<VehicleKind, VehicleProfile> = {
  ambulance: { label: 'Ambulance', emergency: true, wheels: 4, heightM: 2.6, widthM: 2.1, lengthM: 5.9, weightT: 3.5 },
  fire_truck: { label: 'Fire truck', emergency: true, wheels: 6, heightM: 3.2, widthM: 2.5, lengthM: 7.5, weightT: 16 },
  police: { label: 'Police truck', emergency: true, wheels: 4, heightM: 2, widthM: 1.8, lengthM: 5.1, weightT: 2.5 },
  car: { label: 'Car', emergency: false, wheels: 4, heightM: 1.5, widthM: 1.7, lengthM: 4, weightT: 1.2 },
  bike: { label: 'Bike', emergency: false, wheels: 2, heightM: 1.2, widthM: 0.8, lengthM: 2, weightT: 0.2 },
};

const WORDS: [VehicleKind, string][] = [
  ['ambulance', 'ambulance'],
  ['fire_truck', 'fire ?(?:truck|engine|tender|vehicle)'],
  ['police', 'police(?: ?(?:truck|car|van|jeep|vehicle))?'],
  ['bike', '(?:motor ?)?bike|motor ?cycle|two[- ]wheeler|(?:tvs )?ronin(?: 225)?'],
  ['car', '(?:normal |regular |ordinary )?car'],
];

/** "Switch to the bike", "I'm driving the fire truck". Null when a sentence is about something else. */
export function vehicleIn(text: string): VehicleKind | null {
  const t = text.toLowerCase().trim();
  for (const [kind, words] of WORDS) {
    const named = `(?:(?:a|an|the|my|our) )?(?:${words})(?: (?:mode|profile))?(?: now)?$`;
    if (new RegExp(`^(?:switch|change|set)(?: (?:the|my))?(?: (?:vehicle|profile|mode))?(?: (?:to|into))? ${named}`).test(t)
      || new RegExp(`^(?:use|drive|ride|choose|select|pick) ${named}`).test(t)
      || new RegExp(`^(?:i'?m|i am|we'?re|we are) (?:now )?(?:driving|riding|using|in|on) ${named}`).test(t)
      || new RegExp(`^(?:${words}) (?:mode|profile)$`).test(t)) return kind;
  }
  return null;
}
