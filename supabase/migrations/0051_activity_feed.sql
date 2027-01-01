-- Wildweb activity feed (ADR-0156, cohesion audit #9).
-- The activity Log reads activity_events (migration 0050) through one
-- service-role RPC: the player's own rows plus world events (player_id null),
-- newest first. Other systems (the Blight Heart break and the seasons/tribe
-- control writers) record events with activity_event_add. Rows carry only a
-- kind, a tribe, a biome and small numbers - never a den key or a domain
-- (ADR-0043).
-- Deploy order: apply 0051 before the Worker that ships ADR-0156.

create function public.activity_feed(
  p_player_id uuid,
  p_limit int default 30,
  p_since_id bigint default 0
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'tribe', e.tribe,
        'data', e.data,
        'createdAt', (extract(epoch from e.created_at) * 1000)::bigint
      )
      order by e.id desc
    ),
    '[]'::jsonb
  )
  from (
    select id, kind, tribe, data, created_at
      from public.activity_events
     where id > greatest(coalesce(p_since_id, 0), 0)
       and (player_id = p_player_id or player_id is null)
     order by id desc
     limit least(greatest(coalesce(p_limit, 30), 1), 50)
  ) e;
$$;

-- Records one activity event (player-specific when p_player_id is set, a world
-- event when null) and returns its id. Kinds are the six fixed ones.
create function public.activity_event_add(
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
    'heart_broken', 'control_changed', 'event_start'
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

-- Hourly/daily cleanup: drop activity older than the retention window.
create function public.activity_events_prune(p_before timestamptz)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted int;
begin
  delete from public.activity_events where created_at < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.activity_feed(uuid, int, bigint)
  from public, anon, authenticated;
revoke execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.activity_events_prune(timestamptz)
  from public, anon, authenticated;

grant execute on function public.activity_feed(uuid, int, bigint) to service_role;
grant execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz) to service_role;
grant execute on function public.activity_events_prune(timestamptz) to service_role;
