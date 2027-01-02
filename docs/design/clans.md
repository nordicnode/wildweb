# Clans (design, 2026-12-31; status truth-up 2027-01-01)

Mikey (2026-12-31 12:08): "more ways to allow cooperative and competitive play, especially in regards to clans." Lead decisions below (Hark, lead dev); revisit as the player base grows.

> **Status (2027-01-01, against `main` `5f6f089`).** Phase 1 (clans v0) is
> built and merged, plus warband goals. This box is the honest map; the
> Decisions and Phases sections below are Hark's original text, unchanged in
> substance. "On main" means merged code, not proof a migration is applied to
> the live database (see Open questions).
>
> **Live on main**
>
> - **Core (ADR-0119, migration 0028, PR #97):** `clans`, `clan_members`,
>   `clan_weeks`, `clan_reward_claims`, `landmark_names` tables;
>   `profiles.clan_left_at`; `blight_heart_contributions.clan_id`. Pure rules
>   in `shared/src/clans.ts` (`CLAN` constants, brackets, curated names from
>   `data/clan-names.json`, weekly-goal rotation/targets/tiers), mirrored in
>   SQL; Worker routes in `server/src/clans.ts` (`registerClanRoutes`, wired
>   in `server/src/app.ts`); clan in `GET /me`; text clan card in the side
>   panel (`extension/src/panel/tribe.ts` `renderClan`, copy helpers in
>   `extension/src/clans.ts`, error copy in `extension/src/error-copy.ts`).
> - **Weekly clan goal:** one seeded goal per week from existing counters
>   (cleanse/heart/catch/scout/guard/tend, plus `yield` since ADR-0180),
>   log-scaled target, 3 tiers paying Shells + the week's material, egg at
>   tier 3. Contributions are noted best-effort after verified actions
>   (`noteClan` call sites: scout/guard in `server/src/app.ts`, catch in
>   `server/src/encounters.ts`, tend in `server/src/tend.ts`, cleanse/heart
>   in `server/src/blight.ts`, den yield in migration 0062).
> - **Warband goals (ADR-0180, migration 0062):** each warband also has a
>   smaller seeded weekly goal (`clan_warband_weeks`, `clan_warband_claims`,
>   `POST /clans/warband/claim`) paying every member who claims; shown on the
>   clan card under the clan goal.
> - **Claim fairness (ADR-0184, migration 0085):** goal/warband claims are
>   unique per player per week (not per clan), so clan-hopping cannot
>   double-claim; a reached warband target stays fixed for the week.
> - **Blight Heart clan credit:** strikers in a clan 24 h+ are grouped by
>   clan, ranked per active member in size brackets and overall; the top
>   clan names the cleansed region from curated words into `landmark_names`
>   (also on Heart strikes, migration 0072). Credit and named-region lines
>   render in the side panel/Hub Blight views; `GET /landmarks` serves the
>   names. Map tiles carry a featured clan per den (`dens.map_clan`,
>   migration 0041).
> - **Scale rules as designed:** 5,000 soft cap, warbands of 12 with
>   auto-join into the first open warband (first member of a new warband is
>   its captain), officer cap 1 per 50 (min 1), leader succession after
>   14 days inactive in the hourly `clan_tick()` (called from
>   `world_tick()`), aggregate counters, paginated/searchable roster,
>   summary returns top 5 contributors and up to 10 named regions, never the
>   full roster. Tests: `shared/test/clans.test.ts`,
>   `server/test/clans.test.ts`, `server/test/clans-adapter.test.ts`,
>   `extension/test/clans.test.ts`, `supabase/test/clans.test.ts`,
>   `supabase/test/clan-goals.test.ts`, `supabase/test/clan-claims*.test.ts`.
>
> **Partial**
>
> - **Banner/crest:** every clan has a `banner_seed` served by the API, but
>   nothing renders it — no procedural banner generator or crest yet
>   (Hark's art, as planned). The clan card is text-only.
> - **Named regions on the map:** names are stored and listed in text, but
>   there is no permanent map label style for `landmark_names` yet (Hark).
> - **Clan hall:** the card's "Clan hall" is a text summary (rank, top
>   contributors, named regions), not the growing lair of phase 3. There is
>   no Hub Clan tab (removed, ADR-0083); clans live in the side panel.
> - **Roster controls:** leader/officer can move a member to the next
>   warband and the leader can set ranks from the roster; there is no
>   pick-any-warband control, kick, invite, or leadership hand-over button
>   (succession is automatic only).
> - **Solo path:** solo players earn through quests/streaks as before, but
>   there is no explicit solo equivalent of the clan/warband goal tiers, so
>   "matching path to rewards" is only loosely true (see Open questions).
> - **Copy:** the card still says "weekly rate … per active", which the
>   plain-words pass flagged for a follow-up (HANDOFF, ADR-0240 entry).
>
> **Unbuilt** (phases 2–4 below): preset pings/emotes, clan den network and
> strongholds, gifting, async 3v3 ladder, clan treasury, clan hall lair,
> clan wars (designed in `docs/design/clan-wars.md`, board task #3;
> Hark decided all nine open questions on PR #313 — ADR-0700; continuous
> weeks in v1, no season layer until Seasons v1). A phase-2 implementation
> exists on the unmerged branch `origin/feat/clans-v1-network` (den
> network/strongholds ADR-0181, preset pings ADR-0182, migration 0063 —
> that number is still a gap on main); it is reference only, ~108 commits
> behind main. Hark's route (PR #313): the first build slice revives its
> ideas, re-specced to the strict-majority banner rule, on a fresh branch
> from main — not a wholesale revival. The older
> `docs/clans-v0`, `docs/clans-scale` and `feat/clans-v0` branches are the
> already-merged design/v0 work; do not revive them.

## Today (as of the original design, 2026-12-31)
Three tribes (mossborn, emberclaw, tidewalkers), picked at signup. Dens belong to the tribe; any tribemate can guard (3 posts each); battle v2 den fights already put creatures from different tribemates side by side (3 defenders). Blight Hearts are tribe-wide co-op with one HP pool. Everything else is solo.

## Decisions
- Clans live **inside one tribe**; no cross-tribe clans.
- **Clans must scale to thousands of members** (Mikey, 2026-12-31 12:12). No small roster cap; a soft cap (e.g. 5,000) only as an abuse guard. Design for it from v0:
  - **Warbands:** a clan is split into warbands of up to ~12 for day-to-day coordination (pings, den rosters, small goals). Members auto-join an open warband; officers can move people. Big clans feel like a nation, warbands feel like a crew.
  - **Ranks:** leader, officers (cap ~1 per 50 members), warband captains, members. Leadership passes on after 14 days inactive.
  - **Scale-safe data:** goals and scores are aggregate counters updated by increments (no per-member fan-out, no N+1); rosters are paginated and searchable; `GET /clans/:id` returns summary + top contributors, never the full roster; clan totals cached per hour in `world_tick()`.
  - **Fair competition across sizes:** clan rankings use per-active-member rates and size brackets, and weekly goals scale with active members (log-scaled), so a 30-player clan can still win its bracket; huge clans score on totals in their own bracket.
  - **Contribution caps** per member per day so alts or bots can't carry a clan.
- Names are built from **curated word lists** (no free text, ~0 moderation). Banner = seeded procedural pixel parts (Hark draws the generator).
- Founding costs 0 energy. Roles as above.
- Anti-abuse: account 3+ days old to found/join; 24 h cooldown after leaving; contributions count after 24 h in the clan; per-member daily cap on goal contribution.
- Solo players keep a matching path to rewards (solo goals); nothing gameplay-critical is clan-only.
- Privacy (ADR-0043): clan views never show which sites a clanmate browses; wild-den clan presence is a count, never names; pings point only at curated landmarks or the clan's own dens.

## Phases
1. **Clans v0 (code agent, after B4):** `clans`, `clan_members` tables; `POST /clans`, `/clans/join`, `/clans/leave`, `GET /clans/:id`; clan in `/me`; text clan card. **Weekly clan goal** (one seeded goal from existing counters, 3 reward tiers in Shells/eggs; one `clan_week` row). **Clan credit on Blight Hearts** (group contributors by clan, rank per active member in size brackets; top clan names the cleansed region from word lists → permanent map label, `landmark_names` table). Hark: banner generator, crest, label style.
2. **Next:** preset pings/emotes (`clan_pings` ring buffer of 50, ~12 icons); clan den network (banner on dens mostly guarded by clanmates; 3+ nearby = stronghold — no separate +10% buff, a stronghold scores 1.5× hold points in clan wars, ADR-0700); gifting eggs/materials to clanmates (1/day, 3-day account age, not in first 24 h). Hark: emote icons, lair banner pole.
3. **After doubles and materials:** async 3v3 ladder vs saved ghost squads (no KOs, weekly cosmetic rank); clan treasury (Task 15 materials); clan hall lair that grows with weekly activity.
4. **When ~6+ clans exist:** clan wars / territory seasons (weekly score from den flips and hold time per member, diminishing repeat flips, same-tribe clans can't score off each other, truce windows). Roaming titan raids wait on the titans brand policy.

## As built (v0 + warband goals): data model

Postgres owns every rule under row locks; the Worker validates shapes and
presents camelCase views. All clan tables are RLS-enabled, service-role only.

| Table | Key fields |
|---|---|
| `clans` | `id`, `tribe_id`, curated `name` (unique per tribe), `banner_seed` (32 hex), `created_by/at`, cached `member_count`/`active_members` (1–5,000), `cached_at` |
| `clan_members` | `player_id` (PK — one clan per player), `clan_id`, `rank` (leader/officer/captain/member, one leader per clan), `warband` (1–1000), `joined_at`, `last_active_at`, `week`/`week_points`, `total_points`, `day_index`/`day_points` (0–20 daily cap) |
| `clan_weeks` | (`clan_id`, `week`) PK, aggregate `progress`, frozen `target` |
| `clan_warband_weeks` | (`clan_id`, `warband`, `week`) PK, aggregate `progress`, `target` (fixed once reached, ADR-0184) |
| `clan_reward_claims` | unique (`player_id`, `week`, `tier` 1–3); `clan_id` records where claimed |
| `clan_warband_claims` | unique (`player_id`, `week`); `clan_id`/`warband` record where claimed |
| `landmark_names` | unique `cell`, `biome`, curated `name`, `clan_id`/`clan_name`, `heart_id`, `week` |
| `profiles.clan_left_at` | leave timestamp driving the 24 h join cooldown |
| `blight_heart_contributions.clan_id` | clan credited for a Heart strike (member 24 h+) |

Constants live in `shared/src/clans.ts` `CLAN` and are mirrored in SQL:
5,000 cap, warband 12, officer 1/50, leader inactive 14 d, account age 3 d,
leave cooldown 24 h, contribution/reward delay 24 h, daily cap 20, active
window 7 d, roster page 25 (max page 200), list page 20, top contributors 5,
named regions 10. Size brackets: small 1–30, medium 31–100, large 101–500,
huge 501+. Weekly target = base × (floor(log2(active)) + 1); tiers at
25/60/100% pay 30/60/100 Shells + 2/4/6 of the week's material, egg at
tier 3; warband goal pays 25 Shells + 3 material per claiming member.
(These numbers are the shipped ADR-0119/0180 values, recorded here so the
next phase does not re-decide them by accident.)

## As built: endpoints

All require auth + rate limit (`server/src/clans.ts`); errors are
`{ error: { code, message } }` with plain-words client copy in
`extension/src/error-copy.ts`.

| Route | Request | Success | Notable errors |
|---|---|---|---|
| `GET /clans?q=&page=` | — | `{ page, pageSize, total, clans[] }` (own tribe, with bracket/rank/rate/goal) | `tribe_required`, `profile_required` |
| `POST /clans` | `{ name? }` curated name, else server picks from choices | 201 `{ outcome: "created", clan, cooldownUntil }` | `invalid_name` 400, `name_taken`/`already_in_clan` 409, `account_too_new` 403 |
| `POST /clans/join` | `{ clanId }` | `{ outcome: "joined", clan, cooldownUntil }` | `leave_cooldown` 409 (+`retryAt`, `Retry-After`), `wrong_tribe`, `clan_full`, `clan_not_found` 404, `account_too_new` 403 |
| `POST /clans/leave` | — | `{ outcome: "left", disbanded, clanId, successorId, cooldownUntil }` | `not_in_clan` |
| `GET /clans/:id` | — | `{ clan (+bracket, rankInBracket, rateBp), goal, topContributors[≤5], namedRegions[≤10], me }` — never the roster | `clan_not_found` 404 |
| `GET /clans/:id/roster?q=&page=` | members only | `{ page, pageSize: 25, total, members[] }` (display name, rank, warband, week points, active/away) | `not_member` 403 |
| `POST /clans/goal/claim` | `{ tier: 1–3 }` | `{ outcome: claimed\|already_claimed, tier, reward { shells, material, materialCount, eggSpecies }, shells }` | `clan_goal_incomplete` 409 (+progress/threshold), `too_new`, `invalid_clan_tier` 400 |
| `POST /clans/warband/claim` | — | `{ outcome, warband, reward, shells }` | `clan_warband_incomplete` 409, `too_new` |
| `POST /clans/members` | `{ playerId, rank?, warband? }` | `{ outcome: "updated", playerId, rank, warband }` | `forbidden` 403, `leader_locked`, `warband_full`, `officer_cap`, `captain_taken`, `member_not_found` 404 |
| `GET /landmarks` | — | `{ landmarks[] }` (name, cell, biome, clan, week), cached 5 min | — |
| `GET /me` | — | includes `clan` (summary + goal + warband goal) and `clanCooldownUntil` | — |

Scale-safe shape, as designed: goal progress is one aggregate row per clan
(and per warband) incremented by `note_clan_activity`, which enforces the
24 h delay and 20/day cap in SQL; rankings read the cached
`member_count`/`active_members` refreshed hourly by `clan_tick()`; roster
and list are paginated with search capped at 80 chars; no endpoint fans out
per member. Privacy: no clan payload carries a site, domain or URL — only
curated clan/region names, display names, ranks, warbands and aggregates
(ADR-0043). The card says so in plain words: "Clan views never show which
sites a clanmate browses."

## Next phase: spec gaps to settle before building

Phase 2 is the next slice. Decided (Hark, PR #313, ADR-0700): the first
build slice revives the ideas of the unmerged `feat/clans-v1-network`
branch (ADR-0181/0182 there) on a fresh branch from main, re-specced to
the banner rule **strict majority of active guards**; stronghold = 3+
banner dens in the 3×3 cells, scoring 1.5× hold points in clan wars with
no separate +10% buff. Ping ring buffer of 50 with ~12 preset icons and
gifting 1/day with 3-day account age and not in the first 24 h stand as
designed; the branch's ping rules (Hold/Help/Strike at a landmark or own
den, rate limits, Log surfacing) are the starting point for that slice.
Gifting has no branch and no spec beyond the line above: what is giftable
(egg species choice? materials?), whether the receiver must accept,
expiry, and anti-alt checks beyond age/cooldown are all open. Phase 4 war
scoring is now decided in `docs/design/clan-wars.md` (ADR-0700; starting
weights gated on the board #15 economy sim). Phase 3 (ladder scoring,
treasury sinks) still has no numbers and should not be built from this
doc alone.

## Open questions for Hark

1. **Deploy state:** HANDOFF's deploy note predates migrations 0062/0085.
   Are they applied to the live database, and is the matching Worker
   deployed? Until confirmed, "live" above means merged on main.
2. **Phase 2 route — decided (Hark, PR #313, ADR-0700):** revive the
   ideas of `feat/clans-v1-network` (ADR-0181/0182) re-specced to the
   strict-majority banner rule, fresh branch from main, not a wholesale
   revival. Stronghold bonus is 1.5× war hold points, no +10% buff.
3. **Banner + map label art:** `banner_seed` and `landmark_names` are
   served but unrendered. Still yours (generator, crest, label style), and
   where should the banner appear first — clan card, den card, map?
4. **Solo matching path:** is quests/streaks enough, or should solo players
   get a personal weekly goal with tier rewards comparable to clan tiers?
   Any numbers here are an economy call, deliberately not invented in
   this doc. (War weeks are settled: solo players score for their tribe
   on the Titan board — ADR-0700.)
5. **Membership controls:** kick, invite/apply (vs open join), voluntary
   leadership hand-over, and pick-any-warband moves — wanted for v1, and
   who may use each (leader only vs officers/captains)?
6. **Gifting spec** (phase 2): giftable items, accept/expiry, caps beyond
   1/day + age + 24 h, and Log/notification surfacing.
7. **Copy:** replace "weekly rate … per active" on the clan card with
   plain words (e.g. points per active member this week) — wording yours.
