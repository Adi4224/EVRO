import { isRoadblock, type Incident, type LatLng, type VehiclePosition } from '@evro/core';
import { currentIncidents, get, notify, rankedRoutes, set, type AppConfig, type ReportDraft } from '../state.ts';
import { api, ApiError } from './api.ts';
import type { NewReport } from './kept.ts';
import { incidentChanged } from './navigation.ts';
import { calculateRoutes } from './routing.ts';

/** Reported incidents: live updates, reporting, clearing, and an outbox for lost connections. */

const OUTBOX = 'evro.outbox';

const readOutbox = (): NewReport[] => {
  try { return JSON.parse(localStorage.getItem(OUTBOX) ?? '[]') as NewReport[]; } catch { return []; }
};
const writeOutbox = (items: NewReport[]) => {
  localStorage.setItem(OUTBOX, JSON.stringify(items));
  set({ waitingReports: items.length });
};

function upsert(incident: Incident): void {
  const before = get().incidents.find((i) => i.id === incident.id);
  set((s) => ({ incidents: [incident, ...s.incidents.filter((i) => i.id !== incident.id)] }));
  if (before && JSON.stringify(before) === JSON.stringify(incident)) return;
  if (!currentIncidents(get()).includes(incident)) return;
  incidentChanged(incident);

  // While planning, a new or lifted roadblock changes which routes exist.
  const closureChanged = isRoadblock(incident) !== (before ? isRoadblock(before) : false);
  const s = get();
  if (closureChanged && !s.nav && s.routeStatus === 'ready') {
    const onRoute = rankedRoutes(s).some((r) => r.closures.some((c) => c.incident.id === incident.id));
    if (onRoute || !isRoadblock(incident)) {
      void calculateRoutes().then(() => notify(isRoadblock(incident) ? 'Routes updated to go around the roadblock.' : 'Routes updated because the road is open again.')).catch(() => undefined);
    }
  }
}

export async function refreshIncidents(): Promise<void> {
  const incidents = await api.incidents();
  set({ incidents });
}

export function connectLiveUpdates(): void {
  if (get().config?.hosted) {
    // Nobody else's reports arrive here, so only the connection itself is watched.
    for (const type of ['online', 'offline']) addEventListener(type, () => set({ online: navigator.onLine }));
    void refreshIncidents().catch(() => undefined);
    return;
  }
  const source = new EventSource('/api/events');
  source.addEventListener('ready', () => {
    set({ online: true });
    // Anything that happened while disconnected is picked up here.
    void refreshIncidents().catch(() => undefined);
    void sendWaitingReports();
  });
  source.addEventListener('ai', (e) => {
    const ai = JSON.parse((e as MessageEvent<string>).data) as AppConfig['ai'];
    set((s) => (s.config ? { config: { ...s.config, ai } } : {}));
  });
  source.addEventListener('incident', (e) => upsert(JSON.parse((e as MessageEvent<string>).data) as Incident));
  source.addEventListener('vehicle', (e) => {
    const v = JSON.parse((e as MessageEvent<string>).data) as VehiclePosition;
    set((s) => ({ vehicles: [...s.vehicles.filter((x) => x.vehicleId !== v.vehicleId), v] }));
  });
  source.addEventListener('vehicle_gone', (e) => {
    const { vehicleId } = JSON.parse((e as MessageEvent<string>).data) as { vehicleId: string };
    set((s) => ({ vehicles: s.vehicles.filter((v) => v.vehicleId !== vehicleId) }));
  });
  // The browser reconnects by itself.
  source.onerror = () => set({ online: false });
  addEventListener('online', () => void sendWaitingReports());
  // A position that stopped updating is no longer live.
  setInterval(() => {
    const fresh = get().vehicles.filter((v) => Date.now() - Date.parse(v.at) < 60_000);
    if (fresh.length !== get().vehicles.length) set({ vehicles: fresh });
  }, 10_000);
  set({ waitingReports: readOutbox().length });
}

/** Sends a report, which takes effect at once. Returns null if it is waiting for a connection. */
export async function reportIncident(draft: ReportDraft & { location: LatLng; onRoad?: boolean }): Promise<Incident | null> {
  const body: NewReport = {
    id: crypto.randomUUID(), category: draft.category, severity: draft.severity, description: draft.description.trim() || null,
    location: draft.location, observedAt: new Date().toISOString(), simulated: get().practice, blocksRoad: draft.blocksRoad, onRoad: draft.onRoad ?? false,
  };
  try {
    const incident = await api.report(body);
    upsert(incident);
    return incident;
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'offline') throw error;
    writeOutbox([...readOutbox(), body]);
    return null;
  }
}

async function sendWaitingReports(): Promise<void> {
  for (const item of readOutbox()) {
    try {
      upsert(await api.report(item));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'offline') return;
      notify('A saved report was refused by the server and has been removed.', 'problem');
    }
    writeOutbox(readOutbox().filter((x) => x.id !== item.id));
  }
}

/** Opens or closes the road at an incident, or marks it as over. */
export async function changeIncident(incident: Incident, to: 'blocked' | 'open' | 'cleared'): Promise<void> {
  upsert(await api.changeIncident(incident.id, to));
}
