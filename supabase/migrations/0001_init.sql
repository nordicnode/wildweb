-- Wildweb M1 initial schema.
-- All access goes through the Worker using the Supabase service role (ADR-0004).
-- Species ids are validated in shared/ and the Worker, not here.

create table public.tribes (
  id text primary key,
  name text not null unique,
  colour text not null check (colour ~ '^#[0-9a-fA-F]{6}$')
);

insert into public.tribes (id, name, colour) values
  ('mossborn', 'Mossborn', '#3fa35c'),
  ('emberclaw', 'Emberclaw', '#e0552b'),
  ('tidewalkers', 'Tidewalkers', '#2f8fd8');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  tribe_id text references public.tribes (id),
  tribe_picked_at timestamptz,
  energy int not null default 12 check (energy between 0 and 12),
  energy_updated_at timestamptz not null default now(),
  hatched_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.creatures (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  species_id text not null check (char_length(trim(species_id)) > 0),
  stats jsonb not null check (
    jsonb_typeof(stats) = 'object'
    and stats ? 'vigor' and jsonb_typeof(stats -> 'vigor') = 'number'
    and stats ? 'bite' and jsonb_typeof(stats -> 'bite') = 'number'
    and stats ? 'guard' and jsonb_typeof(stats -> 'guard') = 'number'
    and stats ? 'wits' and jsonb_typeof(stats -> 'wits') = 'number'
  ),
  care int not null default 0 check (care >= 0),
  care_day date,
  status text not null default 'home' check (status in ('home', 'posted', 'ko')),
  ko_until timestamptz,
  created_at timestamptz not null default now()
);

create index creatures_owner_id_idx on public.creatures (owner_id);

-- A player's tribe is picked once and then immutable.
-- The first creature inserted for a profile is that player's starter: the
-- profile's hatched_at is claimed atomically, and any further insert is
-- rejected (M1 has no non-starter acquisition path; M2 can add an explicit
-- starter flag when eggs/gifts land).
create function public.profiles_guard_immutable()
returns trigger
language plpgsql
as $$
begin
  if old.tribe_id is not null and new.tribe_id is distinct from old.tribe_id then
    raise exception 'tribe_id cannot be changed once set'
      using errcode = 'check_violation';
  end if;

  if old.hatched_at is not null and new.hatched_at is distinct from old.hatched_at then
    raise exception 'hatched_at cannot be changed once set'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger profiles_guard_immutable
before update on public.profiles
for each row execute function public.profiles_guard_immutable();

create function public.creatures_claim_starter()
returns trigger
language plpgsql
as $$
declare
  v_hatched_at timestamptz;
begin
  select hatched_at
    into v_hatched_at
    from public.profiles
   where id = new.owner_id
     for update;

  if not found then
    raise exception 'profile % does not exist', new.owner_id
      using errcode = 'foreign_key_violation';
  end if;

  if v_hatched_at is not null then
    raise exception 'player % has already hatched a starter creature', new.owner_id
      using errcode = 'unique_violation';
  end if;

  update public.profiles
     set hatched_at = now()
   where id = new.owner_id;

  return new;
end;
$$;

create trigger creatures_claim_starter
before insert on public.creatures
for each row execute function public.creatures_claim_starter();

alter table public.tribes enable row level security;
alter table public.profiles enable row level security;
alter table public.creatures enable row level security;

-- No policies are defined: clients get no direct access. The Worker uses the
-- service role, which bypasses RLS, and reads/writes exclusively through it.
revoke all on table public.tribes, public.profiles, public.creatures
  from public, anon, authenticated;
grant all on table public.tribes, public.profiles, public.creatures
  to service_role;

alter default privileges in schema public
  revoke all on tables from public, anon, authenticated;
alter default privileges in schema public
  revoke all on sequences from public, anon, authenticated;
alter default privileges in schema public
  revoke all on functions from public, anon, authenticated;
