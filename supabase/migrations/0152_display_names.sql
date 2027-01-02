-- Display names (board task #71, ADR-0586): a new profile is seeded with a
-- generated trainer name from curated words, never the Google/GitHub sign-in
-- name. The display name is public (clan rosters, season top-10), so the
-- provider name must never be stored as it. The Worker picks the generated
-- name (shared/src/trainer-name.ts, deterministic from the account id) and
-- passes it to signup_profile; this migration makes signup de-duplicate it
-- and adds the one free rename every profile gets at onboarding.
--
-- Existing profiles default free_rename_used = false on purpose: players who
-- were seeded with a provider name before this fix get the same one free
-- rename to replace it, without a Trader purchase. The backfill below also
-- resets those seeded names straight away, so a real name does not stay
-- public until the player happens to rename.

alter table public.profiles
  add column if not exists free_rename_used boolean not null default false;

-- Backfill: reset every display name the player did not choose. Before this
-- migration the only names a player chose were Trader renames (recorded in
-- trades, kind 'rename'); everything else was seeded from the provider name
-- at signup. Matching the stored name against the current provider metadata
-- would miss players whose Google/GitHub name changed after signup, so reset
-- all non-Trader names instead. The replacement is the plain deterministic
-- fallback 'Trainer ' + first 6 hex of the account id, de-duplicated with
-- " 2", " 3", ... under the same per-name advisory lock as signup/rename
-- (0078); the signup lock is held throughout so no new profile can take a
-- reset target mid-backfill. free_rename_used stays false, so reset players
-- still get their one free pick. Safe to run twice: a reset row's name is
-- its own fallback (skipped below), and a name picked with the free rename
-- is protected by free_rename_used = true.
do $$
declare
  v_row record;
  v_base text;
  v_name text;
  v_n int;
begin
  perform pg_advisory_xact_lock(hashtext('wildweb.signup_profile'));

  -- Lock every candidate row (in id order) before taking any per-name lock,
  -- so a concurrent rename cannot deadlock against the backfill: it either
  -- finishes first (and the re-check in the loop then skips that row) or
  -- waits on its profile row until the backfill commits.
  perform 1
    from public.profiles p
   where not p.free_rename_used
     and p.display_name !~ ('^Trainer '
           || upper(substr(replace(p.id::text, '-', ''), 1, 6))
           || '( [0-9]+)?$')
     and not exists (
       select 1 from public.trades t
        where t.user_id = p.id
          and t.outcome ->> 'kind' = 'rename'
          and lower(t.outcome ->> 'display_name') = lower(p.display_name)
     )
   order by p.id
     for update of p;

  for v_row in
    select p.id
      from public.profiles p
     where not p.free_rename_used
       and p.display_name !~ ('^Trainer '
             || upper(substr(replace(p.id::text, '-', ''), 1, 6))
             || '( [0-9]+)?$')
       and not exists (
         select 1 from public.trades t
          where t.user_id = p.id
            and t.outcome ->> 'kind' = 'rename'
            and lower(t.outcome ->> 'display_name') = lower(p.display_name)
       )
     order by p.id
       for update of p
  loop
    v_base := 'Trainer ' || upper(substr(replace(v_row.id::text, '-', ''), 1, 6));
    v_name := v_base;
    v_n := 1;
    loop
      perform pg_advisory_xact_lock(hashtext('wildweb.trainer_name:' || lower(v_name)));
      exit when not exists (
        select 1 from public.profiles
         where id <> v_row.id and lower(display_name) = lower(v_name)
      );
      v_n := v_n + 1;
      v_name := v_base || ' ' || v_n::text;
    end loop;
    update public.profiles
       set display_name = v_name
     where id = v_row.id;
  end loop;
end;
$$;

-- signup_profile, replacing 0002: same signature and idempotence, but the
-- name is capped at the 20-character rename limit (was 40, the provider-name
-- cap) and a taken name is suffixed " 2", " 3", ... instead of storing a
-- second copy. The advisory lock serialises signups so two accounts seeded
-- with the same generated name cannot both take it; the per-name lock matches
-- trade_buy's rename lock (0078), so signup and rename cannot race either.
create or replace function public.signup_profile(p_user_id uuid, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_base text;
  v_name text;
  v_n int := 1;
begin
  select * into v_profile from public.profiles where id = p_user_id;
  if found then
    return jsonb_build_object('profile', to_jsonb(v_profile));
  end if;

  v_base := left(coalesce(nullif(btrim(p_display_name), ''), 'Trainer'), 20);
  v_name := v_base;
  perform pg_advisory_xact_lock(hashtext('wildweb.signup_profile'));
  loop
    if not exists (
      select 1 from public.profiles
       where id <> p_user_id and lower(display_name) = lower(v_name)
    ) then
      -- Re-check under the per-name lock: a free/Trader rename may have
      -- taken the candidate between the check above and the lock.
      perform pg_advisory_xact_lock(hashtext('wildweb.trainer_name:' || lower(v_name)));
      exit when not exists (
        select 1 from public.profiles
         where id <> p_user_id and lower(display_name) = lower(v_name)
      );
    end if;
    v_n := v_n + 1;
    v_name := left(v_base, 20 - length(' ' || v_n::text)) || ' ' || v_n::text;
  end loop;

  insert into public.profiles (id, display_name)
  values (p_user_id, v_name)
  on conflict (id) do nothing;

  select * into v_profile from public.profiles where id = p_user_id;
  return jsonb_build_object('profile', to_jsonb(v_profile));
end;
$$;

-- The one free rename. Atomic under the profile row lock: the flag flips in
-- the same update as the name, so a retry or a second call can never rename
-- twice for free. A taken or invalid name returns before the update, so it
-- does not spend the rename. Name rules mirror trade_buy's rename (0078).
create or replace function public.free_rename(p_user_id uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_name text;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if v_profile.free_rename_used then
    return jsonb_build_object('outcome', 'free_rename_used');
  end if;

  v_name := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  if char_length(v_name) < 1
     or char_length(v_name) > 20
     or v_name ~ '[[:cntrl:]<>\\]' then
    return jsonb_build_object('outcome', 'invalid_trainer_name');
  end if;

  -- No impersonating another trainer: one lock per lowercased name (0078).
  perform pg_advisory_xact_lock(hashtext('wildweb.trainer_name:' || lower(v_name)));
  if exists (
    select 1 from public.profiles
     where id <> p_user_id and lower(display_name) = lower(v_name)
  ) then
    return jsonb_build_object('outcome', 'trainer_name_taken');
  end if;

  update public.profiles
     set display_name = v_name,
         free_rename_used = true
   where id = p_user_id
   returning * into v_profile;

  return jsonb_build_object('outcome', 'renamed', 'profile', to_jsonb(v_profile));
end;
$$;

revoke execute on function public.signup_profile(uuid, text)
  from public, anon, authenticated;
grant execute on function public.signup_profile(uuid, text)
  to service_role;
revoke execute on function public.free_rename(uuid, text)
  from public, anon, authenticated;
grant execute on function public.free_rename(uuid, text)
  to service_role;
