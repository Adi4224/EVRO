import './services/assistant.ts';
import { connectAccount } from './services/account.ts';
import { api } from './services/api.ts';
import { connectLiveUpdates } from './services/incidents.ts';
import { resumeIfAllowed } from './services/location.ts';
import { native } from './services/native.ts';
import { keepTrip } from './services/resume.ts';
import { recordRides } from './services/rides.ts';
import { get, set, type AppConfig } from './state.ts';

let connected = false;

/** The phone app also opens without a connection, for example in a car park, and has to record from there. */
const LAST = 'evro.config';
async function loadConfig(): Promise<AppConfig> {
  try {
    const config = await api.config();
    if (native) localStorage.setItem(LAST, JSON.stringify(config));
    return config;
  } catch (error) {
    const last = native && localStorage.getItem(LAST);
    if (!last) throw error;
    return JSON.parse(last) as AppConfig;
  }
}

/** Loads the configuration, then connects live updates once. */
export async function start(): Promise<void> {
  set({ startupError: null });
  try {
    set({ config: await loadConfig() });
  } catch (error) {
    set({ startupError: (error as Error).message });
    return;
  }
  if (connected) return;
  connected = true;
  connectLiveUpdates();
  keepTrip();
  void connectAccount();
  recordRides();
  // Uses GPS only if it was allowed before. A first visit never opens with a prompt.
  if (!get().gps.fix) await resumeIfAllowed();
}
