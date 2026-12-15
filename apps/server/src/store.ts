import type {
  Incident, IncidentCategory, LatLng, ResolutionStatus, Route, RoutePreference, Severity, VehicleKind, VerificationStatus,
} from '@evro/core';
import type { Db, Query } from './db.ts';
import { LOCAL } from './people.ts';

const INCIDENT = `
  select i.id, i.category, i.severity, i.description, i.affected_road, i.source, i.is_simulated,
    i.verification_status, i.resolution_status, i.observed_at, i.updated_at,
    extensions.st_y(i.location::extensions.geometry) as lat,
    extensions.st_x(i.location::extensions.geometry) as lng,
    exists (select 1 from public.road_obstructions o
            where o.incident_id = i.id and o.is_full_closure and o.valid_to is null) as blocks_road
  from public.incidents i`;

interface IncidentRow {
  id: string; category: IncidentCategory; severity: Severity; description: string | null; affected_road: string | null;
  source: Incident['source']; is_simulated: boolean; verification_status: VerificationStatus; resolution_status: ResolutionStatus;
  observed_at: Date; updated_at: Date; lat: number; lng: number; blocks_road: boolean;
}

const toIncident = (r: IncidentRow): Incident => ({
  id: r.id, category: r.category, severity: r.severity, description: r.description, affectedRoad: r.affected_road,
  location: { lat: r.lat, lng: r.lng }, source: r.source, isSimulated: r.is_simulated,
  verification: r.verification_status, resolution: r.resolution_status, blocksRoad: r.blocks_road,
  observedAt: new Date(r.observed_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
});

const point = (p: LatLng) => `SRID=4326;POINT(${p.lng} ${p.lat})`;

/** The database named most of these before the app did. */
const VEHICLE_TYPE: Record<VehicleKind, string> = { ambulance: 'ambulance', fire_truck: 'fire', police: 'police', car: 'car', bike: 'motorcycle' };

export interface NewIncident {
  id: string;
  category: IncidentCategory;
  severity: Severity;
  description: string | null;
  location: LatLng;
  affectedRoad: string | null;
  observedAt: string;
  simulated: boolean;
  /** Nothing can pass, so routes avoid it from now on. */
  blocksRoad: boolean;
  /** The nearest point on a road, when it is known. */
  road: LatLng | null;
}

export function createStore(db: Db) {
  const one = async (q: Query, id: string) => {
    const row = (await q.query<IncidentRow>(`${INCIDENT} where i.id = $1`, [id])).rows[0];
    return row ? toIncident(row) : null;
  };

  return {
    /** Open incidents, plus anything closed in the last day so every screen sees the change. */
    async incidents(userId: string): Promise<Incident[]> {
      return db.asUser(userId, async (q) => (await q.query<IncidentRow>(`${INCIDENT}
        where (i.resolution_status in ('active', 'clearing') and (i.expires_at is null or i.expires_at > now()))
           or i.updated_at > now() - interval '1 day'
        order by i.observed_at desc limit 500`)).rows.map(toIncident));
    },

    /** Sending the same report twice stores it once. */
    async report(userId: string, n: NewIncident): Promise<Incident> {
      const values = [n.id, n.category, n.severity, n.description, point(n.location), n.affectedRoad, n.observedAt];
      const columns = 'id, category, severity, description, location, affected_road, observed_at';
      if (n.simulated) {
        // A person cannot set the source, so the server marks practice reports.
        await db.asServer((q) => q.query(`insert into public.incidents (${columns}, source, reported_by)
          values ($1, $2, $3, $4, $5, $6, $7, 'simulation', $8) on conflict (id) do nothing`, [...values, userId]));
      }
      return db.asUser(userId, async (q) => {
        if (!n.simulated) await q.query(`insert into public.incidents (${columns}) values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do nothing`, values);
        if (n.blocksRoad) await q.query('select public.set_road_blocked($1, true, $2, $3)', [n.id, n.road?.lng ?? null, n.road?.lat ?? null]);
        return (await one(q, n.id))!;
      });
    },

    /** Opens or closes the road at an incident, or marks it as over. */
    async change(userId: string, id: string, to: 'blocked' | 'open' | 'cleared', road: LatLng | null = null): Promise<Incident | null> {
      return db.asUser(userId, async (q) => {
        if (!await one(q, id)) return null;
        if (to === 'cleared') await q.query('select public.clear_incident($1)', [id]);
        else await q.query('select public.set_road_blocked($1, $2, $3, $4)', [id, to === 'blocked', road?.lng ?? null, road?.lat ?? null]);
        return one(q, id);
      });
    },

    /** Areas of reported roadblocks that could matter for a trip through these places. */
    async closures(userId: string, places: LatLng[], includeSimulated: boolean): Promise<LatLng[][]> {
      return db.asUser(userId, async (q) => {
        const { rows } = await q.query<{ area: string }>(`
          select extensions.st_asgeojson(o.affected_area, 6) as area
          from public.road_obstructions o join public.incidents i on i.id = o.incident_id
          where o.is_full_closure and o.valid_to is null
            and i.verification_status <> 'rejected' and i.resolution_status in ('active', 'clearing')
            and (i.expires_at is null or i.expires_at > now())
            and ($2 or not i.is_simulated)
            and extensions.st_dwithin(o.affected_area,
              $1::extensions.geography, 50000)
          limit 50`, [`SRID=4326;LINESTRING(${places.map((p) => `${p.lng} ${p.lat}`).join(',')})`, includeSimulated]);
        return rows.map((r) => (JSON.parse(r.area) as { coordinates: [number, number][][] })
          .coordinates[0]!.map(([lng, lat]) => ({ lat, lng })));
      });
    },

    async startSession(userId: string, s: {
      id: string; provider: Route['provider']; preference: RoutePreference; simulated: boolean; vehicle: VehicleKind; origin: LatLng; destination: LatLng;
      destinationPlaceId: string | null; destinationLabel: string | null;
      options: { rank: number; path: LatLng[]; distanceM: number; durationS: number; score: unknown }[];
    }): Promise<void> {
      await db.asUser(userId, async (q) => {
        await q.query(`insert into public.route_sessions
          (id, vehicle_id, provider, preference, status, is_simulated, origin, destination, destination_place_id, destination_label, vehicle_type, started_at)
          values ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10, now())`,
        [s.id, LOCAL.vehicle, s.provider, s.preference, s.simulated, point(s.origin), point(s.destination), s.destinationPlaceId, s.destinationLabel, VEHICLE_TYPE[s.vehicle]]);
        // Google routes may not be stored. The database refuses them as well.
        if (s.provider === 'google') return;
        for (const o of s.options) {
          await q.query(`insert into public.route_options (session_id, provider, rank, geometry, distance_m, duration_s, score)
            values ($1, $2, $3, $4, $5, $6, $7)`,
          [s.id, s.provider, o.rank, `SRID=4326;LINESTRING(${o.path.map((p) => `${p.lng} ${p.lat}`).join(',')})`,
            Math.round(o.distanceM), Math.round(o.durationS), JSON.stringify(o.score)]);
        }
      });
    },

    async logEvent(userId: string, sessionId: string, e: { kind: string; location: LatLng | null; incidentId: string | null; details: unknown }): Promise<void> {
      await db.asUser(userId, (q) => q.query(
        'insert into public.route_events (session_id, kind, location, incident_id, details) values ($1, $2, $3, $4, $5)',
        [sessionId, e.kind, e.location && point(e.location), e.incidentId, JSON.stringify(e.details ?? {})]));
    },

    async endSession(userId: string, id: string, s: { status: 'arrived' | 'cancelled'; distanceM: number; durationS: number }): Promise<void> {
      await db.asUser(userId, (q) => q.query(
        `update public.route_sessions set status = $2, ended_at = now(), actual_distance_m = $3, actual_duration_s = $4 where id = $1`,
        [id, s.status, Math.round(s.distanceM), Math.round(s.durationS)]));
    },

    async savePosition(userId: string, p: { sessionId: string | null; location: LatLng; accuracyM: number; headingDeg: number | null; speedMps: number | null; at: string }): Promise<void> {
      await db.asUser(userId, (q) => q.query(
        `insert into public.vehicle_locations (vehicle_id, session_id, location, accuracy_m, heading_deg, speed_mps, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7) on conflict (vehicle_id, recorded_at) do nothing`,
        [LOCAL.vehicle, p.sessionId, point(p.location), p.accuracyM, p.headingDeg, p.speedMps, p.at]));
    },

    runRetention: () => db.asServer((q) => q.query('select public.run_retention()')),
  };
}
export type Store = ReturnType<typeof createStore>;
