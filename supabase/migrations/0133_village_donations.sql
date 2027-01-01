-- Wildweb village donations (living villages, villages.md 6.3, ADR-0538).
--
-- Players give Shells to a village they are standing at; at most 50 Shells per
-- player per UTC day across all villages. Rows store the player, the day, the
-- 16-bit bucket of the peppered den key and the amount — no domain or full den
-- key (ADR-0043). The economy gate fixed rule 8 caps donations at 50 Shells a
-- day; this RPC enforces it and deducts the Shells under the profile lock.
-- Deploy order: apply 0133 before the Worker that ships POST /village/donate.

create table if not exists public.village_donations (
  id bigserial primary key,
  player_id uuid not null references public.profiles (id) on delete cascade,
  utc_day date not null,
  bucket16 text not null check (
    bucket16 ~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
  ),
  shells int not null check (shells > 0 and shells <= 50),
  donated_at timestamptz not null
);

create index if not exists village_donations_day_idx on public.village_donations (player_id, utc_day);
create index if not exists village_donations_donated_at_idx on public.village_donations (donated_at);

alter table public.village_donations enable row level security;

revoke all on table public.village_donations from public, anon, authenticated;
revoke all on sequence public.village_donations_id_seq from public, anon, authenticated;
grant all on table public.village_donations to service_role;
grant all on sequence public.village_donations_id_seq to service_role;

-- village_donate: take up to what is left of the day's 50 Shells and pay it
-- out of the player's purse. Refuses when the purse is short; a donation above
-- the remaining room is trimmed to the room instead of refused.
--
-- `p_village_key` is the chartered village key (a plain curated site key);
-- the Worker passes null for a `wilds:` hashed den (privacy ADR-0043, and C7
-- keeps prosperity rows for chartered villages only). When C7's `villages`
-- table (migration 0127) is present the donation is added to that row's
-- `pending_d` for the next prosperity tick; when it is not (C9 runs on its
-- own) the guard below skips the write, so a donation still succeeds and no
-- dependency is needed to create or call this function. `fort` stays with
-- walls (V6), which also checks the seat den's holding tribe.
create or replace function public.village_donate(
  p_user_id uuid,
  p_utc_day date,
  p_bucket16 text,
  p_shells int,
  p_now timestamptz default now(),
  p_village_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles;
  v_used int;
  v_take int;
  v_shells int;
  v_pending_credited boolean := false;
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  if p_utc_day is null
     or p_now is null
     or p_bucket16 is null
     or p_bucket16 !~ '^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{4}$'
     or p_shells is null
     or p_shells < 1
     or p_shells > 50 then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_village_key is not null
     and (char_length(p_village_key) < 1
          or char_length(p_village_key) > 200
          or p_village_key ~ '^wilds:') then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  select coalesce(sum(shells), 0)::int into v_used
    from public.village_donations
   where player_id = p_user_id and utc_day = p_utc_day;
  if v_used >= 50 then
    return jsonb_build_object('outcome', 'daily_cap', 'donated_today', v_used, 'remaining', 0);
  end if;

  v_take := least(p_shells, 50 - v_used);
  if coalesce(v_profile.shells, 0) < v_take then
    return jsonb_build_object(
      'outcome', 'insufficient_shells',
      'shells', coalesce(v_profile.shells, 0),
      'remaining', 50 - v_used
    );
  end if;

  insert into public.village_donations (player_id, utc_day, bucket16, shells, donated_at)
  values (p_user_id, p_utc_day, p_bucket16, v_take, p_now);

  update public.profiles
     set shells = shells - v_take
   where id = p_user_id
  returning shells into v_shells;

  if p_village_key is not null and to_regclass('public.villages') is not null then
    execute
      'insert into public.villages (key, pending_d, updated_hour)
       values ($1, $2, $3)
       on conflict (key) do update
         set pending_d = public.villages.pending_d + excluded.pending_d'
    using p_village_key,
          v_take,
          floor(extract(epoch from p_now) / 3600)::int;
    v_pending_credited := true;
  end if;

  return jsonb_build_object(
    'outcome', 'donated',
    'spent_shells', v_take,
    'donated_today', v_used + v_take,
    'remaining', 50 - (v_used + v_take),
    'shells', v_shells,
    'pending_credited', v_pending_credited
  );
end;
$$;

revoke execute on function public.village_donate(uuid, date, text, int, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.village_donate(uuid, date, text, int, timestamptz, text)
  to service_role;
