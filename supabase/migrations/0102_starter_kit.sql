-- Starter kit (backlog B-02, ADR-0305): a new profile gets 30 Shells once,
-- server-authoritative and idempotent. The starter held item (berry-pouch) is
-- still granted by the trigger from migration 0048; lures are not an item yet.
--
-- `profiles.starter_kit_at` is the one-time marker: the first call adds the
-- Shells and sets it, later calls return `already_granted` and change nothing.
-- The profile row is locked first so two concurrent calls cannot both grant.

alter table public.profiles add column if not exists starter_kit_at timestamptz;

-- Profiles that already exist are not new players: mark the kit as already
-- given at their creation time so nobody receives it retroactively.
update public.profiles set starter_kit_at = created_at where starter_kit_at is null;

create function public.grant_starter_kit(p_user_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_shells int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.starter_kit_at is not null then
    return jsonb_build_object(
      'outcome', 'already_granted',
      'shells', v_profile.shells,
      'grantedAt', v_profile.starter_kit_at
    );
  end if;
  update public.profiles
     set shells = shells + 30,
         starter_kit_at = p_now
   where id = p_user_id
   returning shells into v_shells;
  return jsonb_build_object(
    'outcome', 'granted',
    'shells', v_shells,
    'shellsAdded', 30,
    'grantedAt', p_now
  );
end;
$$;

revoke execute on function public.grant_starter_kit(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.grant_starter_kit(uuid, timestamptz) to service_role;
