-- Wildweb battle engine v2 B5 (D7, ADR-0195): learnsets, scrolls and part
-- techniques.
--
-- creatures.known_techniques stores only the technique ids taught by scrolls;
-- the archetype learnset up to the creature's level and the moves its parts
-- unlock (ADR-0033 part tags) are derived on read by the Worker, so no
-- existing creature row needs a backfill and older rows stay valid.
--
-- profiles.scrolls is the player's reusable scroll shelf: a scroll is never
-- consumed, so teaching one creature never removes it. grant_scroll is the
-- crafting hook (Task 15's /craft); teach_creature_scroll teaches one owned
-- scroll to one creature. Technique ids and scroll-eligibility (matching type
-- or Plain) are checked by the Worker against data/techniques.json and
-- data/scrolls.json before calling these functions.

alter table public.creatures
  add column known_techniques text[] not null default '{}';

alter table public.profiles
  add column scrolls text[] not null default '{}';

-- Shape of a technique id list: at most p_max entries, each a technique slug
-- (lowercase letters, digits and dashes, 2-32 chars), no duplicates.
create function public.technique_id_list_ok(p_list text[], p_max int)
returns boolean
language sql
immutable
as $$
  select p_list is not null
     and cardinality(p_list) <= p_max
     and not exists (
       select 1
         from unnest(p_list) as x
        where x is null or x !~ '^[a-z][a-z0-9-]{1,31}$'
     )
     and (select count(distinct x) from unnest(p_list) as x) = cardinality(p_list);
$$;

alter table public.creatures
  add constraint creatures_known_techniques_shape
  check (public.technique_id_list_ok(known_techniques, 80));

alter table public.profiles
  add constraint profiles_scrolls_shape
  check (public.technique_id_list_ok(scrolls, 80));

-- Crafting hook (ADR-0195, Task 15): add one reusable scroll to a player's
-- shelf. Idempotent: granting a scroll the player already owns changes
-- nothing. Unknown profiles answer profile_missing; a bad scroll id answers
-- invalid_scroll.
create function public.grant_scroll(p_user_id uuid, p_scroll_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
begin
  if p_scroll_id is null or p_scroll_id !~ '^scroll-[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_scroll');
  end if;

  select * into v_profile
    from public.profiles
   where id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;

  if not (p_scroll_id = any(v_profile.scrolls)) then
    update public.profiles
       set scrolls = array_append(scrolls, p_scroll_id)
     where id = p_user_id
     returning * into v_profile;
  end if;

  return jsonb_build_object('outcome', 'granted', 'scrolls', to_jsonb(v_profile.scrolls));
end;
$$;

-- Teach one owned scroll's technique to one of the player's creatures
-- (ADR-0195). The scroll is reusable and stays on the shelf. Answers taught,
-- already_known (technique already on the creature), missing_scroll (the
-- player does not own the scroll), invalid_technique or creature_not_found.
create function public.teach_creature_scroll(
  p_user_id uuid,
  p_creature_id uuid,
  p_scroll_id text,
  p_technique text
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
  if p_technique is null or p_technique !~ '^[a-z][a-z0-9-]{1,31}$' then
    return jsonb_build_object('outcome', 'invalid_technique');
  end if;

  select * into v_profile
    from public.profiles
   where id = p_user_id
   for update;
  if not found or p_scroll_id is null or not (p_scroll_id = any(v_profile.scrolls)) then
    return jsonb_build_object('outcome', 'missing_scroll');
  end if;

  select * into v_creature
    from public.creatures
   where id = p_creature_id and owner_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('outcome', 'creature_not_found');
  end if;

  if p_technique = any(v_creature.known_techniques) then
    return jsonb_build_object('outcome', 'already_known', 'creature', to_jsonb(v_creature));
  end if;

  update public.creatures
     set known_techniques = array_append(known_techniques, p_technique)
   where id = p_creature_id
   returning * into v_creature;

  return jsonb_build_object('outcome', 'taught', 'creature', to_jsonb(v_creature));
end;
$$;

revoke execute on function public.technique_id_list_ok(text[], int) from public, anon, authenticated;
grant execute on function public.technique_id_list_ok(text[], int) to service_role;
revoke execute on function public.grant_scroll(uuid, text) from public, anon, authenticated;
grant execute on function public.grant_scroll(uuid, text) to service_role;
revoke execute on function public.teach_creature_scroll(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.teach_creature_scroll(uuid, uuid, text, text) to service_role;
