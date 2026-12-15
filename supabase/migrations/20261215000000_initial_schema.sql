-- Initial schema. Runs on the app's local database and on Supabase.
--
-- Rules this schema enforces, rather than leaving to application code:
--   1. Every incident carries its source and its verification status. A person
--      reporting through the app cannot set either one.
--   2. "Verified" always records who verified it and when.
--   3. Simulated data is permanently marked as simulated.
--   4. Google route content is never stored (Google Maps Platform terms 3.2.3(a)-(b)).
--   5. Nobody can change their own role.
--   6. Anonymous visitors can read nothing.

create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

-- Helpers used by security policies. This schema is not exposed through the API.
create schema if not exists app_private;

-- ---------------------------------------------------------------- Types

create type public.user_role as enum ('viewer', 'driver', 'dispatcher', 'authority', 'admin');
create type public.vehicle_type as enum ('ambulance', 'fire', 'police', 'rescue', 'other');
create type public.vehicle_status as enum ('offline', 'available', 'responding', 'transporting');
create type public.authority_kind as enum ('police', 'traffic', 'hospital', 'municipal', 'other');

create type public.data_source as enum
  ('manual', 'authority_feed', 'internet_api', 'lora', 'sensor', 'simulation');
create type public.transport_kind as enum
  ('internet_api', 'websocket', 'mqtt', 'lora', 'store_forward');

create type public.incident_category as enum
  ('traffic_congestion', 'road_accident', 'road_closure', 'construction',
   'flooding', 'fallen_object', 'vehicle_obstruction', 'other');
create type public.incident_severity as enum ('low', 'moderate', 'high', 'critical');
create type public.verification_status as enum ('unverified', 'corroborated', 'verified', 'rejected');
create type public.resolution_status as enum ('active', 'clearing', 'resolved', 'expired');

create type public.session_status as enum ('planned', 'active', 'arrived', 'cancelled');
create type public.route_preference as enum
  ('fastest', 'shortest', 'least_congested', 'most_reliable', 'emergency_priority');
create type public.route_event_kind as enum
  ('started', 'route_selected', 'deviated', 'recalculated', 'alternative_suggested',
   'alternative_accepted', 'alternative_declined', 'arrived', 'cancelled');

create type public.alert_kind as enum
  ('obstruction_ahead', 'corridor_request', 'vehicle_approaching', 'corridor_clear');
create type public.delivery_status as enum
  ('pending', 'sent', 'delivered', 'acknowledged', 'failed');

-- ---------------------------------------------------------------- People and vehicles

create table public.authorities (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind public.authority_kind not null,
  jurisdiction extensions.geography(MultiPolygon, 4326),
  preferred_transport public.transport_kind not null default 'internet_api',
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  role public.user_role not null default 'viewer',
  authority_id uuid references public.authorities (id) on delete set null,
  preferred_language text not null default 'en-IN',
  created_at timestamptz not null default now()
);

create table public.emergency_vehicles (
  id uuid primary key default gen_random_uuid(),
  call_sign text not null unique,
  registration_number text unique,
  type public.vehicle_type not null default 'ambulance',
  status public.vehicle_status not null default 'offline',
  -- 16-bit address reserved for the future LoRa node fitted to this vehicle.
  lora_node_address integer unique check (lora_node_address between 1 and 65534),
  created_at timestamptz not null default now()
);

create table public.vehicle_assignments (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.emergency_vehicles (id) on delete cascade,
  driver_id uuid not null references public.profiles (id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz check (ended_at > started_at)
);
create index vehicle_assignments_current_idx
  on public.vehicle_assignments (driver_id, vehicle_id) where ended_at is null;

-- ---------------------------------------------------------------- Incidents

create table public.incidents (
  -- The device may generate the id, so a report queued offline and sent twice
  -- is stored once.
  id uuid primary key default gen_random_uuid(),
  category public.incident_category not null,
  severity public.incident_severity not null default 'moderate',
  description text check (char_length(description) <= 1000),
  location extensions.geography(Point, 4326) not null,
  affected_road text,
  source public.data_source not null default 'manual',
  is_simulated boolean generated always as (source = 'simulation') stored,
  verification_status public.verification_status not null default 'unverified',
  verified_by uuid references public.profiles (id) on delete restrict,
  verified_at timestamptz,
  resolution_status public.resolution_status not null default 'active',
  reported_by uuid references public.profiles (id) on delete set null,
  observed_at timestamptz not null default now(),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint verified_incidents_have_a_verifier check (
    verification_status <> 'verified'
    or (verified_at is not null and (verified_by is not null or source = 'authority_feed'))
  )
);
create index incidents_location_idx on public.incidents using gist (location);
create index incidents_open_idx on public.incidents (observed_at desc)
  where resolution_status in ('active', 'clearing');

-- Append-only history of every status change.
create table public.incident_events (
  id bigint generated always as identity primary key,
  incident_id uuid not null references public.incidents (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  verification_status public.verification_status not null,
  resolution_status public.resolution_status not null,
  note text,
  created_at timestamptz not null default now()
);
create index incident_events_incident_idx on public.incident_events (incident_id, created_at);

-- What an incident does to the road. Kept separate because one flood can block
-- several roads, and most incidents block none.
create table public.road_obstructions (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents (id) on delete cascade,
  affected_area extensions.geography(Polygon, 4326) not null,
  is_full_closure boolean not null default false,
  passable_by_emergency_vehicles boolean,   -- null means unknown
  valid_from timestamptz not null default now(),
  valid_to timestamptz,
  check (valid_to > valid_from)
);
create index road_obstructions_area_idx on public.road_obstructions using gist (affected_area);
create index road_obstructions_incident_idx on public.road_obstructions (incident_id);

-- ---------------------------------------------------------------- Routes

create table public.route_sessions (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid references public.emergency_vehicles (id) on delete set null,
  started_by uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  provider text not null check (provider in ('google', 'valhalla')),
  preference public.route_preference not null default 'fastest',
  status public.session_status not null default 'planned',
  is_simulated boolean not null default false,
  origin extensions.geography(Point, 4326),
  destination extensions.geography(Point, 4326),
  -- Google place IDs may be kept indefinitely. Google names and addresses may not
  -- be copied, so the label is only ever text that the user typed.
  destination_place_id text,
  destination_label text,
  started_at timestamptz,
  ended_at timestamptz,
  -- Measured from our own GPS trace, never copied from a provider's estimate.
  actual_distance_m integer check (actual_distance_m >= 0),
  actual_duration_s integer check (actual_duration_s >= 0),
  created_at timestamptz not null default now()
);
create index route_sessions_owner_idx on public.route_sessions (started_by, created_at desc);
create index route_sessions_vehicle_idx on public.route_sessions (vehicle_id, created_at desc);

create table public.route_options (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.route_sessions (id) on delete cascade,
  provider text not null check (provider <> 'google'),
  rank smallint not null check (rank >= 0),
  geometry extensions.geography(LineString, 4326) not null,
  distance_m integer not null check (distance_m >= 0),
  duration_s integer not null check (duration_s >= 0),
  score jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index route_options_session_idx on public.route_options (session_id, rank);

create table public.route_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.route_sessions (id) on delete cascade,
  kind public.route_event_kind not null,
  location extensions.geography(Point, 4326),
  incident_id uuid references public.incidents (id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index route_events_session_idx on public.route_events (session_id, created_at);

create table public.vehicle_locations (
  id bigint generated always as identity primary key,
  vehicle_id uuid not null references public.emergency_vehicles (id) on delete cascade,
  session_id uuid references public.route_sessions (id) on delete set null,
  location extensions.geography(Point, 4326) not null,
  accuracy_m real check (accuracy_m >= 0),
  heading_deg real check (heading_deg >= 0 and heading_deg < 360),
  speed_mps real check (speed_mps >= 0),
  source public.data_source not null default 'sensor',
  recorded_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (vehicle_id, recorded_at)
);

-- ---------------------------------------------------------------- Alerts and messages

create table public.emergency_alerts (
  id uuid primary key default gen_random_uuid(),
  kind public.alert_kind not null,
  session_id uuid references public.route_sessions (id) on delete cascade,
  incident_id uuid references public.incidents (id) on delete cascade,
  area extensions.geography(Polygon, 4326),
  message text not null check (char_length(message) <= 500),
  is_simulated boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index emergency_alerts_expiry_idx on public.emergency_alerts (expires_at);
create index emergency_alerts_session_idx on public.emergency_alerts (session_id);
create index emergency_alerts_incident_idx on public.emergency_alerts (incident_id);

create table public.authority_notifications (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.emergency_alerts (id) on delete cascade,
  authority_id uuid not null references public.authorities (id) on delete cascade,
  transport public.transport_kind not null,
  status public.delivery_status not null default 'pending',
  sent_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (alert_id, authority_id, transport)
);
create index authority_notifications_authority_idx
  on public.authority_notifications (authority_id, created_at desc);

-- Inbox and outbox shared by every transport. Server only.
create table public.comm_messages (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('inbound', 'outbound')),
  transport public.transport_kind not null,
  -- The same event can arrive by internet and by LoRa. This key makes it one event.
  dedupe_key text not null,
  kind text not null,
  payload jsonb not null,
  raw_frame bytea,
  source_node integer,
  hop_count smallint,
  rssi_dbm smallint,
  snr_db real,
  status public.delivery_status not null default 'pending',
  attempts smallint not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  originated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (direction, transport, dedupe_key)
);
create index comm_messages_queue_idx on public.comm_messages (next_attempt_at)
  where status = 'pending';

create table public.system_config (
  key text primary key,
  value jsonb not null,
  description text,
  is_public boolean not null default false,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- Policy helpers

-- security definer: lets a policy read the caller's role without giving the
-- caller any extra access, and without recursing through the policies below.
create function app_private.user_role() returns public.user_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;

create function app_private.is_operations() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.user_role() in ('dispatcher', 'authority', 'admin'), false)
$$;

create function app_private.drives(p_vehicle_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.vehicle_assignments
    where vehicle_id = p_vehicle_id and driver_id = auth.uid() and ended_at is null
  )
$$;

create function app_private.owns_session(p_session_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.route_sessions
    where id = p_session_id and started_by = auth.uid()
  )
$$;

create function app_private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function app_private.create_profile();

-- A report made through the app always belongs to the person making it.
create function app_private.stamp_incident() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.reported_by := auth.uid();
    end if;
    -- Old reports must not affect routes for ever.
    new.expires_at := coalesce(new.expires_at, new.observed_at + case new.category
      when 'traffic_congestion' then interval '2 hours'
      when 'vehicle_obstruction' then interval '4 hours'
      when 'road_accident' then interval '6 hours'
      when 'flooding' then interval '2 days'
      when 'road_closure' then interval '3 days'
      when 'construction' then interval '30 days'
      else interval '12 hours'
    end);
  else
    new.updated_at := now();
  end if;
  return new;
end $$;
create trigger incidents_stamp before insert or update on public.incidents
  for each row execute function app_private.stamp_incident();

create function app_private.log_incident_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT'
     or new.verification_status is distinct from old.verification_status
     or new.resolution_status is distinct from old.resolution_status then
    insert into public.incident_events
      (incident_id, actor_id, verification_status, resolution_status, note)
    values
      (new.id, auth.uid(), new.verification_status, new.resolution_status,
       nullif(current_setting('app.review_note', true), ''));
  end if;
  return null;
end $$;
create trigger incidents_log after insert or update on public.incidents
  for each row execute function app_private.log_incident_event();

-- ---------------------------------------------------------------- Operations callable from the app

-- The only way for a signed-in user to change an incident's status.
create function public.review_incident(
  p_incident_id uuid,
  p_verification public.verification_status,
  p_resolution public.resolution_status,
  p_blocks_road boolean default false,
  p_note text default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app_private.is_operations() then
    raise exception 'Only dispatchers, authorities and administrators can review incidents'
      using errcode = '42501';
  end if;
  perform set_config('app.review_note', coalesce(p_note, ''), true);
  update public.incidents set
    verification_status = p_verification,
    resolution_status = p_resolution,
    verified_by = case when p_verification = 'verified' then auth.uid() end,
    verified_at = case when p_verification = 'verified' then now() end
  where id = p_incident_id;
  if not found then
    raise exception 'Incident % does not exist', p_incident_id using errcode = 'P0002';
  end if;

  -- Routes avoid the area of a verified full closure. Any other review lifts it.
  update public.road_obstructions set valid_to = clock_timestamp()
  where incident_id = p_incident_id and valid_to is null;
  if p_blocks_road and p_verification = 'verified' and p_resolution in ('active', 'clearing') then
    insert into public.road_obstructions (incident_id, affected_area, is_full_closure)
    select i.id, extensions.st_buffer(i.location, 30)::extensions.geography(Polygon, 4326), true
    from public.incidents i where i.id = p_incident_id;
  end if;
  perform set_config('app.review_note', '', true);
end $$;

create function public.set_user_role(p_user_id uuid, p_role public.user_role) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app_private.user_role() is distinct from 'admin'::public.user_role then
    raise exception 'Only administrators can change roles' using errcode = '42501';
  end if;
  update public.profiles set role = p_role where id = p_user_id;
end $$;

-- Deletes what may not be kept. The server runs this daily.
create function public.run_retention() returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Google permits caching coordinates for up to 30 days. Place IDs stay.
  update public.route_sessions set origin = null, destination = null
  where provider = 'google' and created_at < now() - interval '30 days'
    and (origin is not null or destination is not null);

  delete from public.vehicle_locations where recorded_at < now() - make_interval(days =>
    coalesce((select (value #>> '{}')::int from public.system_config
              where key = 'vehicle_location_retention_days'), 90));

  update public.incidents set resolution_status = 'expired'
  where expires_at < now() and resolution_status in ('active', 'clearing');
end $$;

-- ---------------------------------------------------------------- Row Level Security

alter table public.authorities enable row level security;
alter table public.profiles enable row level security;
alter table public.emergency_vehicles enable row level security;
alter table public.vehicle_assignments enable row level security;
alter table public.incidents enable row level security;
alter table public.incident_events enable row level security;
alter table public.road_obstructions enable row level security;
alter table public.route_sessions enable row level security;
alter table public.route_options enable row level security;
alter table public.route_events enable row level security;
alter table public.vehicle_locations enable row level security;
alter table public.emergency_alerts enable row level security;
alter table public.authority_notifications enable row level security;
alter table public.comm_messages enable row level security;
alter table public.system_config enable row level security;

-- Start from nothing, then grant exactly what each feature needs.
revoke all on all tables in schema public from anon, authenticated;
revoke execute on function public.review_incident, public.set_user_role, public.run_retention
  from public, anon, authenticated;
revoke execute on all functions in schema app_private from public;

grant usage on schema app_private to authenticated;
grant execute on function app_private.user_role, app_private.is_operations,
  app_private.drives, app_private.owns_session to authenticated;
grant execute on function public.review_incident, public.set_user_role to authenticated;
grant execute on function public.run_retention to service_role;

grant select on public.authorities, public.profiles, public.emergency_vehicles,
  public.vehicle_assignments, public.incidents, public.incident_events,
  public.road_obstructions, public.route_sessions, public.route_options,
  public.route_events, public.vehicle_locations, public.emergency_alerts,
  public.authority_notifications, public.system_config to authenticated;

-- Column grants: source, verification and role are missing on purpose.
grant update (display_name, preferred_language) on public.profiles to authenticated;
grant insert (id, category, severity, description, location, affected_road, observed_at)
  on public.incidents to authenticated;
grant insert (id, vehicle_id, provider, preference, status, is_simulated, origin, destination,
  destination_place_id, destination_label, started_at) on public.route_sessions to authenticated;
grant update (preference, status, started_at, ended_at, actual_distance_m, actual_duration_s)
  on public.route_sessions to authenticated;
grant insert (id, session_id, provider, rank, geometry, distance_m, duration_s, score)
  on public.route_options to authenticated;
grant insert (session_id, kind, location, incident_id, details) on public.route_events to authenticated;
grant insert (vehicle_id, session_id, location, accuracy_m, heading_deg, speed_mps, recorded_at)
  on public.vehicle_locations to authenticated;

create policy "Signed-in users can see authorities" on public.authorities
  for select to authenticated using (true);

create policy "Users see themselves; operations staff see everyone" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select app_private.is_operations()));
create policy "Users can edit their own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "Drivers see their vehicle; operations staff see all" on public.emergency_vehicles
  for select to authenticated
  using (app_private.drives(id) or (select app_private.is_operations()));
create policy "Drivers see their assignments; operations staff see all" on public.vehicle_assignments
  for select to authenticated
  using (driver_id = (select auth.uid()) or (select app_private.is_operations()));

create policy "Signed-in users can see incidents" on public.incidents
  for select to authenticated using (true);
create policy "Drivers and operations staff can report incidents" on public.incidents
  for insert to authenticated
  with check ((select app_private.user_role()) in ('driver', 'dispatcher', 'authority', 'admin'));
create policy "Operations staff can see incident history" on public.incident_events
  for select to authenticated using ((select app_private.is_operations()));
create policy "Signed-in users can see obstructions" on public.road_obstructions
  for select to authenticated using (true);

create policy "Users see their sessions; operations staff see all" on public.route_sessions
  for select to authenticated
  using (started_by = (select auth.uid()) or (select app_private.is_operations()));
create policy "Users can start sessions, for a vehicle only if they drive it" on public.route_sessions
  for insert to authenticated
  with check (started_by = (select auth.uid())
              and (vehicle_id is null or app_private.drives(vehicle_id)));
create policy "Users can update their own sessions" on public.route_sessions
  for update to authenticated
  using (started_by = (select auth.uid())) with check (started_by = (select auth.uid()));

create policy "Route options follow their session" on public.route_options
  for select to authenticated
  using (app_private.owns_session(session_id) or (select app_private.is_operations()));
create policy "Users can add options to their sessions" on public.route_options
  for insert to authenticated with check (app_private.owns_session(session_id));
create policy "Route events follow their session" on public.route_events
  for select to authenticated
  using (app_private.owns_session(session_id) or (select app_private.is_operations()));
create policy "Users can add events to their sessions" on public.route_events
  for insert to authenticated with check (app_private.owns_session(session_id));

create policy "Drivers see their vehicle's positions; operations staff see all"
  on public.vehicle_locations for select to authenticated
  using (app_private.drives(vehicle_id) or (select app_private.is_operations()));
create policy "Only the assigned driver can report a vehicle's position"
  on public.vehicle_locations for insert to authenticated
  with check (app_private.drives(vehicle_id)
              and (session_id is null or app_private.owns_session(session_id)));

create policy "Users see alerts for their session; operations staff see all"
  on public.emergency_alerts for select to authenticated
  using (app_private.owns_session(session_id) or (select app_private.is_operations()));
create policy "Authorities see their own notifications" on public.authority_notifications
  for select to authenticated
  using (
    (select app_private.user_role()) in ('dispatcher', 'admin')
    or authority_id = (select p.authority_id from public.profiles p where p.id = (select auth.uid()))
  );

create policy "Signed-in users can read public settings" on public.system_config
  for select to authenticated using (is_public);

-- comm_messages has no policy and no grant: only the server can reach it.

-- ---------------------------------------------------------------- Live updates

-- Vehicle positions are left out. They are too frequent for database-change events
-- and will use Realtime Broadcast instead.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.incidents, public.road_obstructions, public.emergency_alerts;
  end if;
end $$;

insert into public.system_config (key, value, description, is_public) values
  ('route_refresh_seconds', '180', 'How often an active route is re-checked against traffic', true),
  ('deviation_threshold_m', '50', 'Distance from the route that may count as a deviation', true),
  ('min_improvement_seconds', '120', 'Time an alternative must save before it is suggested', true),
  ('vehicle_location_retention_days', '90', 'Days to keep raw vehicle positions', false);
