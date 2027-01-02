# Deploying the Wildweb closed alpha ($0)

This guide takes you from nothing to a working closed alpha: a free Supabase project (database and sign-in), a free Cloudflare Worker (the game API), a free Turnstile widget (bot check at signup), and three extension zips: one to upload to Microsoft Edge Add-ons, one for Chrome testers to load unpacked, and one to upload to Firefox Add-ons (AMO, free; ADR-0032). Plan for about 90 minutes the first time. Nothing here costs money. The distribution plan is in ADR-0026 (docs/DECISIONS.md).

How to read it:

- 🖱️ **You click**: something only you can do in a website (accounts, dashboards, copying keys).
- ⌨️ **You run**: a command you paste into a terminal at the repo root.
- 🤖 **Script**: work a repo script does for you (you only run its command).

Keep a scratch text file (not in the repo) open while you work. Every value you copy goes into it under the name shown in **bold**, and later steps tell you where to paste each one.

## Checklist

Tick these off in order. Each links to its step.

- [ ] 0. Tools installed: Node 24, pnpm, repo cloned, `pnpm install` ([step 0](#0-tools))
- [ ] 1. Supabase project created, all migrations applied, keys copied ([step 1](#1-supabase-project-and-database))
- [ ] 2. Cloudflare account, `workers.dev` subdomain, wrangler logged in ([step 2](#2-cloudflare-account-and-wrangler))
- [ ] 3. Turnstile widget created for the Worker's hostname ([step 3](#3-turnstile-widget))
- [ ] 4. Chrome tester key made with `pnpm extension:key` ([step 4](#4-chrome-tester-key-fixed-extension-id))
- [ ] 5. GitHub and Google sign-in turned on in Supabase ([step 5](#5-sign-in-providers-github-and-google))
- [ ] 6. Worker secrets set and Worker deployed ([step 6](#6-deploy-the-worker))
- [ ] 7. Extension zips built with `pnpm package:extension` ([step 7](#7-build-the-extension-zips))
- [ ] 8. Edge Add-ons: package uploaded, Edge extension id added everywhere ([step 8](#8-edge-add-ons-id-and-final-wiring))
- [ ] 8b. Firefox Add-ons (AMO): package uploaded, Firefox wiring checked ([step 8b](#8b-firefox-add-ons-amo))
- [ ] 9. Smoke test passes ([step 9](#9-smoke-test))

Order matters in one place: **apply the database migrations (step 1) before deploying the Worker (step 6)**. The Worker's rate limiter and daily keep-alive call Postgres functions from migration `0004_rate_limit.sql`, so without them every signed-in action fails.

## What goes where (reference)

| Value | Where it comes from | Goes into |
|---|---|---|
| **SUPABASE_URL** (`https://<ref>.supabase.co`) | Supabase, step 1 | Worker secret `SUPABASE_URL` and `.env.production` as `VITE_SUPABASE_URL` |
| **SUPABASE_PUBLIC_KEY** (`sb_publishable_...` or legacy `anon`) | Supabase, step 1 | `.env.production` as `VITE_SUPABASE_ANON_KEY` only |
| **SUPABASE_SECRET_KEY** (`sb_secret_...` or legacy `service_role`) | Supabase, step 1 | Worker secret `SUPABASE_SERVICE_ROLE_KEY` only. **Never** in `.env.production` or the extension |
| **SUPABASE_JWT_SECRET** | Supabase, step 1 (only if needed) | Worker secret `SUPABASE_JWT_SECRET` |
| **WORKER_URL** (`https://wildweb-server.<subdomain>.workers.dev`) | Cloudflare, step 2 | `.env.production` as `VITE_API_URL`, Turnstile hostname, Supabase Site URL |
| **TURNSTILE_SITE_KEY** | Cloudflare Turnstile, step 3 | Worker secret `TURNSTILE_SITE_KEY` and `.env.production` as `VITE_TURNSTILE_SITE_KEY` |
| **TURNSTILE_SECRET_KEY** | Cloudflare Turnstile, step 3 | Worker secret `TURNSTILE_SECRET_KEY` only |
| **CHROME_ID** and its public key | `pnpm extension:key`, step 4 | `.env.production` (`WILDWEB_CHROME_EXTENSION_KEY`), Worker `EXTENSION_ORIGIN`, Supabase redirect URLs |
| **EDGE_ID** | Partner Center, step 8 | Worker `EXTENSION_ORIGIN`, Supabase redirect URLs |
| **FIREFOX_ID** = `wildweb@nordicnode` (fixed in `extension/build/firefox-manifest.ts`) and **FIREFOX_REDIRECT_HOST** = `73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org` | the repo (printed again by `pnpm package:extension`) | Worker `FIREFOX_EXTENSION_ID`, Supabase redirect URLs |
| **GAME_SEED** | a random string you generate, step 6 | Worker secret `GAME_SEED` |
| **WILDS_SECRET_PEPPER** | a random string you generate (at least 32 characters), step 6 | Worker secret `WILDS_SECRET_PEPPER` only. **Never** in `.env.production` or the extension |

Two env files, two different jobs:

- **Worker secrets** live in Cloudflare (set with `wrangler secret put`). They never touch a file in the repo.
- **`.env.production`** at the repo root holds only the four public `VITE_*` values plus the Chrome tester public key. It is gitignored. The Vite build bakes the `VITE_*` values into the extension, which is why the secret Supabase key must never be in this file (the packaging script refuses if it is).

---

## Deploy order: crew wave migrations

The live database already has migrations 0001–0030 applied (Hark, 2026-12-31). Every migration on `main` after that is part of the crew wave. Apply them **in this file-name order**, one at a time, via step 1's SQL editor, before deploying the Worker that matches `main`; then release the extension with that Worker.

Some of the crew-wave files sort **before** migrations already applied (for example `0054_release_to_wild.sql` sits under the applied 0084). The Supabase CLI skips files that sort below the last applied version unless told otherwise, so push the wave with `supabase db push --include-all` (or paste the files in this list's order in the SQL editor, which ignores the ordering rule).

- `0040_site_sorting_stable_dens.sql` — site sorting v2 stable dens, biome on the den row, rekeyed wild dens (ADR-0135)
- `0041_map_scale_tiles.sql` — map scale MS1: den cells, ranking, versioned map files (ADR-0132)
- `0043_world_events.sql` — real-world events E1: `world_events` table and pulse events (ADR-0122)
- `0044_training_points.sql` — training points from level-ups and weekly quests (ADR-0141)
- `0046_materials_forage.sql` — inventory and forage: materials, one forage per site per UTC day (ADR-0145)
- `0047_recipes_crafting.sql` — crafting v0: recipes, site lures, den fixtures, purifier and incubator (ADR-0146)
- `0048_item_ownership.sql` — owned held items (`player_items`, starter Berry Pouch) (ADR-0150)
- `0049_trader.sql` — the Trader: `trades`, atomic `trade_buy`, cosmetic title (ADR-0151)
- `0050_den_yield.sql` — dens that pay: daily den yield, `activity_events`, guard awards (ADR-0155)
- `0051_activity_feed.sql` — the activity Log: `activity_feed` RPC (ADR-0156)
- `0052_biome_control.sql` — weekly biome control and its tally (ADR-0160)
- `0053_seasons.sql` — Seasons v1: season clock, land-rush reset, Renown, titles and archive (ADR-0161)
- `0054_release_to_wild.sql` — release a duplicate to the wild: `creature_releases` and `release_creature` (ADR-0167)
- `0055_dex_tiers.sql` — dex tiers per species (`player_dex_tiers`) (ADR-0165)
- `0058_creature_bond.sql` — bond on every creature: `creatures.bond`, `bond_tier`, `nickname`, `award_bond`, `set_creature_nickname` (ADR-0175)
- `0060_first_wild.sql` — onboarding O3: a guaranteed first wild creature, server-enforced once per account (ADR-0127)
- `0061_onboarding_progress.sql` — onboarding O4: tutorial progress on the account, day-one quests and count-only funnel (ADR-0128)
- `0062_clan_goals.sql` — clans that play: warband weekly goals that pay, `yield` goal kind, materials on the clan goal tiers (ADR-0180)
- `0064_world_stories.sql` — the living world talks: herd migrations, the world Chronicle and an hourly activity prune (ADR-0185)
- `0066_event_packages.sql` — event packages: `event_grants` and the idempotent `grant_event_reward` (ADR-0190)
- `0068_learnsets_scrolls.sql` — B5: creature learnsets, scroll-taught techniques and `profiles.scrolls` (ADR-0195)
- `0069_fair_knockouts.sql` — fair knockouts: `challenge_apply` recreates with one spared creature on a first loss (ADR-0142)
- `0072_heart_strikes.sql` — Heart strikes: `blight_heart_strikes`, `heart_strike_apply`, `heart_phase` and the `heart_ceremony` activity kind (ADR-0215)
- `0074_weather_forecast.sql` — weather forecast: `world_tick` chains each 3-hour weather block seed from the block before it (ADR-0220)
- `0078_trade_purchase_guards.sql` — Trader purchase guards: `trade_buy` refuses purchases that would take Shells and hand back nothing (ADR-0235)
- `0079_function_grants.sql` — every public function is service-role only: revokes EXECUTE from the client roles (ADR-0236)
- `0082_quests_v2_material_rewards.sql` — Quests 2.0: material rewards on claim, biome forage quests and the reward line (ADR-0255)
- `0084_trainer_titles.sql` — titles and milestones ledger: `trainer_titles` and its record/list functions (ADR-0260)
- `0085_clan_claim_uniqueness.sql` — one claim per player per week for the clan tiers and the warband reward, warband target frozen once reached (ADR-0184)
- `0127_villages_prosperity.sql` — living villages C7: `villages` prosperity row, growth stages and the hourly `village_tick` (ADR-0530, ADR-0531)
- `0128_world_tick_villages.sql` — C7: `world_tick` with the village prosperity step and `state.villages` (ADR-0530, ADR-0531); recreates the tick from 0074, apply after 0127
- `0132_village_claims.sql` — C9: `village_claims` table and `village_claim` RPC with the daily caps (ADR-0537)
- `0133_village_donations.sql` — C9: `village_donations` table and `village_donate` RPC with the 50-Shells daily cap (ADR-0538)
- `0134_village_cleanup.sql` — C9: `village_cleanup` prune for claims and donations (ADR-0537, ADR-0538); apply after 0132/0133
- `0135_village_events.sql` — living villages C10: `world_tick` publishes the day's festival regions as `state.festivals` (ADR-0543, ADR-0721); recreates the tick from 0128 (village prosperity step kept), so apply after 0128 and before the Worker that parses `festivals`
- `0137_village_favour.sql` — C12: tribe favour with lazy Monday-UTC weekly reset, computed on read/write (no cron sweep)
- `0138_village_favour_tally.sql` — C12: village favour tally; apply after 0137
- `0139_creature_evolution.sql` — evolution with branches: `creatures.stage`/`evolution`/`evolved_from`/`evolved_at` and the service-role `evolve_creature` RPC (ADR-0176, task #32; renumbered from never-applied 0059); apply after 0138 (and 0058 bond)
- `0141_den_stories.sql` — den stories: `den_taken`/`den_held` activity events carry the challenger's display name (`data.byName`) (ADR-0710, board task #46); apply after 0140, before the matching Worker
- `0143_world_boss.sql` — world boss v1, the Titan Hunt core: `world_bosses`/`world_boss_strikes`, `world_boss_turnout`, `world_boss_ensure` and `world_boss_strike_apply` (ADR-0573, task #2; ported from unmerged `feat/world-boss` 0124 — do not apply 0124 as well); apply after 0139 (Hark numbering ruling: 0140 VEX, 0141 ORI, 0142 JOLT, 0143 KAI boss v1)
- `0148_revoke_create_public.sql` — audit F5 hardening: `revoke create on schema public from public, anon, authenticated`, pinning the `search_path=public` precondition every SECURITY DEFINER function relies on (ADR-0584, task #66); idempotent, no data or function touched, apply in number order after 0143 (0144–0147, 0149, 0155 and 0156 are claimed by in-flight PRs and apply in number order when they land); HAL verifies live after deploy
- `0150_village_rpc_hardening.sql` — village RPC hardening F1-F4 (ADR-0578, task #65): curated den-key shape enforced in `village_donate` and as the `villages` table check (no URL/scheme/path/query/whitespace/uppercase stored, ADR-0043), `p_utc_day` bound to the UTC date of `p_now` ±1 day in `village_claim`/`village_donate`, `p_bonus_material` allowlisted to the forage catalogue, claim reward floor 12, `village_actor_counts` filtered to the same key shape so synthetic egg keys skip `village_tick`; recreates both RPCs from 0132/0133, apply after 0132/0133, no Worker change needed. Preflight before applying: `select key from public.villages where key !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'` must return nothing (the new table check validates existing rows)
- `0151_account_deletion.sql` — self-serve account deletion + export (ADR-0585, task #68): `clans.created_by` nullable `ON DELETE SET NULL`, `wild_action_days` gains the player cascade (orphans pruned, `wild_action_hit` returns 0 profile-less), plus service-role `account_export` (column allow-lists, one jsonb row; the profiles list includes `free_rename_used` from 0152, so apply 0152 before the Worker serves `GET /me/export`) and `account_prepare_delete` (`leave_clan` + counter clear) RPCs; apply before the Worker that ships `DELETE /me` + `GET /me/export` (0144–0147, 0149, 0155, 0156 claimed by in-flight PRs, apply in number order as they land; `account_export` also reads `training_weights_refunds` once 0157 has applied (empty list until then); trim `KNOWN_MIGRATION_GAPS` in `scripts/check-deploy.ts` as they land)
- `0152_display_names.sql` — display names (ADR-0586, task #71): `profiles.free_rename_used`, backfill resets every non-Trader-bought (provider-seeded) display name to `Trainer ` + 6 hex of the account id, `signup_profile` de-duplicates the generated trainer name, service-role `free_rename` RPC for the one free rename; apply after 0151 (0144–0147, 0149, 0155 and 0156 are claimed by in-flight PRs and apply in number order when they land), before the Worker that calls `free_rename`
- `0153_world_boss_chest.sql` — world-boss chest rebalance: `world_boss_strike_apply` recreated from 0143 with the Blightshard clamp at 20 (was 120), Shells 40/65/90 and a T3 egg (ADR-0704, task #164); apply after 0152, before the Worker that ships it (0144–0147, 0149, 0155 and 0156 claimed by other crews, gaps until they land)
- `0154_scroll_sources.sql` — scroll sources: `quest_claim` grants the Worker-chosen scroll via `grant_scroll`, Titan T3 chest pays one scroll (`grant_scroll_reward_any`) (ADR-0705, task #165); `world_boss_strike_apply` recreated from 0153 carrying both deltas (6/12/20 shards, Shells, T3 egg + T3 scroll); apply after 0153, before the Worker that ships it
- `0157_training_weights_refunds.sql` — Training Weights refund: `training_weights_refunds` ledger (PK `(user_id, request_id)`, RLS on, service_role only) and `training_weights_refund_apply()`, which the migration calls once to credit each successful `item:training-weights` trade back at `trades.price` (ADR-0703, task #161); idempotent — re-applying pays 0; apply after 0049, with the Worker that stops the sale (0144–0147, 0149, 0155 and 0156 claimed by in-flight branches, see check-deploy gaps; 0157 assigned by HAL in agent-irc seq 904)
- `0158_guard_returns_guards.sql` — guard returns every active guard in scout shape so the panel stops re-scouting after guarding (ADR-0713, task #103; renumbered from 0144, which clashed with #266; 0155 reserved for FERN #162, HAL assigned 0158); recreates `guard_den` from 0041, apply before the Worker (Worker tolerates the old shape)
- `0159_titan_squad_lock.sql` — Titan squad lock: `world_boss_strike_apply` recreated from 0154 with `p_squad uuid[]` (default null); locks the squad rows `FOR UPDATE` in id order and refuses `creature_not_found`/`creature_posted`/`creature_ko` before spending energy (ADR-0707, task #214; migration assigned by HAL seq 1315); apply after 0154, before the Worker that sends `p_squad`

`0047_recipes_crafting.sql` sorts before later crew-wave files (0048–0084) even though it ships after them, so a CLI push needs `supabase db push --include-all` (the SQL editor applies whatever you paste, in the order this list gives).

`pnpm deploy:check` fails if a migration on `main` after 0030 is missing from this list or out of order. Each migration must be applied **before** the Worker that reads its tables and functions; when in doubt, apply the whole list in order, then deploy the Worker.

---

## Deploy order: in-flight migrations 0088–0154

State on 2027-01-01 (`origin/main` at `9a5b7f55`: `main` ends at `0085_clan_claim_uniqueness.sql`). Apply the crew-wave list above first (it covers 0040–0085, including the prerequisites named below), then apply the files in this block **in this order**, one at a time, before deploying the Worker that ships them.

All in-flight migrations live on unmerged `origin/...` branches, not on `main`. No number in this block has two different files on `origin`, and every dependency in the block is on a lower-numbered migration (the in-block edges are `0128` → `0127`, `0130` → `0126`/`0129`, `0134` → `0132`/`0133` and `0138` → `0137`/`0089`), so this list is a valid apply order.

### Ordered deploy list (every number 0088–0154)

1. **0088** — gap (no file on `main` or on an `origin` branch at audit time)
2. `0089_season_rollover.sql` — season rollover resets the weekly track at the season boundary (ADR-0361) — `origin/feat/season-rollover`; builds on 0052 and 0053 (recreates `season_apply_tick`)
3. **0090–0091** — gaps
4. `0092_heart_ledger.sql` — Heart history ledger and season story chapters (ADR-0280) — `origin/feat/blight-story-2`, `origin/feat/blight-ledger2`; builds on 0072 and 0028; adds `blight_hearts.defeated_by`/`defeated_by_tribe`, recreates `heart_strike_apply`, adds `heart_ledger`
5. `0093_blight_surge.sql` — one 24-hour Blight surge each Blight week (ADR-0281) — `origin/feat/blight-story-2`, `origin/feat/blight-ledger2`; builds on 0011; adds `blight_surge_pct`, recreates `blight_step`
6. **0094–0095** — gaps
7. `0096_creature_trait.sql` — creature traits on the row (ADR-0290) — `origin/feat/creature-traits`, `origin/feat/trait-detail`; builds on 0001; adds `creatures.trait` and `grant_creature_trait`
8. **0097–0101** — gaps
9. `0102_starter_kit.sql` — starter kit of 30 Shells once per profile (ADR-0305) — `origin/feat/starter-kit`; builds on 0001; adds `profiles.starter_kit_at` and `grant_starter_kit`
10. **0103** — gap
11. `0104_first_den_bonus.sql` — first guarded den bonus: Shells and the biome's material (ADR-0315) — `origin/feat/first-den-bonus`; builds on 0046 (`grant_material`) and 0050 (`grant_shells`); adds `profiles.den_bonus_at` and `first_den_bonus`
12. **0105** — gap
13. `0106_funnel_den_trade_return.sql` — onboarding funnel steps 11–13: first den, first trade, day-2 return (ADR-0320) — `origin/feat/funnel-counters`; builds on 0061 (recreates `onboarding_funnel`), reading 0003, 0006, 0017 and 0049 tables
14. **0107–0109** — gaps
15. `0110_event_end_activity.sql` — the `event_end` activity Log kind (ADR-0330) — `origin/feat/event-countdown`; builds on 0050, 0051 and 0072; widens the `activity_events` kind check, recreates `activity_event_add`
16. **0111–0121** — gaps
17. `0122_streak_stamps.sql` — streak stamp card: completed streak days survive a missed day (ADR-0431) — `origin/feat/stamp-card`, `origin/feat/streak-stamp-card`; builds on 0082 (latest `quest_claim`) and 0017; adds `quest_streaks.stamps`, recreates `quest_claim`
18. **0123** — gap
19. `0124_world_boss.sql` — **superseded, do not apply**: weekly world boss (ADR-0283) — `origin/feat/world-boss`; revived and renumbered as `0143_world_boss.sql` on `kai/world-boss-v1` (ADR-0573, item 38 below), same table names with a wider strike function
20. **0125** — gap
21. `0126_trade_states.sql` — living-villages trade state S2: hourly `trade_states` and `trade_tallies` (ADR-0525) — `origin/feat/caravan-server-data`; self-contained (new tables plus `trade_tally_add`, `trade_prune`, `trade_tick_read`, `trade_state_write`, `trade_state_latest`)
22. `0127_villages_prosperity.sql` — living villages C7: `villages` prosperity row, growth stages and the hourly `village_tick` (ADR-0530, ADR-0531) — `origin/feat/villages-prosperity`; builds on 0011, 0046 and the 0001–0003 action tables
23. `0128_world_tick_villages.sql` — C7: `world_tick` with the village prosperity step and `state.villages` stage changes (ADR-0530, ADR-0531) — `origin/muse/c7-prosperity-fix` (supersedes `origin/feat/villages-prosperity`, PR #257); builds on 0127 and recreates the tick from 0074 (chained weather forecast seeds kept). **world_tick stack order: 0074 → 0128 (C7) → 0135 (C10 festivals, PR #262)** — whichever recreation applies last must carry all three deltas (0074 seed chain + 0128 `village_tick()` + 0135 festivals publish) or the earlier step is silently reverted; `supabase/test/world-tick-stack.test.ts` guards this. 0135 as fixed in #262 carries 0074 + festivals but not yet the `village_tick()` call, so it must be re-based on 0128 before it applies after it
24. `0129_market_day.sql` — living villages trade S3: `profiles.market_day` caps and the 7-day `trades` prune (ADR-0534) — `origin/feat/villages-trade-market`; builds on 0049 and 0001
25. `0130_market_trade.sql` — S3: atomic, idempotent `market_trade` (ADR-0534) — `origin/feat/villages-trade-market`; builds on 0129, 0126 (`trade_tally_add`), 0049 and 0046
26. **0131** — gap (C8 reserved 0129–0131; 0129 and 0130 have files, 0131 is unused)
27. `0132_village_claims.sql` — C9: `village_claims` table and `village_claim` RPC with the daily caps (ADR-0537) — `origin/feat/villages-memory-claims`; builds on 0001, 0003/0006 (`encounter_attempts`)
28. `0133_village_donations.sql` — C9: `village_donations` table and `village_donate` RPC with the 50-Shells daily cap (ADR-0538) — `origin/feat/villages-memory-claims`; builds on 0001
29. `0134_village_cleanup.sql` — C9: `village_cleanup` prune for claims and donations (ADR-0537, ADR-0538) — `origin/feat/villages-memory-claims`; builds on 0132 and 0133
30. `0135_village_events.sql` — C10: `world_tick` publishes `state.festivals` (ADR-0543, ADR-0721) — `origin/muse/c10-village-events`; builds on 0029 (`bustle_region_days`), recreates `world_tick` from 0128 carrying both the village prosperity step and the festivals publish
31. **0136** — gap
32. `0137_village_favour.sql` — C12: tribe favour per village on the den row with a lazy weekly reset, credited by Scout +1 and Cleanse +2 (ADR-0546, ADR-0547) — `origin/muse/c12-tribe-favour`; builds on 0003 (`dens`), 0028 (`blight_cleanse`) and 0041 (`scout_den`), wrapping both
33. `0138_village_favour_tally.sql` — C12: favour in the season territory score at 0.25 a favoured village, capped at 20% (ADR-0548) — `origin/muse/c12-tribe-favour`; builds on 0137 and recreates `season_apply_tick`/`season_state`, carrying 0089's rollover resets, so it must apply after 0089
34. `0139_creature_evolution.sql` — on `main` (ADR-0176); apply after 0138
35. **0140** — claimed by VEX (Hark numbering ruling, 2027-01-01; not on `main`)
36. **0141** — claimed by ORI (Hark numbering ruling; not on `main`)
37. **0142** — claimed by JOLT (Hark numbering ruling; not on `main`)
38. `0143_world_boss.sql` — world boss v1, the Titan Hunt core (ADR-0573) — `kai/world-boss-v1`; new tables `world_bosses` and `world_boss_strikes`, functions `world_boss_turnout`, `world_boss_ensure` and `world_boss_strike_apply`; uses 0003/0052 `apply_energy_cost`, 0046 `profiles.materials` and 0001 `creatures` (KO-only write); supersedes 0124 above, apply after 0139 (and 0140–0142 if they land first)
39. **0144–0152** — claimed by other crews' in-flight work (not on `main`); gaps until each lands, remove from `KNOWN_MIGRATION_GAPS` as they do
40. `0153_world_boss_chest.sql` — world-boss chest rebalance (ADR-0704, task #164, claimed in agent-irc seq 713) — `kai/164-blightshards`; recreates `world_boss_strike_apply` from 0143 (latest definition on main) with the shard clamp 120 → 20, T3 egg grant, client roles revoked; builds on 0143 and 0003 (`eggs`), apply after 0143
41. `0154_scroll_sources.sql` — scroll sources (ADR-0705, task #165) — `kai/165-scroll-sources`; recreates `quest_claim` (from 0082) and `world_boss_strike_apply` (from 0153, carrying both the chest rebalance and the T3 scroll), adds `grant_scroll_reward_any`; builds on 0068 (`grant_scroll`/`profiles.scrolls`), 0082, 0143 and 0153; apply after 0153 and before the Worker

### Number map (gaps included)

| Number | File on `main`/`origin` | Origin branch(es) | Builds on |
|---|---|---|---|
| 0088 | gap | — | — |
| 0089 | `0089_season_rollover.sql` | `feat/season-rollover` | 0052, 0053 |
| 0090–0091 | gap | — | — |
| 0092 | `0092_heart_ledger.sql` | `feat/blight-story-2`, `feat/blight-ledger2` | 0072, 0028 |
| 0093 | `0093_blight_surge.sql` | `feat/blight-story-2`, `feat/blight-ledger2` | 0011 |
| 0094–0095 | gap | — | — |
| 0096 | `0096_creature_trait.sql` | `feat/creature-traits`, `feat/trait-detail` | 0001 |
| 0097–0101 | gap | — | — |
| 0102 | `0102_starter_kit.sql` | `feat/starter-kit` | 0001 |
| 0103 | gap | — | — |
| 0104 | `0104_first_den_bonus.sql` | `feat/first-den-bonus` | 0046, 0050 |
| 0105 | gap | — | — |
| 0106 | `0106_funnel_den_trade_return.sql` | `feat/funnel-counters` | 0061 |
| 0107–0109 | gap | — | — |
| 0110 | `0110_event_end_activity.sql` | `feat/event-countdown` | 0050, 0051, 0072 |
| 0111–0121 | gap | — | — |
| 0122 | `0122_streak_stamps.sql` | `feat/stamp-card`, `feat/streak-stamp-card` | 0082, 0017 |
| 0123 | gap | — | — |
| 0124 | `0124_world_boss.sql` (superseded by 0143, do not apply) | `feat/world-boss` | 0046, 0052, 0003 |
| 0125 | gap | — | — |
| 0126 | `0126_trade_states.sql` | `feat/caravan-server-data` | none |
| 0127 | `0127_villages_prosperity.sql` | `feat/villages-prosperity` | 0011, 0046, 0001–0003 |
| 0128 | `0128_world_tick_villages.sql` | `muse/c7-prosperity-fix` | 0127, 0074 (world_tick stack: 0074 → 0128 → 0135) |
| 0129 | `0129_market_day.sql` | `feat/villages-trade-market` | 0049, 0001 |
| 0130 | `0130_market_trade.sql` | `feat/villages-trade-market` | 0129, 0126, 0049, 0046 |
| 0131 | gap | — | — |
| 0132 | `0132_village_claims.sql` | `feat/villages-memory-claims` | 0001, 0003, 0006 |
| 0133 | `0133_village_donations.sql` | `feat/villages-memory-claims` | 0001 |
| 0134 | `0134_village_cleanup.sql` | `feat/villages-memory-claims` | 0132, 0133 |
| 0135 | `0135_village_events.sql` | `muse/c10-village-events` | 0029, 0128 |
| 0136 | gap | — | — |
| 0137 | `0137_village_favour.sql` | `muse/c12-tribe-favour` | 0003, 0028, 0041 |
| 0138 | `0138_village_favour_tally.sql` | `muse/c12-tribe-favour` | 0137, 0089 |
| 0139 | `0139_creature_evolution.sql` | on `main` | 0138, 0058 |
| 0140 | claimed by VEX (Hark numbering ruling) | — | — |
| 0141 | claimed by ORI (Hark numbering ruling) | — | — |
| 0142 | claimed by JOLT (Hark numbering ruling) | — | — |
| 0143 | `0143_world_boss.sql` | `kai/world-boss-v1` | 0001, 0046, 0052 (supersedes 0124) |
| 0144–0152 | claimed by other crews | — | — |
| 0153 | `0153_world_boss_chest.sql` | `kai/164-blightshards` | 0143, 0003 |
| 0154 | `0154_scroll_sources.sql` | `kai/165-scroll-sources` | 0068, 0082, 0153 |

### Outside this block and parked branches

- `0086_rumours.sql` is on `origin/feat/rumours-0086` (living-world rumours, ADR-0186). It is below this block and depends on nothing here; apply it before 0089 if it merges first. **Warning (2027-01-01 audit): it also recreates `world_tick` from a pre-0074 definition (no wxblock seed chain), so it must be re-based on 0074 — and on 0128/0135 if it applies after them — before it is applied, or it silently reverts the forecast chain (and the village/festival steps).**
- Branches the earlier audit (`docs/deploy-order-audit`) listed but that are not on `origin` now (seen only on shared local branches) are **not** in this order. Their numbers are gaps above; if one of those branches is pushed and merged with its old number it must be renumbered above the highest number on `main` first: 0088 clan pings, 0090 world-diff activity, 0094 material gifts, 0095 craft tier 2, 0112 event archive, 0116 settlements, 0123 Trader unsold items, 0125 clan gifts.
- Older branches still carry superseded copies of merged work (for example `0044_learnsets_scrolls` for today's `0068`, `0054_fair_knockouts` for `0069`, `0056_world_stories` for `0064`, `0085_rumours` for today's `0085`); ignore those and take the files on `main`.
- When a number below the highest on `main` stays empty after a merge, add it to `KNOWN_MIGRATION_GAPS` in `scripts/check-deploy.ts`; `pnpm deploy:check` names the missing number.

---

## 0. Tools

⌨️ You need Node 24 or newer (`node --version`) and pnpm. From the repo root:

```bash
corepack enable        # makes the pnpm version pinned in package.json available
pnpm install
pnpm test              # optional: proves your checkout is healthy
```

All `wrangler` commands below run through the repo's pinned copy: `pnpm --filter @wildweb/server exec wrangler ...`. You do not need to install wrangler globally.

⌨️ Run `pnpm deploy:check` for a read-only preflight of the checkout (migrations in order, Worker crons, Worker secrets listed in this guide, extension env example); it needs no network or secrets and must report 0 errors before you continue.

## 1. Supabase project and database

Free plan: 2 projects, 500 MB database. A free project pauses after a week with no activity; the Worker's daily keep-alive cron prevents that once the Worker is deployed (ADR-0025).

1. 🖱️ Go to <https://supabase.com/dashboard> and sign up (GitHub sign-in is quickest). Create an organization on the **Free** plan if asked.
2. 🖱️ **New project**: name `wildweb`, pick a strong database password (save it in your password manager; the game never needs it), and the region closest to most testers. Wait for it to finish setting up (about 2 minutes).
3. 🖱️ **Apply the migrations.** Open **SQL Editor** → **New query**. For each file below, in this exact order, open it in your editor, copy all of it, paste it into the query box, press **Run**, and wait for "Success. No rows returned":
   1. `supabase/migrations/0001_init.sql`
   2. `supabase/migrations/0002_player_actions.sql`
   3. `supabase/migrations/0003_dens.sql`
   4. `supabase/migrations/0004_rate_limit.sql`
   5. `supabase/migrations/0005_wild_dens.sql`
   6. `supabase/migrations/0006_encounters.sql`
   7. any later files in number order (e.g. `0007_...`), then `supabase/migrations/0009_world_pulse.sql` (the World Pulse; it enables the `pgcrypto` extension in the `extensions` schema, which Supabase ships with, so nothing to click)

   Then check in a new query: `select id from public.tribes;` should list `mossborn`, `emberclaw`, `tidewalkers`. If a migration fails halfway, do not re-run earlier files; fix the cause and re-run only the failing file. If any later migrations (`0006_...` and up) exist when you read this, apply them too, in number order. (Every migration is tested on every PR against an in-process Postgres, so a failure here is almost always a copy-paste slip.)
4. 🖱️ **Copy the keys.** Open **Project Settings** → **API Keys**.
   - **SUPABASE_URL**: the project URL, `https://<ref>.supabase.co` (also shown under **Project Settings** → **Data API**).
   - **SUPABASE_PUBLIC_KEY**: the **publishable** key (`sb_publishable_...`). If your project only shows the **Legacy API keys** tab, use the `anon` key instead.
   - **SUPABASE_SECRET_KEY**: a **secret** key (`sb_secret_...`; click to reveal). Legacy projects: the `service_role` key. Treat it like a password.

   Both kinds of key work with Wildweb. Supabase says it is retiring the legacy `anon`/`service_role` keys in early 2027, so prefer the new ones. The Worker sends a new `sb_secret_...` key on the `apikey` header only, as Supabase requires.
5. 🖱️ **Check how sign-in tokens are signed.** Open `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` in your browser.
   - It lists one or more keys (`"keys":[{...}]`): nothing to do. The Worker verifies tokens with these public keys.
   - It shows `"keys":[]`: your project still signs tokens with the legacy shared secret. Open **Project Settings** → **JWT Keys**, copy the **Legacy JWT secret** as **SUPABASE_JWT_SECRET**, and set it in step 6.

## 2. Cloudflare account and wrangler

Free plan: 100,000 Worker requests per day and 5 cron triggers per account (Wildweb uses 4). No KV namespace or other storage is needed; all game state lives in Supabase.

1. 🖱️ Sign up at <https://dash.cloudflare.com/sign-up> and verify your email. You do not need to add a domain.
2. 🖱️ Open **Workers & Pages** once. If Cloudflare asks you to choose a `workers.dev` subdomain, pick one (for example `wildweb-mikey`). Your **WORKER_URL** will be `https://wildweb-server.<subdomain>.workers.dev` (`wildweb-server` is the `name` in `server/wrangler.toml`). If you are not asked now, wrangler asks on the first deploy.
3. ⌨️ Log wrangler in (it opens a browser window where you 🖱️ click **Allow**):

   ```bash
   pnpm --filter @wildweb/server exec wrangler login
   pnpm --filter @wildweb/server exec wrangler whoami   # shows your account
   ```

   `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `.env.example` are only for deploying from CI or a machine without a browser. With `wrangler login` you can leave them empty.

## 3. Turnstile widget

Turnstile is free. The extension opens a small verification page served by the Worker (`GET /turnstile`), so the widget must allow the Worker's hostname.

1. 🖱️ Cloudflare dashboard → **Turnstile** → **Add widget**.
2. 🖱️ Name `Wildweb signup`. Hostname: your Worker host without `https://`, for example `wildweb-server.wildweb-mikey.workers.dev`. Widget mode: **Managed**. Leave pre-clearance off. Create.
3. 🖱️ Copy **TURNSTILE_SITE_KEY** (starts `0x4...`, public) and **TURNSTILE_SECRET_KEY** (secret).

## 4. Chrome tester key (fixed extension id)

A browser gives an unpacked extension an id based on the folder it was loaded from, so every tester would get a different id and sign-in would fail for all of them. A public key in the tester build's manifest pins one id for everyone (ADR-0026).

1. 🤖 ⌨️ Run:

   ```bash
   pnpm extension:key
   ```

   It creates `.keys/wildweb-chrome-testers.pem` (gitignored) the first time and prints:
   - a line `WILDWEB_CHROME_EXTENSION_KEY=MIIB...` (save it for step 7),
   - **CHROME_ID** (32 letters a to p), its `chrome-extension://...` origin and its Supabase redirect URL.
2. 🖱️ Back up `.keys/wildweb-chrome-testers.pem` somewhere safe (password manager or a private drive). Losing it means a new id, and every tester would have to reinstall. Never commit it. `pnpm extension:key --print` shows the values again later.

## 5. Sign-in providers (GitHub and Google)

**One-sitting checklist (task #57).** Have these ready before you start; the whole section is then about 15 minutes of clicking, no code and no secrets in the repo:

- [ ] Supabase project ref (`<ref>` below) and dashboard access.
- [ ] **WORKER_URL** from step 6 (deploy the Worker first if you have not).
- [ ] **CHROME_ID** from step 4 (the fixed tester extension id).
- [ ] GitHub account that will own the OAuth App.
- [ ] Google account for the Cloud project, plus tester Gmail addresses if the app stays in Testing.
- [ ] Somewhere private to paste each Client Secret once (password manager); secrets go only into Supabase, never into chat, the repo, or `.env` files.

Order: GitHub provider, Google provider, Redirect URLs, then **Verify** at the end of this section. If a step fails, the dead-end table there names the fix; do not create a second OAuth app to work around an error.

The extension signs in with Supabase Auth using GitHub or Google (OAuth with PKCE, through the browser's sign-in window). Both providers send the user back to Supabase first, at this callback URL:

```
https://<ref>.supabase.co/auth/v1/callback
```

**GitHub** (simplest; set this up first):

1. 🖱️ <https://github.com/settings/developers> → **OAuth Apps** → **New OAuth App**. Name `Wildweb`, Homepage URL your **WORKER_URL**, Authorization callback URL the Supabase callback above. Register.
2. 🖱️ Copy the **Client ID**, then **Generate a new client secret** and copy it.
3. 🖱️ Supabase → **Authentication** → **Sign In / Providers** → **GitHub**: enable, paste Client ID and Client Secret, save.

**Google**:

1. 🖱️ <https://console.cloud.google.com/> → create a project `wildweb`.
2. 🖱️ **Google Auth Platform** (formerly "OAuth consent screen") → **Get started**: app name `Wildweb`, your email as support and developer contact, audience **External**. Only the basic scopes (`openid`, email, profile) are used, which Google does not need to review.
3. 🖱️ **Audience**: while the app is in **Testing**, only Google accounts you add under **Test users** can sign in (up to 100), which suits a closed alpha. Add each tester's Gmail address there, or press **Publish app** to let anyone with a Google account in.
4. 🖱️ **Clients** → **Create client** → type **Web application**, name `Wildweb Supabase`, **Authorized redirect URIs**: the Supabase callback above. Create and copy the Client ID and Client secret.
5. 🖱️ Supabase → **Authentication** → **Sign In / Providers** → **Google**: enable, paste both, save.

**Redirect URLs** (where Supabase may send the user back to the extension):

1. 🖱️ Supabase → **Authentication** → **URL Configuration**.
2. 🖱️ **Site URL**: your **WORKER_URL** (anything that is yours; it is only a fallback).
3. 🖱️ **Redirect URLs** → **Add URL**: `https://<CHROME_ID>.chromiumapp.org/**`. Add the Firefox one too: `https://73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org/**` (Firefox's sign-in address for the add-on id `wildweb@nordicnode`; it never changes). You add the Edge one in step 8.


**Verify (do not skip):**

1. In the extension, sign in with GitHub. You should land back in the panel signed in, with no error page in between.
2. Sign out, sign in with Google using a test-user account. Same result.
3. Sign in with a Google account that is **not** a test user while the app is in Testing: Google refuses. That is expected until **Publish app**; the panel must say so in plain words, not spin forever (task #87).

| Symptom | Fix |
|---|---|
| `redirect_uri_mismatch` (Google) / callback error (GitHub) | The provider's callback/redirect URI is not exactly `https://<ref>.supabase.co/auth/v1/callback`. Fix that one field; do not add extension URLs to the provider. |
| Back in the extension but still signed out | Supabase **Redirect URLs** is missing `https://<CHROME_ID>.chromiumapp.org/**` (or the Firefox/Edge equivalent). Add it, wait a minute, retry. |
| Google: "app is being tested" / access blocked | Account is not under **Test users**, or publish the app (Audience → Publish app). |
| Provider button does nothing | Provider not enabled in Supabase **Sign In / Providers**, or Client ID/Secret pasted with spaces. Re-paste both, save. |

## 6. Deploy the Worker

1. ⌨️ Make a game seed (any long random string) and keep it as **GAME_SEED**:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   Run the same command once more for **WILDS_SECRET_PEPPER** (a second, different value). It keys every deep-wilds den (ADR-0043): keep it secret, and do not change it once players have dens, because a new pepper re-keys (empties) every wild den.

2. ⌨️ Set the Worker secrets. Each command asks you to paste the value (it is not echoed and never stored in the repo):

   ```bash
   cd server
   pnpm exec wrangler secret put SUPABASE_URL                # https://<ref>.supabase.co
   pnpm exec wrangler secret put SUPABASE_SERVICE_ROLE_KEY   # SUPABASE_SECRET_KEY (sb_secret_... or service_role)
   pnpm exec wrangler secret put TURNSTILE_SECRET_KEY
   pnpm exec wrangler secret put TURNSTILE_SITE_KEY
   pnpm exec wrangler secret put GAME_SEED
   pnpm exec wrangler secret put WILDS_SECRET_PEPPER         # second random value from step 6.1 (ADR-0043)
   pnpm exec wrangler secret put EXTENSION_ORIGIN            # chrome-extension://<CHROME_ID>  (Edge added in step 8)
   pnpm exec wrangler secret put FIREFOX_EXTENSION_ID        # wildweb@nordicnode
   # only if jwks.json showed "keys":[] in step 1.5:
   pnpm exec wrangler secret put SUPABASE_JWT_SECRET
   cd ..
   ```

   If this is the very first upload, wrangler may say the Worker does not exist yet and offer to create it: answer yes.

   What the Worker reads (`server/src/config.ts`, `server/wrangler.toml`):

   | Name | Required | What it does |
   |---|---|---|
   | `SUPABASE_URL` | yes | Supabase project URL; also where the Worker fetches the token-signing public keys |
   | `SUPABASE_SERVICE_ROLE_KEY` | yes | Secret key for every database read and write, the rate limiter and the crons |
   | `TURNSTILE_SECRET_KEY` | yes | Checks the Turnstile token at signup (`POST /auth/complete-signup`) |
   | `TURNSTILE_SITE_KEY` | recommended | Pins the site key the `/turnstile` page uses; a different `?sitekey=` is refused |
   | `EXTENSION_ORIGIN` | yes | Comma-separated extension origins allowed by CORS and as Turnstile redirect targets. Unset means the side panel is refused |
   | `FIREFOX_EXTENSION_ID` | for Firefox players | Firefox add-on id(s), comma-separated (`wildweb@nordicnode`). Lets Firefox's per-install `moz-extension://` origins through CORS and allows the Turnstile redirect to `https://<sha1 of the id>.extensions.allizom.org/`. Unset means Firefox is refused (ADR-0032) |
   | `GAME_SEED` | yes for real players | Seed for starter hatch rolls; without it a public dev seed is used |
   | `WILDS_SECRET_PEPPER` | yes for deep-wilds play | At least 32 characters. HMAC key for wild den keys (ADR-0043). Without it every action on a long-tail site answers `503 wilds_unavailable` (curated sites still work). Changing it re-keys every wild den |
   | `SUPABASE_JWT_SECRET` | only for legacy-secret projects | Verifies tokens with the shared secret instead of the public keys |
   | `EVENT_SOURCES_OFF` | optional | Comma-separated real-world event sources to switch off (`sky`, `imo`, `noaa-swpc`, `festival`); unset means all are on (ADR-0122). Read by the hourly event sync before `world_tick` |

   `EXTENSION_ORIGIN` is set as a secret here only to keep `server/wrangler.toml` free of per-deployment values. It is not sensitive. Do not also add it under `[vars]` in `wrangler.toml`, or wrangler reports a clash.

3. ⌨️ Deploy:

   ```bash
   pnpm --filter @wildweb/server exec wrangler deploy
   ```

   It prints your **WORKER_URL** and the four cron schedules. Check that `https://<WORKER_URL>/health` shows `{"ok":true,"version":"0.1.0"}`.

   The four crons (`server/wrangler.toml`, `server/src/scheduled.ts`):

   - `0 * * * *` (hourly): the real-world event sync, the hourly world pulse (`world_tick`: spawns, weather, Blight, den yields, map cells), Blighted guard decay, the map backfill and reconcile, den decay, cleanup of old rate-limit windows, encounter attempts, battles, deep-wilds counts and quest counters, and the next bustle batch.
   - `0 0 * * *` (daily, 00:00 UTC): the Supabase keep-alive, the weekly biome-control tally (Sundays), and the bustle daily fetch.
   - `*/20 * * * *` and `*/5 * * * *`: reserved slots that do no database work today (energy and KO recovery are computed on read, not by a cron).

   Rate limiting (60 actions per minute per account) is a Postgres function, so there is no KV namespace or other binding to create (ADR-0025).

## 7. Build the extension zips

1. 🖱️ Create `.env.production` at the repo root by copying `.env.production.example`, and fill it in:

   ```bash
   VITE_SUPABASE_URL=https://<ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<SUPABASE_PUBLIC_KEY>          # sb_publishable_... or legacy anon, never the secret key
   VITE_API_URL=https://wildweb-server.<subdomain>.workers.dev
   VITE_TURNSTILE_SITE_KEY=<TURNSTILE_SITE_KEY>
   WILDWEB_CHROME_EXTENSION_KEY=<the MIIB... line from step 4>
   ```

   These are the only settings the extension has. The server URL and Supabase settings come only from these build-time values; nothing is typed in by players or fetched at runtime.
2. 🤖 ⌨️ Build and package:

   ```bash
   pnpm package:extension
   ```

   The script:
   - checks the four `VITE_*` values are present and use `https://`, and refuses outright if the Supabase value is a secret/`service_role` key,
   - checks `extension/public/manifest.json` and `extension/package.json` have the same version,
   - runs the production Vite build with exactly those values,
   - refuses to package source maps, `.env` files, `.pem` keys, or the secret Supabase key,
   - writes `dist/wildweb-extension-v<version>.zip` for **Edge Add-ons** (no `key` in the manifest; the store assigns the id),
   - writes `dist/wildweb-extension-v<version>-chrome-testers.zip` for **Chrome testers** (manifest pinned to **CHROME_ID**),
   - writes `dist/wildweb-extension-v<version>-firefox.zip` for **Firefox Add-ons**: exactly the same files with the Firefox manifest (sidebar instead of side panel, event-page background, add-on id `wildweb@nordicnode`, Firefox 140+, data collection declaration; ADR-0032),
   - re-reads every zip to confirm `manifest.json` is at the root.

   Without the settings it stops and lists what is missing. `pnpm package:extension --allow-unconfigured` builds a zip named `...-unconfigured.zip` with sign-in switched off; that is only for checking the package, never for testers.
3. For each new tester release, bump `"version"` in both `extension/public/manifest.json` and `extension/package.json` (for example `0.1.1`), then run the command again. Edge, Chrome and Firefox only update to a higher version number.

## 8. Edge Add-ons id and final wiring

Microsoft Edge Add-ons is free. Partner Center shows the extension's id as soon as the package is uploaded, before you submit anything, and the reviewers need sign-in to work, so wire the id up first.

1. 🖱️ Register as an Edge extension developer at <https://partner.microsoft.com/dashboard/microsoftedge/public/login?ref=dd> with a personal Microsoft account (free; choose **Individual**).
2. 🖱️ **Create new extension** → drag in `dist/wildweb-extension-v<version>.zip`. On the extension's **Overview** page copy the **Extension ID** as **EDGE_ID**. Stop here; do not press Publish yet.
3. ⌨️ Allow both ids on the Worker (comma-separated, no spaces needed):

   ```bash
   cd server
   pnpm exec wrangler secret put EXTENSION_ORIGIN
   # paste: chrome-extension://<EDGE_ID>,chrome-extension://<CHROME_ID>
   cd ..
   ```

   A secret change takes effect immediately; no redeploy needed.
4. 🖱️ Supabase → **Authentication** → **URL Configuration** → **Redirect URLs** → add `https://<EDGE_ID>.chromiumapp.org/**`. (Edge also uses `chromiumapp.org` redirect addresses.)
5. You do not need to rebuild: the id is not baked into the build.
6. Fill in the listing from `docs/store/edge-listing.md` when you are ready to submit. Submitting is a separate, deliberate step.

## 8b. Firefox Add-ons (AMO)

Firefox Add-ons is free. Unlike Edge, the Firefox id is fixed in the repo (`wildweb@nordicnode`), so the Worker and Supabase were already wired in steps 5 and 6. Check them:

1. ⌨️ Worker: `FIREFOX_EXTENSION_ID` is set to `wildweb@nordicnode` (step 6). Without it, CORS refuses Firefox and the Turnstile page refuses the Firefox redirect.
2. 🖱️ Supabase Redirect URLs contain `https://73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org/**` (step 5).
3. ⌨️ Optional, before uploading: `pnpm lint:firefox` builds `extension/dist-firefox/` and runs Mozilla's `web-ext lint` on it. It must report 0 errors. The expected warnings are listed in ADR-0032.
4. 🖱️ Sign in at <https://addons.mozilla.org/developers/> with a Firefox account (free). **Submit a New Add-on**:
   - For the closed alpha choose **On your own** (unlisted): AMO signs it and gives you an `.xpi` that testers install permanently, with no public listing. At launch, submit a new version **On this site** (listed) using `docs/store/amo-listing.md`.
   - Upload `dist/wildweb-extension-v<version>-firefox.zip`.
   - AMO asks whether you used minifiers or bundlers: answer **yes** and upload a source zip (see `docs/store/amo-listing.md`, "Source code"). Reviewers rebuild it and compare.
5. Once signed, send testers the `.xpi` (unlisted) or the listing link. Until then testers can load the zip temporarily (`docs/TESTERS.md`, Firefox).

The add-on id must never change after the first upload: AMO ties the listing to it and Firefox derives the sign-in redirect address from it.

## 9. Smoke test

Run these after every deploy. Replace the placeholders.

**Server (⌨️, about 2 minutes):**

```bash
W=https://wildweb-server.<subdomain>.workers.dev
curl -s $W/health
# expect {"ok":true,"version":"0.1.0"}

curl -s -o /dev/null -w "%{http_code}\n" $W/me
# expect 401 (signed-in routes refuse requests without a token)

curl -s $W/dens/snapshot | head -c 200; echo
# expect {"dens":[...]} ({"dens":[]} on a fresh database). An error here means
# SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is wrong, or the migrations were not applied.

curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS \
  -H "Origin: chrome-extension://<CHROME_ID>" -H "Access-Control-Request-Method: GET" $W/health
# expect 204. A 403 means EXTENSION_ORIGIN does not contain this id.

curl -s -o /dev/null -w "%{http_code}\n" \
  "$W/turnstile?redirect_uri=https://<CHROME_ID>.chromiumapp.org/turnstile"
# expect 200 (the verification page). 400 means EXTENSION_ORIGIN or TURNSTILE_SITE_KEY is missing.

curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS \
  -H "Origin: moz-extension://00000000-0000-4000-8000-000000000000" \
  -H "Access-Control-Request-Method: GET" $W/health
# expect 204. A 403 means FIREFOX_EXTENSION_ID is not set.

curl -s -o /dev/null -w "%{http_code}\n" \
  "$W/turnstile?redirect_uri=https://73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org/turnstile"
# expect 200. 400 means FIREFOX_EXTENSION_ID is missing or not wildweb@nordicnode.
```

Keep a live log open while testing the extension: `pnpm --filter @wildweb/server exec wrangler tail`.

**Extension (🖱️, about 5 minutes, in Chrome):**

1. Install `dist/wildweb-extension-v<version>-chrome-testers.zip` as in `docs/TESTERS.md`. On `chrome://extensions` the Wildweb card's ID must equal **CHROME_ID**.
2. Click the Wildweb toolbar icon. The side panel shows **Sign in with Google** and **Sign in with GitHub** enabled, and no "not configured" note.
3. Sign in with GitHub. A browser sign-in window opens, then closes.
4. Complete the Turnstile check when asked, pick a tribe and hatch your starter.
5. Open a well-known site (for example `github.com`) and press **Scout** in the side panel. It shows the den and your energy goes down by 1.
6. In Supabase → **Table Editor**, `profiles` has your row and `creatures` has your starter.
7. The next day, `select * from public.heartbeat;` in the SQL editor shows a `beat_at` from 00:00 UTC (the keep-alive cron ran).

**Firefox (🖱️, about 5 minutes):** load `dist/wildweb-extension-v<version>-firefox.zip` as in `docs/TESTERS.md` (Firefox), click the Wildweb toolbar button (the sidebar opens), then repeat steps 3 to 5 above in the sidebar. Also press **Open the Hub**: the world map opens in a tab.

If sign-in fails: "redirect" errors mean the `chromiumapp.org` URL is missing from Supabase Redirect URLs, or the extension id differs from the one you allowed; "Failed to fetch" or CORS errors in the side panel's console mean `EXTENSION_ORIGIN` is missing that id.

## Known limits of the free setup

- Workers free: 100,000 requests per day across all players, 10 ms CPU per request. Watch **Workers & Pages** → `wildweb-server` → **Metrics**.
- Supabase free: 500 MB database and the usual free-plan rate limits on Auth. Watch **Project Settings** → **Usage**.
- Google sign-in in **Testing** mode only lets listed test users in (up to 100).
- Firefox: the alpha's unlisted `.xpi` updates only when testers install the next one; a temporary `about:debugging` install disappears when Firefox restarts.
- Chrome testers install by hand and do not get automatic updates; send them the new zip each release (ADR-0026).
