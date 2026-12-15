import { distanceM, isOpen, isRoadblock, REPORT_LASTS_H, type Incident, type IncidentCategory, type LatLng, type Severity } from '@evro/core';

/**
 * Reports kept in this browser. Used on a web host, which stores nothing. The
 * rules are those of the database that the version on your own computer has.
 */

export interface NewReport {
  id: string; category: IncidentCategory; severity: Severity; description: string | null; location: LatLng;
  observedAt: string; simulated: boolean; blocksRoad: boolean;
  /** The place was taken from a route, so it is on a road already. */
  onRoad: boolean;
}
type Kept = Incident & { onRoad: boolean };
type FindRoad = (location: LatLng) => Promise<LatLng | null>;

const KEY = 'evro.reports';
const DAY_MS = 24 * 3600_000;
/** A report may be moved to its road, not across the town. */
const MOVE_M = 100;

let memory: Kept[] | null = null;

function read(): Kept[] {
  if (!memory) {
    try { memory = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Kept[]; } catch { memory = []; }
  }
  const now = Date.now();
  // Old reports must not affect routes for ever.
  memory = memory
    .map((r) => (isOpen(r) && Date.parse(r.observedAt) + REPORT_LASTS_H[r.category] * 3600_000 < now ? { ...r, resolution: 'expired' as const } : r))
    .filter((r) => isOpen(r) || Date.parse(r.updatedAt) > now - DAY_MS);
  return memory;
}

function write(report: Kept): Incident {
  memory = [report, ...read().filter((r) => r.id !== report.id)];
  try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* Private browsing: they last until the page closes. */ }
  return report;
}

/** Where a roadblock closes the road: on it when the road is known, else around the reported place. */
async function place(location: LatLng, findRoad: FindRoad): Promise<{ location: LatLng; onRoad: boolean }> {
  const road = await findRoad(location);
  return road && distanceM(road, location) <= MOVE_M ? { location: road, onRoad: true } : { location, onRoad: false };
}

export const reports = (): Incident[] => [...read()];

export async function report(n: NewReport, findRoad: FindRoad): Promise<Incident> {
  const same = read().find((r) => r.id === n.id);
  if (same) return same;
  const at = !n.blocksRoad || n.onRoad ? { location: n.location, onRoad: n.onRoad } : await place(n.location, findRoad);
  return write({
    id: n.id, category: n.category, severity: n.severity, description: n.description, affectedRoad: null, ...at,
    source: n.simulated ? 'simulation' : 'manual', isSimulated: n.simulated, verification: 'unverified', resolution: 'active',
    blocksRoad: n.blocksRoad, observedAt: n.observedAt, updatedAt: new Date().toISOString(),
  });
}

/** Opens or closes the road at an incident, or marks it as over. */
export async function change(id: string, to: 'blocked' | 'open' | 'cleared', findRoad: FindRoad): Promise<Incident> {
  const before = read().find((r) => r.id === id);
  if (!before) throw new Error('That incident no longer exists.');
  const at = to === 'blocked' ? await place(before.location, findRoad) : null;
  return write({ ...before, ...at, blocksRoad: to === 'blocked', resolution: to === 'cleared' ? 'resolved' : to === 'blocked' ? 'active' : before.resolution, updatedAt: new Date().toISOString() });
}

/** Roadblocks that routes must avoid, nearest first. */
export const roadblocks = (from: LatLng, practice: boolean) => read()
  .filter((r) => isRoadblock(r) && (practice || !r.isSimulated))
  .sort((a, b) => distanceM(a.location, from) - distanceM(b.location, from)).slice(0, 50)
  .map((r) => ({ ...r.location, onRoad: r.onRoad }));
