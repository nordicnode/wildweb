-- Wildweb verified wild dens, secret pepper and soft daily cap (ADR-0043).
--
-- Wild den keys are now HMAC-SHA256(WILDS_SECRET_PEPPER, domain), computed by the
-- Worker after it has checked the site exists (DNS-over-HTTPS). The domain itself
-- is never stored. Per-player rows that are not deliberate public game moves keep
-- no site identity at all:
--   * encounter attempts store the den's biome and a 16-bit bucket of a secret
--     hash, enough for "one try per spawn" but useless for saying where a player was;
--   * scout eggs from a wild den remember only the biome ("wilds:<biome>").
-- The daily cap keeps a count per player per UTC day, nothing else.
--
-- Pre-alpha re-key: every wild den keyed with the old PUBLIC pepper (ADR-0027) is
-- pruned. Posted creatures go home first (they are never deleted, rule 1); old
-- wild battle records and every encounter attempt row (48h throwaway) are removed.

-- 1. Prune the old public-pepper wild dens.
update public.creatures c
   set status = 'home'
  from public.den_guards g
 where g.creature_id = c.id
   and g.den_domain like 'wilds:%'
   and c.status = 'posted';

delete from public.dens where domain like 'wilds:%';

delete from public.battles where den_domain like 'wilds:%';

delete from public.encounter_attempts;

-- 2. Encounter attempt rows name a biome and a 16-bit bucket only.
alter table public.encounter_attempts
  drop constraint if exists encounter_attempts_den_key_check;

alter table public.encounter_attempts
  add constraint encounter_attempts_den_key_check check (
    den_key ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
  );

-- 3. Eggs from a wild den keep only the biome, never the den key.
update public.eggs
   set domain = 'wilds:' || split_part(domain, ':', 2)
 where domain like 'wilds:%:%';

create function public.eggs_strip_wild_key()
returns trigger
language plpgsql
as $$
begin
  if new.domain like 'wilds:%:%' then
    new.domain := 'wilds:' || split_part(new.domain, ':', 2);
  end if;
  return new;
end;
$$;

create trigger eggs_strip_wild_key
  before insert or update of domain on public.eggs
  for each row execute function public.eggs_strip_wild_key();

-- 4. Soft daily cap: verified wild actions per player per UTC day. UNLOGGED like
-- the rate-limit windows: a lost count only means a few more full-odds rewards.
create unlogged table public.wild_action_days (
  player_id uuid not null,
  day date not null,
  actions integer not null default 1 check (actions >= 0),
  primary key (player_id, day)
);

create index wild_action_days_day_idx on public.wild_action_days (day);

alter table public.wild_action_days enable row level security;

revoke all on table public.wild_action_days from public, anon, authenticated;
grant all on table public.wild_action_days to service_role;

-- Counts one verified wild action atomically and returns the day's total. The
-- stored count stops at 100000 so a hammering client cannot overflow it.
create function public.wild_action_hit(p_user_id uuid, p_day date)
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
  insert into public.wild_action_days as w (player_id, day, actions)
  values (p_user_id, p_day, 1)
  on conflict (player_id, day)
  do update set actions = least(w.actions + 1, 100000)
  returning w.actions into v_actions;
  return v_actions;
end;
$$;

-- Deletes counts for days before p_before; the hourly cron keeps two days.
create function public.wild_action_cleanup(p_before date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  delete from public.wild_action_days where day < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.wild_action_hit(uuid, date) from public, anon, authenticated;
revoke execute on function public.wild_action_cleanup(date) from public, anon, authenticated;
revoke execute on function public.eggs_strip_wild_key() from public, anon, authenticated;
grant execute on function public.wild_action_hit(uuid, date) to service_role;
grant execute on function public.wild_action_cleanup(date) to service_role;
