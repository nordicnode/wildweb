-- Wildweb clan den network and preset pings (ADR-0181, ADR-0182; clans.md phase 2).
-- A den flies a clan's banner when one clan holds more than half of its active
-- guards; three or more banner dens of that clan in the map cells around a den
-- make a stronghold (+10% stats for its guards in a den challenge, applied by
-- the Worker). Pings are preset only ("hold", "help", "strike") at a curated
-- landmark or one of the six den labels: no free text, no domain, no den key.
-- A ping is recorded through the shared activity_event_add writer (kind
-- 'clan_ping', a world event) so the activity Log shows it with the existing
-- caps; Clan v0 anti-abuse delays still apply (24 h in the clan, 1 ping per
-- member per 10 min, 6 per clan per hour, 50 kept per clan).
-- Deploy order: apply 0063 before the Worker that ships ADR-0181/0182.

-- ---------------------------------------------------------------------------
-- The activity Log accepts one new kind, 'clan_ping' (additive: same rows,
-- same writer, same caps; only the allowed kind list grows).

alter table public.activity_events drop constraint if exists activity_events_kind_check;
alter table public.activity_events
  add constraint activity_events_kind_check check (kind in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'control_changed', 'event_start', 'clan_ping'
  ));

create or replace function public.activity_event_add(
  p_player_id uuid,
  p_kind text,
  p_tribe text,
  p_data jsonb,
  p_created_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
begin
  if p_kind is null or p_kind not in (
    'den_held', 'den_taken', 'den_yield',
    'heart_broken', 'control_changed', 'event_start', 'clan_ping'
  ) then
    raise exception 'unknown activity kind';
  end if;
  if jsonb_typeof(v_data) <> 'object' or octet_length(v_data::text) > 512 then
    raise exception 'activity data must be a small object';
  end if;
  if p_player_id is not null then
    perform 1 from public.profiles where id = p_player_id;
    if not found then
      raise exception 'profile % does not exist', p_player_id
        using errcode = 'foreign_key_violation';
    end if;
  end if;
  insert into public.activity_events (player_id, kind, tribe, data, created_at)
  values (p_player_id, p_kind, p_tribe, v_data, coalesce(p_created_at, now()))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Clan den network

-- The clan whose banner flies on a den: the clan of more than half of its
-- active guards (posted within 72 h), or null. Mirrors CLAN_NETWORK.bannerShareBp.
create function public.clan_den_banner(p_domain text, p_now timestamptz)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  with guards as (
    select g.player_id
      from public.den_guards g
     where g.den_domain = p_domain
       and g.posted_at > p_now - interval '72 hours'
  ), total as (
    select count(*)::int as n from guards
  ), by_clan as (
    select cm.clan_id, count(*)::int as n
      from guards g
      join public.clan_members cm on cm.player_id = g.player_id
     group by cm.clan_id
  )
  select b.clan_id
    from by_clan b, total t
   where b.n * 10000 >= 5001 * t.n
   order by b.n desc, b.clan_id::text asc
   limit 1;
$$;

-- Everything a den card and the challenge need: the banner clan, the guard
-- counts and whether this den is part of that clan's stronghold (3+ banner
-- dens in the 3x3 map cells around it). Never a domain, den key or player id.
create function public.clan_den_network(p_domain text, p_now timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total int := 0;
  v_clan uuid;
  v_guards int := 0;
  v_name text;
  v_seed text;
  v_cell int;
  v_col int;
  v_row int;
  v_nearby int := 0;
begin
  select count(*)::int into v_total
    from public.den_guards g
   where g.den_domain = p_domain
     and g.posted_at > p_now - interval '72 hours';
  v_clan := public.clan_den_banner(p_domain, p_now);
  if v_clan is null or v_total = 0 then
    return jsonb_build_object(
      'clan_id', null, 'clan_name', null, 'banner_seed', null,
      'guards', 0, 'total_guards', v_total, 'banner', false,
      'nearby_dens', 0, 'stronghold', false
    );
  end if;
  select c.name, c.banner_seed into v_name, v_seed from public.clans c where c.id = v_clan;
  if v_name is null then
    return jsonb_build_object(
      'clan_id', null, 'clan_name', null, 'banner_seed', null,
      'guards', 0, 'total_guards', v_total, 'banner', false,
      'nearby_dens', 0, 'stronghold', false
    );
  end if;
  select count(*)::int into v_guards
    from public.den_guards g
    join public.clan_members cm on cm.player_id = g.player_id
   where g.den_domain = p_domain
     and g.posted_at > p_now - interval '72 hours'
     and cm.clan_id = v_clan;
  select d.cell into v_cell from public.dens d where d.domain = p_domain;
  if v_cell is not null then
    v_col := v_cell % 64;
    v_row := floor(v_cell / 64.0)::int;
    select count(*)::int into v_nearby
      from public.dens d2
     where d2.cell is not null
       and abs((d2.cell % 64) - v_col) <= 1
       and abs(floor(d2.cell / 64.0)::int - v_row) <= 1
       and public.clan_den_banner(d2.domain, p_now) = v_clan;
  else
    v_nearby := 1;
  end if;
  return jsonb_build_object(
    'clan_id', v_clan,
    'clan_name', v_name,
    'banner_seed', v_seed,
    'guards', v_guards,
    'total_guards', v_total,
    'banner', true,
    'nearby_dens', v_nearby,
    'stronghold', v_nearby >= 3
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Preset coordination pings

create table public.clan_pings (
  id bigserial primary key,
  clan_id uuid not null references public.clans (id) on delete cascade,
  player_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('hold', 'help', 'strike')),
  target_kind text not null check (target_kind in ('landmark', 'den')),
  target_label text not null check (char_length(target_label) between 3 and 40),
  created_at timestamptz not null
);

create index clan_pings_clan_idx on public.clan_pings (clan_id, id desc);
create index clan_pings_player_idx on public.clan_pings (player_id, created_at desc);

alter table public.clan_pings enable row level security;
revoke all on table public.clan_pings from public, anon, authenticated;
grant all on table public.clan_pings to service_role;

-- Records one preset ping and, when accepted, one world 'clan_ping' activity
-- event through activity_event_add (so the Log shows it). Target labels are
-- validated against the curated landmark names or the six preset den labels;
-- anything typed by a player is refused.
create function public.clan_ping_add(
  p_user_id uuid,
  p_kind text,
  p_target_kind text,
  p_target_label text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.clan_members;
  v_clan public.clans;
  v_last timestamptz;
  v_recent int;
  v_id bigint;
  v_retry timestamptz;
  v_label text := trim(coalesce(p_target_label, ''));
begin
  if p_kind is null or p_kind not in ('hold', 'help', 'strike') then
    return jsonb_build_object('outcome', 'invalid_kind');
  end if;
  if p_target_kind is null or p_target_kind not in ('landmark', 'den') then
    return jsonb_build_object('outcome', 'invalid_target');
  end if;
  if p_target_kind = 'den' then
    if v_label not in (
      'Swamp den', 'Bazaar den', 'Caverns den', 'Reef den', 'Jungle den', 'Highlands den'
    ) then
      return jsonb_build_object('outcome', 'invalid_target');
    end if;
  else
    if not exists (select 1 from public.landmark_names where name = v_label) then
      return jsonb_build_object('outcome', 'invalid_target');
    end if;
  end if;

  select * into v_member from public.clan_members where player_id = p_user_id;
  if not found then
    return jsonb_build_object('outcome', 'not_in_clan');
  end if;
  if v_member.joined_at > p_now - interval '24 hours' then
    return jsonb_build_object('outcome', 'too_new');
  end if;
  select * into v_clan from public.clans where id = v_member.clan_id;

  select max(created_at) into v_last
    from public.clan_pings
   where player_id = p_user_id;
  if v_last is not null and v_last + interval '10 minutes' > p_now then
    v_retry := v_last + interval '10 minutes';
    return jsonb_build_object(
      'outcome', 'cooldown',
      'retry_at', v_retry
    );
  end if;
  select count(*)::int into v_recent
    from public.clan_pings
   where clan_id = v_clan.id
     and created_at > p_now - interval '1 hour';
  if v_recent >= 6 then
    return jsonb_build_object('outcome', 'rate_limited');
  end if;

  insert into public.clan_pings (clan_id, player_id, kind, target_kind, target_label, created_at)
  values (v_clan.id, p_user_id, p_kind, p_target_kind, v_label, p_now)
  returning id into v_id;

  delete from public.clan_pings
   where clan_id = v_clan.id
     and id not in (
       select id from public.clan_pings
        where clan_id = v_clan.id
        order by id desc
        limit 50
     );

  perform public.activity_event_add(
    null,
    'clan_ping',
    v_clan.tribe_id,
    jsonb_build_object(
      'clan', v_clan.name,
      'ping', p_kind,
      'target_kind', p_target_kind,
      'target', v_label
    ),
    p_now
  );

  update public.clan_members
     set last_active_at = p_now
   where player_id = p_user_id
     and last_active_at < p_now - interval '1 hour';

  return jsonb_build_object(
    'outcome', 'sent',
    'id', v_id,
    'clan_id', v_clan.id,
    'clan_name', v_clan.name,
    'kind', p_kind,
    'target_kind', p_target_kind,
    'target', v_label
  );
end;
$$;

revoke execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.clan_den_banner(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_den_network(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.clan_ping_add(uuid, text, text, text, timestamptz)
  from public, anon, authenticated;

grant execute on function public.activity_event_add(uuid, text, text, jsonb, timestamptz) to service_role;
grant execute on function public.clan_den_banner(text, timestamptz) to service_role;
grant execute on function public.clan_den_network(text, timestamptz) to service_role;
grant execute on function public.clan_ping_add(uuid, text, text, text, timestamptz) to service_role;
