-- Quests 2.0: material rewards on claim (ADR-0255).
--
-- Re-creates public.quest_claim from its latest definition (0044, training
-- points) and adds one delta: a quest may pay a material with its claim. The
-- material is granted in the same transaction through grant_material (0046), so
-- a repeat claim (outcome already_claimed) grants nothing, and the claim row
-- records the material that was paid.
--
-- No table changes. All arguments keep their defaults and order, so an old
-- Worker keeps calling quest_claim and simply pays no material.

drop function public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int
);

create function public.quest_claim(
  p_user_id uuid,
  p_period_kind text,
  p_period int,
  p_slot int,
  p_template_id text,
  p_shells int,
  p_energy int,
  p_xp int,
  p_egg_species text,
  p_day int,
  p_now timestamptz,
  p_daily_slots int default 3,
  p_streak_days int default 7,
  p_bonus_shells int default 100,
  p_bonus_egg_species text default null,
  p_energy_cap int default 12,
  p_tp int default 0,
  p_material text default null,
  p_material_count int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_existing public.quest_claims;
  v_reward jsonb;
  v_streak public.quest_streaks;
  v_bonus jsonb := null;
  v_claimed_today int;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_period_kind not in ('daily', 'weekly')
     or p_shells < 0 or p_energy < 0 or p_xp < 0 or p_xp > 200
     or p_tp < 0 or p_tp > 3
     or (p_material is not null and p_material_count < 1)
     or p_material_count < 0 or p_material_count > 3
     or p_slot < 0 or p_slot >= p_daily_slots then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select * into v_existing from public.quest_claims
   where player_id = p_user_id and period_kind = p_period_kind
     and period = p_period and slot = p_slot;
  if found then
    select * into v_streak from public.quest_streaks where player_id = p_user_id;
    return jsonb_build_object(
      'outcome', 'already_claimed',
      'reward', v_existing.reward,
      'template_id', v_existing.template_id,
      'shells', v_profile.shells,
      'energy', v_profile.energy,
      'energy_updated_at', v_profile.energy_updated_at,
      'streak', case when v_streak.player_id is null then null else jsonb_build_object(
        'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
    );
  end if;

  v_reward := jsonb_build_object(
    'shells', p_shells, 'energy', p_energy, 'xp', p_xp, 'tp', p_tp,
    'egg_species', p_egg_species,
    'material', case when p_material is null then null
                     else jsonb_build_object('id', p_material, 'count', p_material_count) end);
  insert into public.quest_claims
    (player_id, period_kind, period, slot, template_id, reward, claimed_at)
  values (p_user_id, p_period_kind, p_period, p_slot, p_template_id, v_reward, p_now);

  update public.profiles set shells = shells + p_shells where id = p_user_id;
  perform public.quest_grant_energy(p_user_id, p_energy, p_now, p_energy_cap);
  if p_material is not null and p_material_count > 0 then
    perform public.grant_material(p_user_id, p_material, p_material_count, p_now);
  end if;
  if p_egg_species is not null then
    insert into public.eggs (owner_id, species_id, domain, found_at)
    values (p_user_id, p_egg_species,
            'quest:' || case when p_period_kind = 'daily' then 'd' else 'w' end || p_period,
            p_now);
  end if;

  -- A streak day: every daily slot of today claimed (mirrors advanceStreak).
  if p_period_kind = 'daily' and p_period = p_day then
    select count(*) into v_claimed_today from public.quest_claims
     where player_id = p_user_id and period_kind = 'daily' and period = p_day;
    if v_claimed_today >= p_daily_slots then
      insert into public.quest_streaks (player_id) values (p_user_id)
      on conflict (player_id) do nothing;
      select * into v_streak from public.quest_streaks where player_id = p_user_id for update;
      if v_streak.last_day is distinct from p_day then
        update public.quest_streaks
           set current = case when last_day = p_day - 1 then current + 1 else 1 end,
               best = greatest(best, case when last_day = p_day - 1 then current + 1 else 1 end),
               last_day = p_day
         where player_id = p_user_id
         returning * into v_streak;
        if v_streak.current % p_streak_days = 0 then
          update public.quest_streaks set bonuses = bonuses + 1 where player_id = p_user_id;
          update public.profiles set shells = shells + p_bonus_shells where id = p_user_id;
          if p_bonus_egg_species is not null then
            insert into public.eggs (owner_id, species_id, domain, found_at)
            values (p_user_id, p_bonus_egg_species, 'quest:streak:' || p_day, p_now);
          end if;
          v_bonus := jsonb_build_object(
            'days', v_streak.current, 'shells', p_bonus_shells, 'egg_species', p_bonus_egg_species);
        end if;
      end if;
    end if;
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  select * into v_streak from public.quest_streaks where player_id = p_user_id;
  return jsonb_build_object(
    'outcome', 'claimed',
    'reward', v_reward,
    'template_id', p_template_id,
    'bonus', v_bonus,
    'shells', v_profile.shells,
    'energy', v_profile.energy,
    'energy_updated_at', v_profile.energy_updated_at,
    'streak', case when v_streak.player_id is null then null else jsonb_build_object(
      'current', v_streak.current, 'best', v_streak.best, 'last_day', v_streak.last_day) end
  );
end;
$$;

revoke execute on function public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int
) from public, anon, authenticated;
grant execute on function public.quest_claim(
  uuid, text, int, int, text, int, int, int, text, int, timestamptz, int, int, int, text, int, int, text, int
) to service_role;
