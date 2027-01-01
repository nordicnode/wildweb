-- Titles and milestones ledger (cohesion work, ADR-0260).
--
-- One row per title a trainer has earned, kept the first time it was earned.
-- Title definitions and the plain-words view live in shared/src/titles.ts; the
-- Worker decides which titles the facts earn and records them here, and the
-- database never trusts a client list. Additive only: a player with no row has
-- earned no title yet, and `profile.title` keeps working for the Trader's paid
-- titles (ADR-0151).
--
-- Deploy order: apply 0084 before the Worker that ships ADR-0260 (the new
-- Worker calls `note_trainer_titles` and `trainer_titles_list`).

create table public.trainer_titles (
  player_id uuid not null references public.profiles (id) on delete cascade,
  title_id text not null check (title_id ~ '^[a-z0-9-]{2,40}$'),
  earned_at timestamptz not null default now(),
  primary key (player_id, title_id)
);

alter table public.trainer_titles enable row level security;

revoke all on table public.trainer_titles from public, anon, authenticated;
grant all on table public.trainer_titles to service_role;

-- Records newly earned titles. The first time a title is earned wins: a
-- later call never moves `earned_at` and never fails. Returns the ids that were
-- newly recorded, in the order given.
create function public.note_trainer_titles(
  p_user_id uuid,
  p_title_ids text[] default '{}'::text[],
  p_now timestamptz default now()
)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_added text[] := '{}'::text[];
begin
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return v_added;
  end if;
  if p_title_ids is null or cardinality(p_title_ids) = 0 then
    return v_added;
  end if;
  if cardinality(p_title_ids) > 64 then
    return v_added;
  end if;
  foreach v_id in array p_title_ids loop
    if v_id is null or v_id !~ '^[a-z0-9-]{2,40}$' then
      continue;
    end if;
    insert into public.trainer_titles (player_id, title_id, earned_at)
    values (p_user_id, v_id, coalesce(p_now, now()))
    on conflict (player_id, title_id) do nothing;
    if found then
      v_added := v_added || v_id;
    end if;
  end loop;
  return v_added;
end;
$$;

-- The player's earned titles with the time each was recorded, oldest first.
create function public.trainer_titles_list(p_user_id uuid)
returns table (title_id text, earned_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select t.title_id, t.earned_at
  from public.trainer_titles t
  where t.player_id = p_user_id
  order by t.earned_at asc, t.title_id asc;
$$;

revoke all on function public.note_trainer_titles(uuid, text[], timestamptz) from public, anon, authenticated;
revoke all on function public.trainer_titles_list(uuid) from public, anon, authenticated;
grant execute on function public.note_trainer_titles(uuid, text[], timestamptz) to service_role;
grant execute on function public.trainer_titles_list(uuid) to service_role;
