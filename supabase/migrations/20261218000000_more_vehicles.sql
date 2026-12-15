-- Trips can also be made by car and by motorcycle. A trip keeps the vehicle it
-- was made with, because one driver may change vehicles.

alter type public.vehicle_type add value if not exists 'car';
alter type public.vehicle_type add value if not exists 'motorcycle';

alter table public.route_sessions add column vehicle_type public.vehicle_type;
grant insert (vehicle_type) on public.route_sessions to authenticated;
