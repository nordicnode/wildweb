-- Backlog B-04 (ADR-0315): the first den a player guards pays a one-time bonus
-- (Shells + the biome's material) so holding early matters. One per profile:
-- `profiles.first_den_bonus_at` is set once inside the same locked update that
-- pays, so two parallel guards cannot pay twice.
--
--   first_den_bonus(p_user_id, p_biome, p_now) -> jsonb
--     outcome 'granted' { shells, material, materialCount }
--     outcome 'already' (a den was claimed before; nothing paid)
--     outcome 'profile_missing'
--
-- Shells go through grant_shells (0050, cap 100) and the material through
-- grant_material (0046, cap 1000); the material is the biome's own
-- (swamp peat, bazaar brass, caverns crystal, reef coral, jungle vine,
-- highlands slate), never a den key or a domain (ADR-0043).
-- Deploy order: apply 0104 before the Worker that calls first_den_bonus.

alter table public.profiles
  add column if not exists first_den_bonus_at timestamptz null;

create function public.first_den_bonus(
  p_user_id uuid,
  p_biome text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_material text;
  v_shells constant int := 40;
  v_count constant int := 3;
begin
  if p_user_id is null then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.first_den_bonus_at is not null then
    return jsonb_build_object('outcome', 'already');
  end if;
  v_material := case p_biome
    when 'swamp' then 'peat'
    when 'bazaar' then 'brass'
    when 'caverns' then 'crystal'
    when 'reef' then 'coral'
    when 'jungle' then 'vine'
    when 'highlands' then 'slate'
    else null
  end;
  update public.profiles
     set first_den_bonus_at = coalesce(p_now, now())
   where id = p_user_id;
  perform public.grant_shells(p_user_id, v_shells, coalesce(p_now, now()));
  if v_material is not null then
    perform public.grant_material(p_user_id, v_material, v_count, coalesce(p_now, now()));
  end if;
  return jsonb_build_object(
    'outcome', 'granted',
    'shells', v_shells,
    'material', v_material,
    'materialCount', case when v_material is null then 0 else v_count end
  );
end;
$$;

revoke execute on function public.first_den_bonus(uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.first_den_bonus(uuid, text, timestamptz) to service_role;
