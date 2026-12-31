-- Wildweb egg hatching (ADR-0102).
--
-- Eggs (scout eggs, Blight-heart eggs, quest eggs; later bred eggs) incubate
-- for 24 hours and then hatch into a level 1 creature of the egg's species.
-- A hatched egg keeps its row with hatched_at set (audit trail; nothing is
-- ever deleted). 0018 adds columns and one RPC; no new tables.
--
--   hatch_at    when the egg can hatch; existing rows get found_at + 24 h
--   genome      the child's genome for a bred egg (same shape as creatures.genome)
--   training    {genes, temperament, xp?} for a bred egg (same shape as 0014)
--   hatched_at  set when the egg hatches; null while it waits

alter table public.eggs
  add column hatch_at timestamptz,
  add column genome jsonb,
  add column training jsonb,
  add column hatched_at timestamptz;

-- Existing eggs were never hatchable: give them a 24 h incubation from found_at.
update public.eggs
   set hatch_at = found_at + interval '24 hours'
 where hatch_at is null;

alter table public.eggs
  alter column hatch_at set not null;

-- Postgres does not allow a column reference in a column DEFAULT, so the
-- found_at + 24 h default for new rows is a before-insert trigger. An insert
-- that names hatch_at (a later breed) keeps its own value.
create function public.eggs_set_hatch_at()
returns trigger
language plpgsql
as $$
begin
  new.hatch_at := coalesce(new.hatch_at, new.found_at + interval '24 hours');
  return new;
end;
$$;

create trigger eggs_set_hatch_at
  before insert on public.eggs
  for each row execute function public.eggs_set_hatch_at();

alter table public.eggs
  add constraint eggs_genome_shape check (
    genome is null
    or (
      jsonb_typeof(genome) = 'object'
      and genome ->> 'v' = '1'
      and jsonb_typeof(genome -> 'body') = 'string'
      and genome ->> 'body' = species_id
      and octet_length(genome::text) <= 1024
    )
  ),
  add constraint eggs_training_shape check (
    training is null
    or (
      jsonb_typeof(training) = 'object'
      and training ->> 'genes' ~ '^[0-9a-f]{7}$'
      and training ->> 'temperament' = any (public.creature_temperaments())
      and case
        when training ? 'xp' then
          training ->> 'xp' ~ '^[0-9]{1,5}$'
          and (training ->> 'xp')::int between 0 and 59206
        else true
      end
    )
  );

create index eggs_owner_unhatched_idx on public.eggs (owner_id, found_at)
  where hatched_at is null;

-- hatch_egg: turns one ready egg into a level 1 creature of the egg's species.
-- The profile row lock serialises roster counts (the same lock attempt_catch
-- takes); the egg row lock makes a double hatch impossible. A creature without
-- genes or temperament from the egg's training gets them from the existing
-- creatures_fill_training trigger (hashed from the new creature id). The
-- legacy 4-stat column gets the neutral quadruped spread; the real stats come
-- from genes, temperament and species through shared/ on read (ADR-0040).
create function public.hatch_egg(
  p_user_id uuid,
  p_egg_id uuid,
  p_now timestamptz,
  p_roster_cap int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_egg public.eggs;
  v_creature public.creatures;
  v_xp int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  select * into v_egg from public.eggs where id = p_egg_id for update;
  if not found or v_egg.owner_id <> p_user_id then
    return jsonb_build_object('outcome', 'egg_not_found');
  end if;
  if v_egg.hatched_at is not null then
    return jsonb_build_object('outcome', 'already_hatched');
  end if;
  if v_egg.hatch_at > p_now then
    return jsonb_build_object('outcome', 'not_ready', 'hatch_at', v_egg.hatch_at);
  end if;
  if (select count(*) from public.creatures where owner_id = p_user_id) >= p_roster_cap then
    return jsonb_build_object('outcome', 'roster_full');
  end if;

  v_xp := least(greatest(coalesce((v_egg.training ->> 'xp')::int, 0), 0), 59206);
  insert into public.creatures (
    owner_id, species_id, stats, care, is_starter, genome, genes, temperament, xp
  )
  values (
    p_user_id,
    v_egg.species_id,
    '{"vigor": 5, "bite": 5, "guard": 4, "wits": 4}'::jsonb,
    0,
    false,
    v_egg.genome,
    v_egg.training ->> 'genes',
    v_egg.training ->> 'temperament',
    v_xp
  )
  returning * into v_creature;

  update public.eggs set hatched_at = p_now where id = p_egg_id;

  return jsonb_build_object('outcome', 'hatched', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.eggs_set_hatch_at() from public, anon, authenticated;
revoke execute on function public.hatch_egg(uuid, uuid, timestamptz, int)
  from public, anon, authenticated;
grant execute on function public.hatch_egg(uuid, uuid, timestamptz, int) to service_role;
