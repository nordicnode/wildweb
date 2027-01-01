-- Query index audit (Backlog B-32, ADR-0455).
--
-- Every hot-path read already had an index, except four filters that scanned
-- the whole table. The audit list and the prefix check live in
-- supabase/test/indexes.test.ts, so a new hot query has to come with an index.
--
--   world_events_source_idx   the hourly sync deletes a source's events first
--                             (world_events_replace_source: where source = ...)
--   world_events_ends_idx     world_tick clears events that ended a week ago
--                             (where ends_at < ...)
--   quest_rerolls_day_idx     quest_cleanup deletes old rerolls by day
--   activity_events_world_idx world rows (player_id is null) read by the Log,
--                             newest first, without an own-rows filter

create index if not exists world_events_source_idx on public.world_events (source);

create index if not exists world_events_ends_idx on public.world_events (ends_at);

create index if not exists quest_rerolls_day_idx on public.quest_rerolls (day);

create index if not exists activity_events_world_idx
  on public.activity_events (id desc)
  where player_id is null;
