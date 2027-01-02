-- Wildweb gifting (ADR-0575): one material gift a day to a clanmate.
--
--   material_gifts  the daily ledger: one row per sender per UTC day (the
--                   primary key is the cap). Count-only: material and count,
--                   no site data ever (ADR-0043).
--
-- gift_material locks both profiles in id order (no deadlock between two
-- players gifting each other), checks same clan, both accounts old enough,
-- the ledger, the sender's balance and the recipient's material cap (1000,
-- shared GIFT.materialCap), then moves the counts in profiles.materials
-- atomically. A gift that would pass the cap is refused recipient_full:
-- overflow is never silently destroyed and the daily gift stays unused.

create table public.material_gifts (
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  material text not null check (material ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and char_length(material) <= 32),
  count int not null check (count between 1 and 5),
  gifted_at timestamptz not null,
  primary key (sender_id, day),
  check (sender_id <> recipient_id)
);

alter table public.material_gifts enable row level security;

revoke all on table public.material_gifts from public, anon, authenticated;
grant all on table public.material_gifts to service_role;

create function public.gift_material(
  p_user_id uuid,
  p_recipient_id uuid,
  p_material text,
  p_count int,
  p_day date,
  p_daily_cap int,
  p_max_count int,
  p_min_account_age_days int,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sender public.profiles;
  v_recipient public.profiles;
  v_balance int;
  v_recipient_balance int;
  v_today int;
begin
  if p_count is null or p_count < 1
     or p_daily_cap is null or p_daily_cap < 1
     or p_max_count is null or p_max_count < 1
     or p_min_account_age_days is null or p_min_account_age_days < 0
     or p_material is null or p_material !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if p_count > p_max_count then
    return jsonb_build_object('outcome', 'too_big');
  end if;
  if p_user_id = p_recipient_id then
    return jsonb_build_object('outcome', 'self_gift');
  end if;

  -- Lock both profiles in id order so opposite gifts cannot deadlock.
  perform 1 from public.profiles
   where id in (p_user_id, p_recipient_id)
   order by id
   for update;
  select * into v_sender from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'profile_missing');
  end if;
  select * into v_recipient from public.profiles where id = p_recipient_id;
  if not found then
    return jsonb_build_object('outcome', 'recipient_missing');
  end if;

  if not exists (
    select 1
      from public.clan_members a
      join public.clan_members b on b.clan_id = a.clan_id
     where a.player_id = p_user_id
       and b.player_id = p_recipient_id
  ) then
    return jsonb_build_object('outcome', 'not_clanmate');
  end if;

  if v_sender.created_at > p_now - make_interval(days => p_min_account_age_days)
     or v_recipient.created_at > p_now - make_interval(days => p_min_account_age_days) then
    return jsonb_build_object('outcome', 'account_too_new');
  end if;

  select count(*) into v_today
    from public.material_gifts
   where sender_id = p_user_id
     and day = p_day;
  if v_today >= p_daily_cap then
    return jsonb_build_object('outcome', 'daily_cap');
  end if;

  v_balance := coalesce((v_sender.materials ->> p_material)::int, 0);
  if v_balance < p_count then
    return jsonb_build_object('outcome', 'insufficient');
  end if;

  v_recipient_balance := coalesce((v_recipient.materials ->> p_material)::int, 0);
  if v_recipient_balance + p_count > 1000 then
    return jsonb_build_object('outcome', 'recipient_full');
  end if;

  insert into public.material_gifts (sender_id, recipient_id, day, material, count, gifted_at)
  values (p_user_id, p_recipient_id, p_day, p_material, p_count, p_now);

  update public.profiles
     set materials = jsonb_set(materials, array[p_material], to_jsonb(v_balance - p_count), true)
   where id = p_user_id;

  update public.profiles
     set materials = jsonb_set(
           materials,
           array[p_material],
           to_jsonb(v_recipient_balance + p_count),
           true)
   where id = p_recipient_id;

  return jsonb_build_object(
    'outcome', 'gifted',
    'material', p_material,
    'count', p_count,
    'balance', v_balance - p_count
  );
end;
$$;

revoke execute on function public.gift_material(uuid, uuid, text, int, date, int, int, int, timestamptz)
  from public, anon, authenticated;
grant execute on function public.gift_material(uuid, uuid, text, int, date, int, int, int, timestamptz)
  to service_role;
