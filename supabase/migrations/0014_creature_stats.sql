-- Wildweb creature depth D2: genes, temperament, XP and training points (ADR-0040).
-- Seven stats are derived on read in shared/ (computeStats) from the species'
-- base spread (data/species-stats.json) plus what this migration stores per
-- creature; stats are never stored, so a balance patch needs no migration.
-- The old 4-stat `stats` column stays as it is (den guard strength still reads
-- it); new challenges feed battle v1 through the shared stats bridge instead.
-- Nothing is deleted. 0013 is reserved for another change.
--
--   genes        7 hex digits, one 0-15 gene per stat in the order
--                vigor, stamina, bite, guard, spark, ward, wits
--   temperament  one of the 13 ids in data/temperaments.json
--   xp           lifetime XP, capped at level 50 (59206); level is derived
--   tp           training points assigned per stat: {"bite": 4, ...}, each <= 40
--   tp_unspent   earned but unassigned; assigned + unspent <= 120

alter table public.creatures
  add column genes text,
  add column temperament text,
  add column xp int not null default 0,
  add column tp jsonb not null default '{}'::jsonb,
  add column tp_unspent smallint not null default 0;

-- The temperament list in roll order (must match TEMPERAMENT_IDS; tested).
create function public.creature_temperaments()
returns text[]
language sql
immutable
as $$
  select array[
    'steady', 'fierce', 'reckless', 'cunning', 'curious', 'stalwart', 'bold',
    'serene', 'patient', 'restless', 'nimble', 'hardy', 'tireless'
  ]::text[];
$$;

-- Deterministic genes and temperament from a creature id (design 12.4: rolled
-- from a hash of the id, so the result is fair and reproducible). Used for
-- existing rows and for any insert that does not bring its own (starters and
-- eggs; wild catches bring the Worker's roll from the spawn seed).
create function public.creature_hash_genes(p_id uuid)
returns text
language sql
immutable
as $$
  select substr(md5('genes:v1:' || p_id::text), 1, 7);
$$;

create function public.creature_hash_temperament(p_id uuid)
returns text
language sql
immutable
as $$
  select (public.creature_temperaments())[
    1 + (('x' || substr(md5('temperament:v1:' || p_id::text), 1, 8))::bit(32)::bigint % 13)::int
  ];
$$;

-- Training points shape: an object whose keys are stat names and whose values
-- are whole numbers 0-40, summing to at most 120.
create function public.creature_tp_ok(p_tp jsonb)
returns boolean
language sql
immutable
as $$
  select jsonb_typeof(p_tp) = 'object'
     and not exists (
       select 1
         from jsonb_each(p_tp) e
        where e.key not in ('vigor', 'stamina', 'bite', 'guard', 'spark', 'ward', 'wits')
           or jsonb_typeof(e.value) <> 'number'
           or (e.value)::numeric <> floor((e.value)::numeric)
           or (e.value)::numeric < 0
           or (e.value)::numeric > 40
     )
     and coalesce((select sum((e.value)::numeric) from jsonb_each(p_tp) e), 0) <= 120;
$$;

create function public.creature_tp_sum(p_tp jsonb)
returns int
language sql
immutable
as $$
  select coalesce((select sum((e.value)::numeric)::int from jsonb_each(p_tp) e), 0);
$$;

-- Existing creatures: genes and temperament from their id, and level 10
-- (666 XP), as the design's migration step maps every v1 creature (12.4).
update public.creatures
   set genes = public.creature_hash_genes(id),
       temperament = public.creature_hash_temperament(id),
       xp = 666
 where genes is null;

create function public.creatures_fill_training()
returns trigger
language plpgsql
as $$
begin
  new.genes := coalesce(new.genes, public.creature_hash_genes(new.id));
  new.temperament := coalesce(new.temperament, public.creature_hash_temperament(new.id));
  return new;
end;
$$;

create trigger creatures_fill_training
  before insert on public.creatures
  for each row execute function public.creatures_fill_training();

alter table public.creatures
  alter column genes set not null,
  alter column temperament set not null,
  add constraint creatures_genes_shape check (genes ~ '^[0-9a-f]{7}$'),
  add constraint creatures_temperament_known check (
    temperament = any (public.creature_temperaments())
  ),
  add constraint creatures_xp_range check (xp between 0 and 59206),
  add constraint creatures_tp_shape check (public.creature_tp_ok(tp)),
  add constraint creatures_tp_budget check (
    tp_unspent >= 0 and public.creature_tp_sum(tp) + tp_unspent <= 120
  );

-- attempt_catch gains p_training {genes, temperament, xp}: the Worker's roll
-- from the wild genome seed (wildTraining in shared/), so everyone who meets an
-- animal meets the same genes. Default null (an older Worker) falls back to the
-- id hash via the trigger and level 1. Otherwise unchanged from 0012.
drop function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb
);

create function public.attempt_catch(
  p_user_id uuid,
  p_den_key text,
  p_slot_start timestamptz,
  p_species_id text,
  p_rarity text,
  p_caught boolean,
  p_stats jsonb,
  p_cost int,
  p_now timestamptz,
  p_daily_cap int,
  p_roster_cap int,
  p_genome jsonb default null,
  p_training jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_energy jsonb;
  v_creature public.creatures;
  v_day_start timestamptz;
  v_xp int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if exists (
    select 1
      from public.encounter_attempts
     where player_id = p_user_id
       and den_key = p_den_key
       and slot_start = p_slot_start
  ) then
    return jsonb_build_object('outcome', 'already_attempted');
  end if;

  v_day_start := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC';
  if (
    select count(*)
      from public.encounter_attempts
     where player_id = p_user_id
       and attempted_at >= v_day_start
  ) >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  if (select count(*) from public.creatures where owner_id = p_user_id) >= p_roster_cap then
    return jsonb_build_object('outcome', 'roster_full');
  end if;

  v_energy := public.apply_energy_cost(p_user_id, p_cost, p_now);
  if v_energy ->> 'outcome' <> 'ok' then
    return jsonb_build_object(
      'outcome', 'insufficient_energy',
      'energy', v_energy -> 'energy',
      'energy_updated_at', v_energy -> 'energy_updated_at'
    );
  end if;

  if p_caught then
    v_xp := least(greatest(coalesce((p_training ->> 'xp')::int, 0), 0), 59206);
    insert into public.creatures (
      owner_id, species_id, stats, care, is_starter, genome, genes, temperament, xp
    )
    values (
      p_user_id, p_species_id, p_stats, 0, false, p_genome,
      p_training ->> 'genes', p_training ->> 'temperament', v_xp
    )
    returning * into v_creature;
  end if;

  insert into public.encounter_attempts (
    player_id, den_key, slot_start, species_id, rarity, caught, creature_id, attempted_at
  )
  values (
    p_user_id, p_den_key, p_slot_start, p_species_id, p_rarity, p_caught,
    case when p_caught then v_creature.id else null end, p_now
  );

  insert into public.player_dex (
    player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at
  )
  values (
    p_user_id, p_species_id, 1, p_now,
    case when p_caught then 1 else 0 end,
    case when p_caught then p_now else null end
  )
  on conflict (player_id, species_id) do update
    set times_seen = public.player_dex.times_seen + 1,
        times_caught = public.player_dex.times_caught + excluded.times_caught,
        first_caught_at = coalesce(public.player_dex.first_caught_at, excluded.first_caught_at);

  return jsonb_build_object(
    'outcome', case when p_caught then 'caught' else 'escaped' end,
    'creature', case when p_caught then to_jsonb(v_creature) else null end,
    'energy', v_energy -> 'energy',
    'energy_updated_at', v_energy -> 'energy_updated_at'
  );
end;
$$;

revoke execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb
) from public, anon, authenticated;
grant execute on function public.attempt_catch(
  uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb
) to service_role;

-- XP and TP for play the Worker already validated and applied (a scout, a catch,
-- a guard post, a resolved challenge). p_awards is a list of up to 12 of
--   {"creature_id": uuid, "xp": int, "tp": int}   a named creature (any owner:
--                                                  challenge defenders too)
--   {"partner": true, "xp": int, "tp": int}        the player's partner: their
--                                                  starter, else oldest creature
-- Each award is clamped to 0-200 XP and 0-3 TP; XP stops at level 50 and TP
-- stops once assigned + unspent reaches 120. Unknown creatures are skipped.
-- Never creates, deletes or moves a creature (rule 1).
create function public.award_progress(p_user_id uuid, p_awards jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_award jsonb;
  v_id uuid;
  v_xp int;
  v_tp int;
  v_out jsonb := '[]'::jsonb;
  v_row public.creatures;
begin
  if jsonb_typeof(p_awards) <> 'array' or jsonb_array_length(p_awards) > 12 then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  for v_award in select value from jsonb_array_elements(p_awards) loop
    v_id := null;
    if jsonb_typeof(v_award) <> 'object' then
      continue;
    end if;
    if (v_award ->> 'partner') = 'true' then
      select id into v_id
        from public.creatures
       where owner_id = p_user_id
       order by is_starter desc, created_at, id
       limit 1;
    elsif (v_award ->> 'creature_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_id := (v_award ->> 'creature_id')::uuid;
    end if;
    if v_id is null then
      continue;
    end if;

    v_xp := least(greatest(coalesce((v_award ->> 'xp')::numeric, 0)::int, 0), 200);
    v_tp := least(greatest(coalesce((v_award ->> 'tp')::numeric, 0)::int, 0), 3);

    update public.creatures
       set xp = least(59206, xp + v_xp),
           tp_unspent = least(120 - public.creature_tp_sum(tp), tp_unspent + v_tp)
     where id = v_id
     returning * into v_row;
    if found then
      v_out := v_out || jsonb_build_object(
        'creature_id', v_row.id, 'xp', v_row.xp, 'tp_unspent', v_row.tp_unspent
      );
    end if;
  end loop;

  return jsonb_build_object('outcome', 'ok', 'creatures', v_out);
end;
$$;

-- Spend unspent training points on one stat (design 4.4: freely assigned, 40
-- per stat, 120 in all). Allowed in any state: training happens at home, and a
-- posted guard's stats are read fresh at each challenge.
create function public.train_creature(
  p_user_id uuid,
  p_creature_id uuid,
  p_stat text,
  p_points int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
  v_current int;
begin
  if p_stat is null
     or p_stat not in ('vigor', 'stamina', 'bite', 'guard', 'spark', 'ward', 'wits') then
    return jsonb_build_object('outcome', 'invalid_stat');
  end if;
  if p_points is null or p_points < 1 or p_points > 40 then
    return jsonb_build_object('outcome', 'invalid_points');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  v_current := coalesce((v_creature.tp ->> p_stat)::int, 0);
  if p_points > v_creature.tp_unspent then
    return jsonb_build_object('outcome', 'no_points');
  end if;
  if v_current + p_points > 40 then
    return jsonb_build_object('outcome', 'stat_cap');
  end if;
  if public.creature_tp_sum(v_creature.tp) + p_points > 120 then
    return jsonb_build_object('outcome', 'total_cap');
  end if;

  update public.creatures
     set tp = jsonb_set(tp, array[p_stat], to_jsonb(v_current + p_points), true),
         tp_unspent = tp_unspent - p_points
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object('outcome', 'trained', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.award_progress(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.award_progress(uuid, jsonb) to service_role;
revoke execute on function public.train_creature(uuid, uuid, text, int)
  from public, anon, authenticated;
grant execute on function public.train_creature(uuid, uuid, text, int) to service_role;

-- Breeding hook (ADR-0038/0040, not built yet): the future breed_creatures
-- RPC inserts the egg with the genome from shared `breed()` and the genes and
-- temperament from shared `inheritTraining()`, both run by the Worker with one
-- server seed; the child starts at level 1 with no training points.
