-- Wildweb breeding (ADR-0103).
--
-- POST /breed turns two of the caller's healthy creatures into an egg. The
-- Worker computes the child genome and training (shared breed() and
-- inheritTraining()) and Postgres enforces ownership, the 72 h parent
-- cooldown, the 2-eggs-per-UTC-day cap and request idempotency under locks,
-- then inserts the egg (genome, training, request_id, hatch_at = now + 24 h).
-- Parents are never consumed or changed apart from bred_at. Migration 0018's
-- eggs.genome/training checks guard the stored values; apply 0018 first.

alter table public.creatures
  add column bred_at timestamptz;

alter table public.eggs
  add column request_id text;

-- One egg per (player, requestId): a retry answers the same egg.
create unique index eggs_owner_request_idx on public.eggs (owner_id, request_id)
  where request_id is not null;

-- Bred eggs per player per UTC day (the daily cap counts request_id rows).
create index eggs_owner_bred_day_idx on public.eggs (owner_id, found_at)
  where request_id is not null;

create function public.breed_creatures(
  p_user_id uuid,
  p_parent_a uuid,
  p_parent_b uuid,
  p_request_id text,
  p_genome jsonb,
  p_training jsonb,
  p_now timestamptz,
  p_daily_cap int default 2,
  p_cooldown_hours int default 72
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing public.eggs;
  v_a public.creatures;
  v_b public.creatures;
  v_egg public.eggs;
  v_day_start timestamptz;
  v_retry timestamptz;
  v_count int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_request_id is null or char_length(p_request_id) < 8 or char_length(p_request_id) > 64 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  -- Idempotency first: a retry answers the egg the first call made, even
  -- after the parents went on cooldown.
  select * into v_existing from public.eggs
   where owner_id = p_user_id and request_id = p_request_id;
  if found then
    return jsonb_build_object(
      'outcome', 'already_bred',
      'egg', jsonb_build_object(
        'id', v_existing.id,
        'species_id', v_existing.species_id,
        'hatch_at', v_existing.hatch_at
      )
    );
  end if;

  if p_parent_a = p_parent_b then
    return jsonb_build_object('outcome', 'same_parent');
  end if;

  -- Lock both parents in id order so two breeds of the same pair cannot deadlock.
  select * into v_a from public.creatures
   where id = least(p_parent_a, p_parent_b) and owner_id = p_user_id for update;
  select * into v_b from public.creatures
   where id = greatest(p_parent_a, p_parent_b) and owner_id = p_user_id for update;
  if not found or v_a.id is null or v_b.id is null then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  -- KO is read the way koStateAt reads it: a passed (or missing) ko_until is home.
  if (v_a.status = 'ko' and v_a.ko_until is not null and v_a.ko_until > p_now)
     or (v_b.status = 'ko' and v_b.ko_until is not null and v_b.ko_until > p_now) then
    return jsonb_build_object('outcome', 'parent_ko');
  end if;

  if (v_a.bred_at is not null and v_a.bred_at > p_now - make_interval(hours => p_cooldown_hours))
     or (v_b.bred_at is not null
         and v_b.bred_at > p_now - make_interval(hours => p_cooldown_hours)) then
    select min(c.bred_at) into v_retry from public.creatures c
     where c.id in (p_parent_a, p_parent_b)
       and c.bred_at is not null
       and c.bred_at > p_now - make_interval(hours => p_cooldown_hours);
    return jsonb_build_object(
      'outcome', 'parent_cooldown',
      'retry_at', v_retry + make_interval(hours => p_cooldown_hours)
    );
  end if;

  v_day_start := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC';
  select count(*) into v_count from public.eggs
   where owner_id = p_user_id and request_id is not null and found_at >= v_day_start;
  if v_count >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  if p_genome is null or jsonb_typeof(p_genome) <> 'object' or p_genome ->> 'body' is null then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  insert into public.eggs (
    owner_id, species_id, domain, found_at, hatch_at, genome, training, request_id
  )
  values (
    p_user_id,
    p_genome ->> 'body',
    'breed',
    p_now,
    p_now + interval '24 hours',
    p_genome,
    p_training,
    p_request_id
  )
  returning * into v_egg;

  update public.creatures set bred_at = p_now where id in (p_parent_a, p_parent_b);

  return jsonb_build_object(
    'outcome', 'bred',
    'egg', jsonb_build_object(
      'id', v_egg.id,
      'species_id', v_egg.species_id,
      'hatch_at', v_egg.hatch_at
    )
  );
end;
$$;

revoke execute on function public.breed_creatures(
  uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, int, int
) from public, anon, authenticated;
grant execute on function public.breed_creatures(
  uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, int, int
) to service_role;
