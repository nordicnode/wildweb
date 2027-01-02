-- Wildweb self-serve account deletion + data export (task #68, ADR-0585).
-- DELETE /me deletes the Supabase Auth user and relies on cascades from
-- profiles to remove every game row. Two tables broke that promise:
--   * clans.created_by (0028) references profiles with no ON DELETE, so
--     deleting any clan founder failed outright. The clan outlives its
--     founder for its remaining members: created_by becomes nullable and
--     ON DELETE SET NULL.
--   * wild_action_days (0016, the deep-wilds daily counter) keys rows by
--     player_id with no foreign key, so the counter survived deletion.
--     Orphan rows go first, then the same ON DELETE CASCADE every other
--     player table has; wild_action_hit also stops counting (returns 0)
--     for a player with no profile instead of hitting the new FK.
-- Plus the two service-role RPCs the Worker calls:
--   * account_export(p_user_id) returns every player-keyed table as one
--     jsonb object, each table through an explicit column allow-list (no
--     domain / den_domain / den_key anywhere, ADR-0043; battles and the
--     strike tables export a summary only, never the stored battle input
--     that carries other players' orders/items/stats). One jsonb row also
--     means PostgREST's 1,000-row max cannot silently truncate the file.
--   * account_prepare_delete(p_user_id, p_now) runs leave_clan (successor
--     promoted, sole-member clan disbanded, member counters fixed) and
--     clears the text-keyed rate_limit_windows counters (acct:<id> and its
--     acct:<id>:export / :delete sub-keys) in one transaction, before the
--     auth delete; the clan cascade alone would leave a leaderless clan.
-- No site domain or URL is stored anywhere here (ADR-0043).
-- Deploy order: apply 0151 before the Worker that ships ADR-0585.
-- Idempotent: safe to paste twice.

alter table public.clans
  alter column created_by drop not null;

do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'clans_created_by_fkey'
      and conrelid = 'public.clans'::regclass
      and confdeltype <> 'n'
  ) then
    alter table public.clans drop constraint clans_created_by_fkey;
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conname = 'clans_created_by_fkey'
      and conrelid = 'public.clans'::regclass
  ) then
    alter table public.clans
      add constraint clans_created_by_fkey
      foreign key (created_by) references public.profiles (id) on delete set null;
  end if;
end
$$;

delete from public.wild_action_days w
where not exists (select 1 from public.profiles p where p.id = w.player_id);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'wild_action_days_player_id_fkey'
      and conrelid = 'public.wild_action_days'::regclass
  ) then
    alter table public.wild_action_days
      add constraint wild_action_days_player_id_fkey
      foreign key (player_id) references public.profiles (id) on delete cascade;
  end if;
end
$$;

-- With the FK above, counting for a profile-less player would raise instead
-- of counting. The Worker treats the counter as best-effort, but the clean
-- answer is 0 (no row written) until the profile exists.
create or replace function public.wild_action_hit(p_user_id uuid, p_day date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actions integer;
begin
  if p_user_id is null or p_day is null then
    raise exception 'wild_action_hit: user and day are required'
      using errcode = 'invalid_parameter_value';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 0;
  end if;
  insert into public.wild_action_days as w (player_id, day, actions)
  values (p_user_id, p_day, 1)
  on conflict (player_id, day)
  do update set actions = least(w.actions + 1, 100000)
  returning w.actions into v_actions;
  return v_actions;
end;
$$;

revoke execute on function public.wild_action_hit(uuid, date)
  from public, anon, authenticated;
grant execute on function public.wild_action_hit(uuid, date) to service_role;

-- Every player-keyed table, explicit columns only. Keep in step with
-- EXPORT_TABLES in server/src/account.ts; the catalog guard test
-- (supabase/test/account-deletion.test.ts) fails on drift. The profiles
-- list includes free_rename_used, added by 0152 (task #71): this file
-- applies first in number order, but account_export is only called once
-- the Worker ships, by which point 0152 has applied too (docs/DEPLOY.md).
create or replace function public.account_export(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_refunds jsonb := '[]'::jsonb;
begin
  -- training_weights_refunds arrives in 0157, after this file in apply
  -- order, so it is read dynamically: until 0157 lands the export carries
  -- an empty list for it, not an error.
  if to_regclass('public.training_weights_refunds') is not null then
    execute 'select coalesce((select jsonb_agg(to_jsonb(r)) from '
      || '(select user_id, request_id, shells_refunded, refunded_at '
      || 'from public.training_weights_refunds where user_id = $1) r), '
      || '''[]''::jsonb)'
      into v_refunds
      using p_user_id;
  end if;
  return (
  select jsonb_build_object(
    'profiles', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, display_name, free_rename_used, tribe_id, tribe_picked_at, energy, energy_updated_at, hatched_at, created_at, smallest_tribe_bonus, shells, clan_left_at, title, materials, renown, prestige, first_catch_at, trail_done, trail_steps, trail_skipped_at, trail_show_everything, trail_updated_at, scrolls, village_helps from public.profiles where id = p_user_id) r), '[]'::jsonb),
    'creatures', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, owner_id, species_id, stats, care, care_day, status, ko_until, created_at, is_starter, ko_tends, last_tended_at, genome, genes, temperament, xp, tp, tp_unspent, bred_at, blighted_at, cleansed_at, blight_care_days, blight_care_day, loadout, held_item, orders, bond, bond_tier, bond_day, bond_day_gain, nickname, known_techniques, stage, evolution, evolved_from, evolved_at from public.creatures where owner_id = p_user_id) r), '[]'::jsonb),
    'eggs', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, owner_id, species_id, found_at, hatch_at, genome, training, hatched_at, request_id, warm_nest_at from public.eggs where owner_id = p_user_id) r), '[]'::jsonb),
    'den_guards', coalesce((select jsonb_agg(to_jsonb(r)) from (select creature_id, player_id, posted_at from public.den_guards where player_id = p_user_id) r), '[]'::jsonb),
    'encounter_attempts', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, slot_start, species_id, rarity, caught, creature_id, attempted_at from public.encounter_attempts where player_id = p_user_id) r), '[]'::jsonb),
    'player_dex', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at from public.player_dex where player_id = p_user_id) r), '[]'::jsonb),
    'player_dex_tiers', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, species_id, variant, night, weathers, bred, updated_at from public.player_dex_tiers where player_id = p_user_id) r), '[]'::jsonb),
    'battles', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, attacker_tribe, defender_tribe, winner, flipped, created_at from public.battles where attacker_id = p_user_id) r), '[]'::jsonb),
    'blight_contributions', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, week, cleanses, cell_points, heart_damage, day_index, day_count, last_at from public.blight_contributions where player_id = p_user_id) r), '[]'::jsonb),
    'blight_heart_contributions', coalesce((select jsonb_agg(to_jsonb(r)) from (select heart_id, player_id, damage, strikes, rewarded, clan_id from public.blight_heart_contributions where player_id = p_user_id) r), '[]'::jsonb),
    'blight_heart_strikes', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, heart_id, week, damage, created_at from public.blight_heart_strikes where player_id = p_user_id) r), '[]'::jsonb),
    'quest_activity', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, day, counters, updated_at from public.quest_activity where player_id = p_user_id) r), '[]'::jsonb),
    'quest_rerolls', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, day, slot, rerolled_at from public.quest_rerolls where player_id = p_user_id) r), '[]'::jsonb),
    'quest_claims', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, period_kind, period, slot, template_id, reward, claimed_at from public.quest_claims where player_id = p_user_id) r), '[]'::jsonb),
    'quest_streaks', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, current, best, last_day, bonuses from public.quest_streaks where player_id = p_user_id) r), '[]'::jsonb),
    'quest_unlocks', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, period_kind, period, systems, created_at from public.quest_unlocks where player_id = p_user_id) r), '[]'::jsonb),
    'clans', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, tribe_id, name, banner_seed, created_by, created_at, member_count, active_members, cached_at from public.clans where created_by = p_user_id) r), '[]'::jsonb),
    'clan_members', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, clan_id, rank, warband, joined_at, last_active_at, week, week_points, total_points, day_index, day_points from public.clan_members where player_id = p_user_id) r), '[]'::jsonb),
    'clan_reward_claims', coalesce((select jsonb_agg(to_jsonb(r)) from (select clan_id, player_id, week, tier, claimed_at from public.clan_reward_claims where player_id = p_user_id) r), '[]'::jsonb),
    'clan_warband_claims', coalesce((select jsonb_agg(to_jsonb(r)) from (select clan_id, warband, player_id, week, claimed_at from public.clan_warband_claims where player_id = p_user_id) r), '[]'::jsonb),
    'material_forages', coalesce((select jsonb_agg(to_jsonb(r)) from (select owner_id, day, material, foraged_at from public.material_forages where owner_id = p_user_id) r), '[]'::jsonb),
    'site_lures', coalesce((select jsonb_agg(to_jsonb(r)) from (select owner_id, biome, tiers, expires_at, created_at from public.site_lures where owner_id = p_user_id) r), '[]'::jsonb),
    'den_fixtures', coalesce((select jsonb_agg(to_jsonb(r)) from (select owner_id, tribe_id, kind, strength, placed_at, expires_at from public.den_fixtures where owner_id = p_user_id) r), '[]'::jsonb),
    'player_items', coalesce((select jsonb_agg(to_jsonb(r)) from (select user_id, item_id, quantity, first_at from public.player_items where user_id = p_user_id) r), '[]'::jsonb),
    'trades', coalesce((select jsonb_agg(to_jsonb(r)) from (select user_id, request_id, sku, price, outcome, created_at from public.trades where user_id = p_user_id) r), '[]'::jsonb),
    'activity_events', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, kind, tribe, data, created_at from public.activity_events where player_id = p_user_id) r), '[]'::jsonb),
    'season_renown_days', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, day, renown from public.season_renown_days where player_id = p_user_id) r), '[]'::jsonb),
    'player_titles', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, season_number, kind, title, awarded_at from public.player_titles where player_id = p_user_id) r), '[]'::jsonb),
    'trainer_titles', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, title_id, earned_at from public.trainer_titles where player_id = p_user_id) r), '[]'::jsonb),
    'creature_releases', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, creature_id, species_id, biome, shells, released_at, created_at from public.creature_releases where player_id = p_user_id) r), '[]'::jsonb),
    'event_grants', coalesce((select jsonb_agg(to_jsonb(r)) from (select user_id, grant_key, event_id, kind, item_id, quantity, granted_at from public.event_grants where user_id = p_user_id) r), '[]'::jsonb),
    'village_claims', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, utc_day, bucket16, claimed_at from public.village_claims where player_id = p_user_id) r), '[]'::jsonb),
    'village_donations', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, utc_day, bucket16, shells, donated_at from public.village_donations where player_id = p_user_id) r), '[]'::jsonb),
    'world_boss_strikes', coalesce((select jsonb_agg(to_jsonb(r)) from (select id, player_id, week, damage, created_at from public.world_boss_strikes where player_id = p_user_id) r), '[]'::jsonb),
    'wild_action_days', coalesce((select jsonb_agg(to_jsonb(r)) from (select player_id, day, actions from public.wild_action_days where player_id = p_user_id) r), '[]'::jsonb),
    'training_weights_refunds', v_refunds,
    'rate_limit_windows', coalesce((select jsonb_agg(to_jsonb(r)) from (select key, window_start, hits from public.rate_limit_windows where key = 'acct:' || p_user_id::text or key like 'acct:' || p_user_id::text || ':%') r), '[]'::jsonb)
  )
  );
end;
$$;

revoke execute on function public.account_export(uuid)
  from public, anon, authenticated;
grant execute on function public.account_export(uuid) to service_role;

-- Clan departure + text-keyed counters, one transaction, before the Worker
-- deletes the auth user. leave_clan is the same succession/disband path a
-- player leaving by hand takes (0028); without it the clan_members cascade
-- would leave a leaderless clan, stale counters, and a sole-member clan
-- reserving its name forever.
create or replace function public.account_prepare_delete(p_user_id uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clan jsonb;
begin
  if p_user_id is null or p_now is null then
    raise exception 'account_prepare_delete: user and now are required'
      using errcode = 'invalid_parameter_value';
  end if;
  v_clan := public.leave_clan(p_user_id, p_now);
  delete from public.rate_limit_windows
   where key = 'acct:' || p_user_id::text
      or key like 'acct:' || p_user_id::text || ':%';
  return jsonb_build_object('clan', v_clan);
end;
$$;

revoke execute on function public.account_prepare_delete(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.account_prepare_delete(uuid, timestamptz) to service_role;
