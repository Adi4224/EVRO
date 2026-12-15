import type { ManeuverKind, RoutePreference } from './types.ts';

export type Language = 'en-IN' | 'hi-IN';
export const LANGUAGES: Record<Language, string> = { 'en-IN': 'English', 'hi-IN': 'हिन्दी (Hindi)' };

/** Rounds the way road signs and drivers do. */
function roundedMeters(m: number): number {
  if (m < 50) return Math.max(0, Math.round(m / 10) * 10);
  if (m < 300) return Math.round(m / 50) * 50;
  return Math.round(m / 100) * 100;
}

export function distanceParts(m: number): { value: string; unit: 'm' | 'km' } {
  const r = roundedMeters(m);
  if (r < 1000) return { value: String(r), unit: 'm' };
  const km = m / 1000;
  return { value: km < 10 ? km.toFixed(1) : String(Math.round(km)), unit: 'km' };
}

export function formatDistance(m: number): string {
  const { value, unit } = distanceParts(m);
  return `${value} ${unit}`;
}

export function formatDuration(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

export function formatClock(at: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone }).format(at);
}

export function formatAge(iso: string, now = Date.now()): string {
  const min = Math.round((now - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

export function spokenDistance(m: number, language: Language): string {
  const { value, unit } = distanceParts(m);
  if (language === 'hi-IN') return unit === 'm' ? `${value} मीटर` : `${value} किलोमीटर`;
  if (unit === 'm') return `${value} metres`;
  return value === '1.0' ? '1 kilometre' : `${value.replace(/\.0$/, '')} kilometres`;
}

/** "In 500 metres, turn left onto Station Road." */
export function spokenAhead(m: number, instruction: string, kind: ManeuverKind, language: Language): string {
  const distance = spokenDistance(m, language);
  if (kind === 'arrive') return language === 'hi-IN' ? `${distance} आगे आपकी मंज़िल है।` : `You will arrive in ${distance}.`;
  if (kind === 'stop') return language === 'hi-IN' ? `${distance} आगे ${instruction} है।` : `In ${distance}, you will reach ${instruction}.`;
  if (language === 'hi-IN') return `${distance} आगे, ${instruction}`;
  return `In ${distance}, ${instruction.charAt(0).toLowerCase()}${instruction.slice(1)}`;
}

export function spokenContinue(m: number, language: Language): string {
  return language === 'hi-IN'
    ? `${spokenDistance(m, language)} तक सीधे चलते रहें।`
    : `Continue for ${spokenDistance(m, language)}.`;
}

export const LEVEL_LABEL = { up: 'Take the flyover', below: 'Stay below the flyover' } as const;

export function spokenLevel(kind: keyof typeof LEVEL_LABEL, language: Language): string {
  if (language === 'hi-IN') return kind === 'up' ? 'फ्लाईओवर पर चढ़ें।' : 'फ्लाईओवर के नीचे रहें।';
  return kind === 'up' ? 'Take the flyover.' : 'Stay on the road below the flyover.';
}

export const PREFERENCE_LABEL: Record<RoutePreference, string> = {
  fastest: 'Fastest',
  shortest: 'Shortest',
  least_congested: 'Least congested',
  most_reliable: 'Most reliable',
  emergency_priority: 'Emergency priority',
};

export const MANEUVER_LABEL: Record<ManeuverKind, string> = {
  depart: 'Start', arrive: 'Arrive', stop: 'Stop', straight: 'Continue straight',
  slight_right: 'Bear right', right: 'Turn right', sharp_right: 'Sharp right', uturn_right: 'Make a U-turn',
  slight_left: 'Bear left', left: 'Turn left', sharp_left: 'Sharp left', uturn_left: 'Make a U-turn',
  ramp_right: 'Take the ramp on the right', ramp_left: 'Take the ramp on the left',
  merge: 'Merge', roundabout: 'Enter the roundabout', ferry: 'Take the ferry',
};
