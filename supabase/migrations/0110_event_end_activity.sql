-- Wildweb event countdown and season tie-in (Backlog B-07, ADR-0330).
-- The activity Log gains an `event_end` kind so an event that ends is recorded
-- like one that starts (migration 0051). Kinds stay the seven fixed ones and
-- rows still carry only a kind, a tribe, a biome and small numbers - never a
-- den key or a domain (ADR-0043).
-- Deploy order: apply 0110 before the Worker that ships ADR-0330.

alter table public.activity_events
  drop constraint activity_events_kind_check;

alter table public.activity_events
  add constraint activity_events_kind_check check (kind in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'control_changed', 'event_start', 'event_end'
  ));

create or replace function public.activity_event_add(
  p_player_id uuid,
  p_kind text,
  p_tribe text,
  p_data jsonb,
  p_created_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
begin
  if p_kind is null or p_kind not in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'control_changed', 'event_start', 'event_end'
  ) then
    raise exception 'unknown activity kind';
  end if;
  if jsonb_typeof(v_data) <> 'object' or octet_length(v_data::text) > 512 then
    raise exception 'activity data must be a small object';
  end if;
  if p_player_id is not null then
    perform 1 from public.profiles where id = p_player_id;
    if not found then
      raise exception 'profile % does not exist', p_player_id
        using errcode = 'foreign_key_violation';
    end if;
  end if;
  insert into public.activity_events (player_id, kind, tribe, data, created_at)
  values (p_player_id, p_kind, p_tribe, v_data, coalesce(p_created_at, now()))
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  to service_role;
