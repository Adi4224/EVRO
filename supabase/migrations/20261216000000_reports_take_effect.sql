-- A reported roadblock closes the road at once. Nobody has to confirm it first.
-- review_incident stays for a later version with signed-in dispatchers.

alter type public.alert_kind rename value 'corridor_request' to 'clearance_request';
alter type public.alert_kind rename value 'corridor_clear' to 'way_clear';
alter type public.route_event_kind add value if not exists 'stop_reached';
alter type public.route_event_kind add value if not exists 'stops_changed';

-- Opens or closes the road at an incident. Anyone who may report may also do this,
-- because the next driver to pass is often the first to see that it has cleared.
create function public.set_road_blocked(p_incident_id uuid, p_blocked boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if app_private.user_role() is null or app_private.user_role() = 'viewer'::public.user_role then
    raise exception 'Only drivers and operations staff can report roadblocks' using errcode = '42501';
  end if;
  update public.road_obstructions set valid_to = clock_timestamp()
  where incident_id = p_incident_id and valid_to is null;
  if p_blocked then
    insert into public.road_obstructions (incident_id, affected_area, is_full_closure)
    select i.id, extensions.st_buffer(i.location, 30)::extensions.geography(Polygon, 4326), true
    from public.incidents i where i.id = p_incident_id;
  end if;
  -- Also moves updated_at, so every screen learns about the change.
  update public.incidents set
    resolution_status = case when p_blocked then 'active'::public.resolution_status else resolution_status end
  where id = p_incident_id;
  if not found then
    raise exception 'Incident % does not exist', p_incident_id using errcode = 'P0002';
  end if;
end $$;

-- Marks an incident as over and opens the road.
create function public.clear_incident(p_incident_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.set_road_blocked(p_incident_id, false);
  update public.incidents set resolution_status = 'resolved' where id = p_incident_id;
end $$;

revoke execute on function public.set_road_blocked, public.clear_incident from public, anon, authenticated;
grant execute on function public.set_road_blocked, public.clear_incident to authenticated;
