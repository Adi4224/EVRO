import './services/assistant.ts';
import { api } from './services/api.ts';
import { connectLiveUpdates } from './services/incidents.ts';
import { resumeIfAllowed } from './services/location.ts';
import { keepTrip } from './services/resume.ts';
import { get, set } from './state.ts';

let connected = false;

/** Loads the configuration, then connects live updates once. */
export async function start(): Promise<void> {
  set({ startupError: null });
  try {
    set({ config: await api.config() });
  } catch (error) {
    set({ startupError: (error as Error).message });
    return;
  }
  if (connected) return;
  connected = true;
  connectLiveUpdates();
  keepTrip();
  // Uses GPS only if it was allowed before. A first visit never opens with a prompt.
  if (!get().gps.fix) await resumeIfAllowed();
}
