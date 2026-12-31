-- Wildweb battle engine v2 core (D3/B1, ADR-0113): battle version and creature
-- loadouts.
--
-- battles.version records which engine fought a stored battle: 1 is the frozen
-- v1 sim (battle.ts) and every existing row reads as 1, so old battles keep
-- replaying exactly. Engine v2 (shared/src/battle/v2) writes 2 when /challenge
-- flips behind the rule flag in B4; until then /challenge still writes 1.
--
-- creatures.loadout stores a player's 1-4 equipped technique ids; an empty
-- array means "no saved loadout" and the Worker derives the species default
-- (shared defaultLoadout). Nothing is deleted or rewritten: existing creatures
-- keep their rows and gain the empty default.

alter table public.battles
  add column version smallint not null default 1;

alter table public.battles
  add constraint battles_version_known check (version in (1, 2));

alter table public.creatures
  add column loadout text[] not null default '{}';

-- Shape of a stored loadout: 0-4 entries (0 = default), each a technique id
-- (lowercase slug, at most 32 chars), no duplicates. Whether an id exists in
-- data/techniques.json is checked by the Worker before calling the RPC.
create function public.creature_loadout_ok(p_loadout text[])
returns boolean
language sql
immutable
as $$
  select p_loadout is not null
     and cardinality(p_loadout) <= 4
     and (
       cardinality(p_loadout) = 0
       or (
         not exists (
           select 1
             from unnest(p_loadout) as x
            where x is null or x !~ '^[a-z][a-z0-9-]{1,31}$'
         )
         and (select count(distinct x) from unnest(p_loadout) as x) = cardinality(p_loadout)
       )
     );
$$;

alter table public.creatures
  add constraint creatures_loadout_shape check (public.creature_loadout_ok(loadout));

-- Replace a creature's loadout with 1-4 different technique ids (ADR-0113).
-- Allowed in any state (like training): a posted guard fights with its loadout
-- when the den is next challenged. Unknown creatures or someone else's creature
-- answer creature_not_found; a bad list answers invalid_loadout and changes
-- nothing.
create function public.set_creature_loadout(
  p_user_id uuid,
  p_creature_id uuid,
  p_loadout text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_creature public.creatures;
begin
  if p_loadout is null
     or cardinality(p_loadout) < 1
     or cardinality(p_loadout) > 4
     or not public.creature_loadout_ok(p_loadout) then
    return jsonb_build_object('outcome', 'invalid_loadout');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  update public.creatures
     set loadout = p_loadout
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object('outcome', 'updated', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.creature_loadout_ok(text[]) from public, anon, authenticated;
grant execute on function public.creature_loadout_ok(text[]) to service_role;
revoke execute on function public.set_creature_loadout(uuid, uuid, text[])
  from public, anon, authenticated;
grant execute on function public.set_creature_loadout(uuid, uuid, text[]) to service_role;
