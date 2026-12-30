-- Wildweb M1 player setup actions (ADR-0016).
-- Atomic signup/tribe/hatch operations exposed as PostgREST RPC functions and
-- callable only by the Worker's service role.

alter table public.profiles
  add column smallest_tribe_bonus boolean not null default false;

create function public.signup_profile(p_user_id uuid, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_name text;
begin
  v_name := left(coalesce(nullif(btrim(p_display_name), ''), 'Trainer'), 40);

  insert into public.profiles (id, display_name)
  values (p_user_id, v_name)
  on conflict (id) do nothing;

  select * into v_profile from public.profiles where id = p_user_id;
  return jsonb_build_object('profile', to_jsonb(v_profile));
end;
$$;

create function public.pick_tribe(p_user_id uuid, p_tribe_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_smallest text;
  v_is_smallest boolean;
begin
  if not exists (select 1 from public.tribes where id = p_tribe_id) then
    return jsonb_build_object('outcome', 'invalid_tribe');
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.tribe_id is not null then
    return jsonb_build_object('outcome', 'already_picked');
  end if;

  -- Count members per tribe before the pick; ties use the canonical shared order.
  select ranked.tribe_id
    into v_smallest
    from (
      select t.id as tribe_id,
             count(p.id) as members,
             array_position(array['mossborn', 'emberclaw', 'tidewalkers'], t.id) as ord
        from public.tribes t
        left join public.profiles p on p.tribe_id = t.id
       group by t.id
    ) ranked
   order by ranked.members asc, ranked.ord asc
   limit 1;

  v_is_smallest := coalesce(v_smallest = p_tribe_id, false);

  update public.profiles
     set tribe_id = p_tribe_id,
         tribe_picked_at = now(),
         smallest_tribe_bonus = v_is_smallest
   where id = p_user_id
   returning * into v_profile;

  return jsonb_build_object(
    'outcome', 'picked',
    'profile', to_jsonb(v_profile),
    'smallestTribe', v_smallest
  );
end;
$$;

create function public.hatch_starter(
  p_user_id uuid,
  p_species_id text,
  p_stats jsonb,
  p_care int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.hatched_at is not null then
    return jsonb_build_object('outcome', 'already_hatched');
  end if;

  insert into public.creatures (owner_id, species_id, stats, care)
  values (p_user_id, p_species_id, p_stats, greatest(coalesce(p_care, 0), 0))
  returning * into v_creature;

  return jsonb_build_object('outcome', 'hatched', 'creature', to_jsonb(v_creature));
end;
$$;

create function public.tribe_member_counts()
returns table (tribe_id text, member_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select t.id as tribe_id, count(p.id) as member_count
    from public.tribes t
    left join public.profiles p on p.tribe_id = t.id
   group by t.id;
$$;

revoke execute on function public.signup_profile(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.pick_tribe(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.hatch_starter(uuid, text, jsonb, int)
  from public, anon, authenticated;
revoke execute on function public.tribe_member_counts()
  from public, anon, authenticated;

grant execute on function public.signup_profile(uuid, text) to service_role;
grant execute on function public.pick_tribe(uuid, text) to service_role;
grant execute on function public.hatch_starter(uuid, text, jsonb, int) to service_role;
grant execute on function public.tribe_member_counts() to service_role;
