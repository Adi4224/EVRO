-- Recorded rides, from which a model of driving times will be trained.
--
-- Every account sees its own rides and no others, whatever its role. Training
-- runs with the service key, which is never part of the app.
-- Only real rides are kept here, and only our own measurements and routes from
-- OpenStreetMap data. Nothing from Google or TomTom may be stored.
-- The clean-up in run_retention() leaves this table alone, so rides stay until their owner deletes them.

create table public.rides (
  -- Made on the phone, so that sending a ride twice stores it once.
  id uuid primary key,
  owner uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  vehicle text not null check (vehicle in ('ambulance', 'fire_truck', 'police', 'car', 'bike')),
  started_at timestamptz not null,
  ended_at timestamptz not null,
  distance_m integer not null check (distance_m >= 0),
  -- Every position as it was measured, in the compact form of packTrace() in packages/core/src/rides.ts.
  trace jsonb not null check (jsonb_typeof(trace) = 'object' and jsonb_array_length(trace -> 't') between 2 and 100000),
  -- The routes that could have been taken, also those that were not, with the time each was expected to need.
  offers jsonb not null default '[]' check (jsonb_typeof(offers) = 'array'),
  -- What happened on the way, such as a suggested reroute and the answer to it.
  events jsonb not null default '[]' check (jsonb_typeof(events) = 'array'),
  -- Worked out from the trace, so it can be worked out again when the rules change.
  rules smallint,
  stretches jsonb check (jsonb_typeof(stretches) = 'array'),
  slow jsonb check (jsonb_typeof(slow) = 'array'),
  received_at timestamptz not null default now(),
  check (ended_at > started_at),
  check ((rules is null) = (stretches is null) and (rules is null) = (slow is null))
);
create index rides_owner_idx on public.rides (owner, started_at desc);

alter table public.rides enable row level security;
revoke all on public.rides from anon, authenticated;
grant select, delete on public.rides to authenticated;
-- "owner" is missing on purpose. It is always the person who is signed in.
grant insert (id, vehicle, started_at, ended_at, distance_m, trace, offers, events, rules, stretches, slow) on public.rides to authenticated;
-- The measurements themselves never change.
grant update (vehicle, rules, stretches, slow) on public.rides to authenticated;

create policy "People see their own rides" on public.rides
  for select to authenticated using (owner = (select auth.uid()));
create policy "People add their own rides" on public.rides
  for insert to authenticated with check (owner = (select auth.uid()));
create policy "People correct their own rides" on public.rides
  for update to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
create policy "People delete their own rides" on public.rides
  for delete to authenticated using (owner = (select auth.uid()));

-- One row for each stretch of road that was driven, for training and for questions in plain SQL.
-- It runs with the rights of whoever asks, so it shows no more than the table does.
create view public.ride_stretches with (security_invoker = true) as
select r.id as ride_id, r.owner, r.vehicle, s.ordinality::integer as position,
  (s.value ->> 'wayId')::bigint as way_id,
  s.value ->> 'name' as road,
  s.value ->> 'roadClass' as road_class,
  to_timestamp((s.value ->> 'enteredAt')::double precision / 1000) as entered_at,
  (s.value ->> 'lengthM')::real as length_m,
  (s.value ->> 'seconds')::real as seconds,
  (s.value ->> 'trafficS')::real as traffic_s,
  (s.value ->> 'signalS')::real as signal_s,
  (s.value ->> 'stopS')::real as stop_s,
  (s.value ->> 'typicalKmh')::real as typical_kmh,
  (s.value ->> 'limitKmh')::real as limit_kmh,
  (s.value ->> 'raised')::boolean as raised,
  (s.value ->> 'lanes')::smallint as lanes,
  (s.value ->> 'density')::smallint as density,
  s.value ->> 'junction' as junction
from public.rides r cross join lateral jsonb_array_elements(r.stretches) with ordinality s;

revoke all on public.ride_stretches from anon, authenticated;
grant select on public.ride_stretches to authenticated;
