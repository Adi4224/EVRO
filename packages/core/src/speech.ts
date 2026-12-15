import type { Provenance } from './types.ts';

/**
 * Google Maps Platform terms 3.2.3(a)(iv) bar using its content with
 * text-to-speech. Everything spoken passes through this check.
 */
export function maySpeak(sources: Provenance['source'][]): boolean {
  return !sources.includes('google');
}
