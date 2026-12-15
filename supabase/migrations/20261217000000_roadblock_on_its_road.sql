-- A roadblock closes the road it is on, not the side streets next to it.
-- The server moves the report onto the nearest road and passes that position.
-- Without one, the wider circle from before makes sure the road is still closed.

drop function public.set_road_blocked(uuid, boolean);

create function public.set_road_blocked(
  p_incident_id uuid, p_blocked boolean,
  p_road_lng double precision default null, p_road_lat double precision default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_road extensions.geography := case when p_road_lng is not null and p_road_lat is not null
    then extensions.st_setsrid(extensions.st_makepoint(p_road_lng, p_road_lat), 4326)::extensions.geography end;
begin
  if app_private.user_role() is null or app_private.user_role() = 'viewer'::public.user_role then
    raise exception 'Only drivers and operations staff can report roadblocks' using errcode = '42501';
  end if;
  -- A report may be moved to its road, not across the town.
  if v_road is not null and not exists (
    select 1 from public.incidents i where i.id = p_incident_id and extensions.st_dwithin(i.location, v_road, 100)
  ) then
    v_road := null;
  end if;
  update public.road_obstructions set valid_to = clock_timestamp()
  where incident_id = p_incident_id and valid_to is null;
  update public.incidents set
    location = case when p_blocked then coalesce(v_road, location) else location end,
    -- Also moves updated_at, so every screen learns about the change.
    resolution_status = case when p_blocked then 'active'::public.resolution_status else resolution_status end
  where id = p_incident_id;
  if not found then
    raise exception 'Incident % does not exist', p_incident_id using errcode = 'P0002';
  end if;
  if p_blocked then
    insert into public.road_obstructions (incident_id, affected_area, is_full_closure)
    select i.id, extensions.st_buffer(i.location, case when v_road is null then 30 else 10 end)::extensions.geography(Polygon, 4326), true
    from public.incidents i where i.id = p_incident_id;
  end if;
end $$;

revoke execute on function public.set_road_blocked from public, anon, authenticated;
grant execute on function public.set_road_blocked to authenticated;
