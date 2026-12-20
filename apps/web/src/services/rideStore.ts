import type { ExplainedRide, PackedTrace, RiderAnswer, RidePoint, VehicleKind } from '@evro/core';

/** Rides on this device. They stay here until their owner deletes them, sent or not. */

/** Routes that could have been taken at one moment. `durationS` counts from where the vehicle was then. */
export interface RouteOffer {
  at: number;
  why: 'start' | 'closure' | 'faster' | 'asked';
  routes: { id: string; line: string; distanceM: number; durationS: number; following: boolean }[];
}
export interface RideEvent { at: number; kind: string; details: Record<string, unknown> }

export interface KeptRide {
  id: string;
  /** The account it belongs to. Null when it was recorded before anyone could sign in. */
  owner: string | null;
  vehicle: VehicleKind;
  startedAt: number;
  endedAt: number;
  distanceM: number;
  trace: PackedTrace;
  offers: RouteOffer[];
  events: RideEvent[];
  explained: ExplainedRide | null;
  /** What the rider said about the slow spots. Missing in rides from before this could be said. */
  answers?: RiderAnswer[];
  /** In the team's database, with the explanation made by these rules and these answers. */
  sent: { rules: number | null; answers?: RiderAnswer[] } | null;
}

/** The ride under way, saved in pieces so that a reload or a crash loses a few seconds at most. */
export type LivePiece = { points: RidePoint[] } | { offer: RouteOffer } | { event: RideEvent };

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('evro', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('rides', { keyPath: 'id' });
      request.result.createObjectStore('live', { autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => { opened = null; throw error; });
  return opened;
}

type Stores = Record<'rides' | 'live', IDBObjectStore>;

async function run<T>(mode: IDBTransactionMode, work: (s: Stores) => IDBRequest<T> | void): Promise<T> {
  const tx = (await open()).transaction(['rides', 'live'], mode);
  const request = work({ rides: tx.objectStore('rides'), live: tx.objectStore('live') });
  return new Promise<T>((resolve, reject) => {
    tx.oncomplete = () => resolve(request?.result as T);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

export const addLive = (piece: LivePiece) => run('readwrite', (s) => void s.live.add(piece));
export const readLive = () => run<LivePiece[]>('readonly', (s) => s.live.getAll() as IDBRequest<LivePiece[]>);
/** The ride under way is over. What belongs to the next one is kept. All of this happens, or nothing does. */
export const closeLive = (ride: KeptRide | null, keep: LivePiece[]) => run('readwrite', (s) => {
  if (ride) s.rides.put(ride);
  s.live.clear();
  for (const piece of keep) s.live.add(piece);
});

export const allRides = () => run<KeptRide[]>('readonly', (s) => s.rides.getAll() as IDBRequest<KeptRide[]>);
export const getRide = (id: string) => run<KeptRide | undefined>('readonly', (s) => s.rides.get(id) as IDBRequest<KeptRide | undefined>);
/** Changes a ride in one step, so that two changes at the same moment both last. A ride that was deleted meanwhile does not come back. */
export const changeRide = (id: string, change: (ride: KeptRide) => KeptRide) => run<void>('readwrite', (s) => {
  const found = s.rides.get(id) as IDBRequest<KeptRide | undefined>;
  found.onsuccess = () => { if (found.result) s.rides.put(change(found.result)); };
});
export const removeRide = (id: string) => run('readwrite', (s) => void s.rides.delete(id));
