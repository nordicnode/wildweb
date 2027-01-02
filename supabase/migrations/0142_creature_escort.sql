-- Caravan escorts (Living villages trade S4, ADR-0582, task #39).
-- A healthy, non-guarding creature posts to a trade leg for 4 hours
-- (creatures.status='escort', the tend pattern: columns, no log table).
-- 1 escort per player, 2 once any of their creatures reaches level 10
-- (666 lifetime XP, shared xpForLevel(10)); the account must be at least
-- 3 days old. Pay happens on the hourly settle step, never on a claim:
-- settle_escorts ends expired posts exactly once (status flip under row
-- locks) and pays guard-equivalent XP 12; the Worker adds guard Renown.
--
-- Bound: the trade graph/tick (S1-S2) is not on main yet, so leg ids are
-- range-checked (39 legs), escort strength does not yet feed leg safety,
-- cargo payout waits for the leg destination family, and the beset KO
-- risk waits for S5. Nothing here stores a site domain (ADR-0043).

alter table public.creatures
  drop constraint if exists creatures_status_check;
alter table public.creatures
  add constraint creatures_status_check
    check (status in ('home', 'posted', 'ko', 'escort')),
  add column escort_leg smallint check (escort_leg between 0 and 38),
  add column escort_until timestamptz,
  add constraint creatures_escort_set check (
    status <> 'escort' or (escort_leg is not null and escort_until is not null)
  );

-- The future trade tick aggregate reads only live escort posts.
create index creatures_escort_idx
  on public.creatures (escort_leg, escort_until)
  where status = 'escort';

create function public.post_escort(
  p_user_id uuid,
  p_creature_id uuid,
  p_leg_id int,
  p_now timestamptz,
  p_post_s int default 14400,
  p_min_account_age_s int default 259200
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_creature public.creatures;
  v_active int;
  v_cap int;
  v_until timestamptz;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_now - v_profile.created_at < make_interval(secs => p_min_account_age_s) then
    return jsonb_build_object('outcome', 'account_too_young');
  end if;

  select * into v_creature from public.creatures where id = p_creature_id for update;
  if not found or v_creature.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;
  if v_creature.status = 'ko' and v_creature.ko_until > p_now then
    return jsonb_build_object('outcome', 'creature_ko');
  end if;
  if v_creature.status <> 'home' then
    return jsonb_build_object('outcome', 'creature_posted');
  end if;

  -- Expired posts settle on the hourly step; they do not block a new post.
  select count(*) into v_active
    from public.creatures
   where owner_id = p_user_id
     and status = 'escort'
     and escort_until > p_now;
  select case when coalesce(max(xp), 0) >= 666 then 2 else 1 end into v_cap
    from public.creatures
   where owner_id = p_user_id;
  if v_active >= v_cap then
    return jsonb_build_object('outcome', 'escort_cap');
  end if;

  v_until := p_now + make_interval(secs => p_post_s);
  update public.creatures
     set status = 'escort', escort_leg = p_leg_id, escort_until = v_until
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object(
    'outcome', 'posted',
    'creature_id', v_creature.id,
    'leg_id', v_creature.escort_leg,
    'escort_until', v_creature.escort_until,
    'xp', v_creature.xp
  );
end;
$$;

revoke execute on function public.post_escort(uuid, uuid, int, timestamptz, int, int)
  from public, anon, authenticated;
grant execute on function public.post_escort(uuid, uuid, int, timestamptz, int, int)
  to service_role;

create function public.settle_escorts(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settled jsonb;
begin
  with due as (
    select id, escort_leg from public.creatures
     where status = 'escort' and escort_until <= p_now
     order by escort_until
     limit 500
     for update skip locked
  ), done as (
    update public.creatures c
       set status = 'home',
           escort_leg = null,
           escort_until = null,
           xp = least(59206, c.xp + 12)
      from due
     where c.id = due.id
     returning c.owner_id, c.id, due.escort_leg
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', owner_id,
           'creature_id', id,
           'leg_id', escort_leg,
           'xp', 12
         )), '[]'::jsonb)
    into v_settled
    from done;
  return jsonb_build_object('settled', v_settled);
end;
$$;

revoke execute on function public.settle_escorts(timestamptz)
  from public, anon, authenticated;
grant execute on function public.settle_escorts(timestamptz) to service_role;
