# Wildweb handoff

> **Code agent: start with [docs/CODE-AGENT-BRIEF.md](CODE-AGENT-BRIEF.md)** (task queue, rules, numbering). Then read this file, in particular "Work split and file ownership" and "Rules for the next agent". Append what you did to the "Code agent log" at the end.

Read this first if you are picking up development (a person or an AI agent). It is the single entry point; everything else is linked from here. Keep it current when milestones land.

## What Wildweb is
A browser-extension MMO (Chrome, Edge, Firefox; MV3). Every website is a place in a pixel-art world of six biomes. Players join one of three tribes, catch and raise creatures while they browse, hold dens on sites, fight for them (KO only, never death), and cooperate against the Blight. Owner: Mikey (solo dev).

## Owner's standing rules
- **Make the best game possible.** Design, balance and merge calls are delegated to the developer; use good judgment, inside the rules below.
- **One art style.** Everything drawn next to a creature must look like the same artist made it (docs/ART.md). No asset packs, no mockups shipped as art.
- **Procedural everything.** Creatures, lairs, map features and names are generated from seeds in code, deterministically; no hand-placed content that does not scale.
- **No mockups.** Show real renders from the real code (preview sheets, screenshots of the built extension), never a painted "what it could look like".
- **Ask Mikey first** before spending money, adding paid services, changing CI (`.github/workflows`), or submitting to any store.
- **$0 budget until March 2027**, and real people must be able to play before then. Target about 100 players first; free tiers only (Cloudflare Workers free, Supabase free; no per-action KV writes).
- **Focused PRs:** one change per PR, with an ADR in docs/DECISIONS.md and tests that check real behaviour. Merge (squash) only when both `ci` and `extension-e2e` are green. Never leave main red. Push to origin after each meaningful commit.
- **Inspect every creature** a creature change can produce: look at the preview sheets yourself, creature by creature, before calling it done.
- Non-negotiables (see `docs/design/contributor-brief.md`): no perma-death (KO + recovery, creatures never deleted or stolen); server-authoritative; browsing processed on-device only (the current site's domain sent only on a player action, verified and keyed with a secret pepper by the Worker, never logged or stored; ADR-0043); no remote code; cosmetic-only monetisation; fixed permission list.

## Work split and file ownership
Mikey split the work (2026-12-30). Two teams work in parallel on the same repo:

- **Graphics: Hark** (Mikey's assistant). Creature parts, variants and the quality gate; all map art, lairs and landmarks; UI art; screenshots and store imagery.
- **Code: the code agent** (a separate model, run unattended for long sessions). L4 quests, server endpoints, the breeding endpoint, deploy plumbing, scale work, bug fixes, tests and docs for those.

Paths owned by **graphics** (the code agent does not change these; if a code change needs one, open an issue or leave a note in the Code agent log):
- `shared/src/creature-*.ts` that decide how a creature looks: compose, genome, families, features, feature-art, marks, palette, parts, quality, skeleton, variants. Exceptions owned by **code**: `creature-stats.ts` (stats, XP, `grantXp`), `creature-types.ts` and `creature-species.ts` (battle types and species data); ask graphics before changing the genome shape or `breed`.
- `scripts/art/` (atlas, fit table, previews, QA, world icons).
- `data/creature-bases.json`, `data/creature-parts.json`, `data/creature-fit.json`, `data/creature-variants.json`.
- `extension/public/art/`, `extension/public/fonts/`, `extension/src/art.ts`, `extension/src/creature-art.ts`.
- `extension/src/hub/atlas/` (terrain, paint, features, labels, lairs, landmarks, icons, sprites, style) and the visual parts of `extension/src/hub/atlas-view.ts`.
- CSS and visual markup: `extension/src/*.css`, `extension/src/hub/hub.css`.
- `docs/ART.md`, `docs/screenshots/`, `docs/store/` images.
- Tests of those: `shared/test/creature-*.test.ts`, `shared/test/wild-genome.test.ts`, `extension/test/art.test.ts`, `extension/test/atlas.test.ts`, `extension/test/creature-*.test.ts`.

Everything else is **code**: `server/`, `supabase/` (migrations, SQL tests), `shared/src/` outside the creature art files (battle, encounter, den, den-key, classify, public-suffix, wild-daily, world, worldmap, energy, tend, stats), `extension/src/` logic (background, sidepanel logic, api, auth, session, visits, wild-keys, flow, onboarding, hub data sources and den card logic), `scripts/` outside `scripts/art/`, `docs/DEPLOY.md`, `docs/DEVELOPING.md`, `docs/PLAN.md`.

Shared: `docs/DECISIONS.md` (each side adds its own ADRs), this file, `README.md`.

Numbering: graphics ADRs continue from 0048 (0049, 0050, ...). **The code agent takes ADRs 0100+ and owns migrations 0017+.** Check `docs/DECISIONS.md` and `supabase/migrations/` before taking a number.

How to coordinate:
- Separate branches, one small PR each, prefixed by owner (`feat/`, `fix/`, `docs/` as usual; graphics branches touch only graphics paths).
- Each side reviews only for its own paths; a PR that must touch the other side's paths says so in its description and keeps that part minimal.
- Rebase on `origin/main` often (before every push of a long branch); never force-push `main`.
- A change to a shared interface (genome shape, `CreatureRender`, `MapDataSource`, `grantXp`) gets an ADR and a note in the Code agent log.
- Stored genomes must stay valid (rule 1): new genome fields are optional, and old genomes must still validate and draw.

## Rules for the next agent
The next developer may be a model with weaker visual judgment. These rules are not optional:
1. **Keep patches small and focused.** One concern per PR. Do not refactor files you do not need to touch.
2. **Anything the player SEES needs Mikey's explicit approval before merging**: creature parts, variants, colours, marks, map art, lairs, landmarks, UI, icons. Produce the preview sheets (commands below), attach or link them in the PR, and wait for Mikey's "yes". Green CI is not approval.
3. **Never re-enable a code-drawn feature kind** (`ENABLED_FEATURE_KINDS`, ADR-0046) without a 20-body, zero-defect sheet for that kind approved by Mikey.
4. **Before every creature PR** run the creature QA script and the gate tests and paste the numbers into the PR: 0 faults after the gate, 0 off the ground line, near-duplicates at or below 1.0% of 2,000 and 1.5% of 4,000, repair rate under 10%.
5. Never change `.github/workflows`, the permission list, or anything that costs money without asking Mikey.
6. If stuck twice on the same failure, stop: push the WIP branch, write what is blocked in the ADR's status block and in the log below, and move to the next task.

Exact commands (from the repo root, Node 24, pnpm, ImageMagick 7 for the art scripts):

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build          # what `ci` runs
pnpm --filter @wildweb/extension e2e                             # what `extension-e2e` runs (needs playwright chromium)

# Creature QA (must print 0 faults after the gate and 0 off the ground line)
node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts 10000 4000
node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts 10000 2000

# Creature gate tests
pnpm --filter @wildweb/shared exec vitest run test/creature-quality.test.ts test/creature-coherence.test.ts test/creature-features.test.ts test/creature-polish.test.ts test/wild-genome.test.ts

# After changing parts, the composer or the gate: rebuild the fit table
node --import ./scripts/art/ts-hooks.mjs scripts/art/build-creature-fit.ts

# Preview sheets (look at every creature): preview, 300, breeding, founders,
# variants, titanborn, shape genes, per-body sheets, review, debug
node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts /tmp/wildweb-previews
```

## Where things are
- `docs/DEVELOPING.md`: workspaces, commands, local dev, packaging, env vars and secrets, loading the unpacked extension.
- `docs/PLAN.md`: milestones. `docs/DECISIONS.md`: every ADR (0001 onward). `docs/DEPLOY.md`: free-tier deploy steps. `docs/TESTERS.md`, `docs/store/`: distribution. `docs/ART.md`: art pipeline and style rules.
- `docs/design/`: the design docs behind the roadmap:
  - `depth-proposal.md`: whole web, co-op and Blight story, PvP and clan wars, world map.
  - `living-world.md`: World Pulse, clock, weather, ecosystems, Blight spread, quests, economy, seasons (milestones L1-L5).
  - `creature-depth.md` + `creature-depth-data-draft.json`: 12 types, stats, 80 techniques, traits, buffs, battle engine v2, orders (milestones D1-D11).
  - `titans.md` + `titans-brand-policy.md`: Capitals and weekly titans on the biggest sites, brand-safe rules (milestones T1-T5).
  - `contributor-brief.md`, `specialist-brief.md`: how parallel contributors work.

## State of main (2026-12-30 evening PST)
Merged earlier: sign-in, tribes, starter hatch; on-device site classifier and tab badge; dens on any site; scout/guard; pixel-art set; Hub; wild encounters, catching and dex; challenge battles with KO and den flips; rate limiting in Postgres; release kit; Firefox support; World Pulse, clock and weather (ADR-0034, migration 0009); procedural creatures from 50 bases (ADR-0033); D1 types (ADR-0035); alpha polish (ADR-0036, 0010); the Blight, Hearts and Cleanse (ADR-0037, 0011); live genomes (ADR-0038, 0012); creature parts fix and quality gate (ADR-0039); D2 creature stats (ADR-0040, 0014); creature polish (ADR-0042).

Merged most recently:
- **#36** verified wild dens, secret pepper, real-visit rule, soft daily cap (ADR-0043, migration 0016).
- **#37** more creature parts: 29 code-drawn feature kinds (ADR-0045).
- **#38** map rebuild: painted atlas with World/Region/Close, rivers, roads, names, search, "you are here", den cards, procedural lairs (ADR-0044).
- **#39** code-drawn features switched off until each reaches base-part quality (ADR-0046).
- **#40** player-facing README with screenshots. **#41** developer guide in docs/DEVELOPING.md.
- **#42** creature coherence: one animal per creature, families and stances, seam/split gate faults (ADR-0047).
- **In progress (graphics): `feat/creature-variety`** (ADR-0048): variety within families (length/span/curl shape genes, kin fit, more swatches), the Titanborn crown seated on the head and a gate check that variant marks are attached. See ADR-0048's status block.

ADRs: 0043-0047 merged, 0048 in progress (graphics). 0041 is taken by `wip/l4-quests`. Migrations: 0015 is taken by `wip/l4-quests` (renumber it to the next free number, 0017 or later, when you rebase it; 0013 reserved and unused), 0016 is verified wild dens; **next free migration is 0017**.

## Deploy needs (alpha)
- Mikey creates the free Supabase, Cloudflare and Edge/AMO accounts himself; never submit to a store without asking him.
- Worker secret **`WILDS_SECRET_PEPPER`** (32+ random characters; see DEPLOY.md). Without it every deep-wilds action answers `503 wilds_unavailable`.
- Apply **migration 0016 together with the Worker that ships ADR-0043**: 0016's attempt-key check rejects the old Worker's catch rows, and the old Worker accepts forged wild keys.
- Set `PRIVACY_POLICY_URL`; run the Firefox smoke test in DEPLOY.md (never verified in a real Firefox).

## Next steps, in order

For the **code agent** (details and acceptance criteria in docs/CODE-AGENT-BRIEF.md):
1. **L4 quests** (`wip/l4-quests`, early stage): rebase onto main; renumber its ADR (0041 is fine to keep if still free, else take 0100+) and its migration (0015 -> 0017+); adapt to the ADR-0043 rename (`denKeyFor`/`wildDenKey` are gone: use `siteKeyFor`/`wildSiteKey` on the device, server-verified den keys on the Worker); grant quest XP through `grantXp(repository, userId, creature, source, amount)` with source `"quest"` and an explicit amount.
2. Breeding endpoint (shape in ADR-0038; use `breedClutch` for varied eggs).
3. Deploy plumbing for the alpha (above), then a scale PR after the alpha (quadtree `MapDataSource` tiles, per-isolate DNS cache).
4. Bug fixes and test gaps as found. Activities/Habits stay parked.

For **graphics** (Hark):
1. Finish `feat/creature-variety` (ADR-0048).
2. Re-enable code-drawn feature kinds one at a time, each redrawn to base-part quality with a 20-body zero-defect sheet approved by Mikey (ADR-0046).
3. Lair kit v2: the swamp nest reads boxy; landmark texture; more bases, tops and props per biome; seasonal and Blighted lairs.
4. Map pan performance on a real GPU (headless e2e uses software GL); road meander and bridges in the Close view; fog cloud polish.
5. Side panel dark art pass (bring it to the Hub's dark pixel theme) and hide the dev env-var note for the alpha.

## Code agent log
Append-only. One entry per session or PR: date and time (PT), branch/PR, what changed, what is blocked, what is next. Never edit earlier entries.

- 2026-12-30 18:50 PT (Hark, graphics): work split recorded; feat/creature-variety in progress.
- 2026-12-30 19:30 PT (Hark, graphics): PR #45 feat/creature-variety (ADR-0048): length/span/curl genes, kin fit, 12 swatches, calmer coats, seated Titanborn crown, `mark` gate fault. QA 0 faults/10k, 0 off ground, 8.2% repaired, near-dupes 0.60%@2k / 1.10%@4k. Next: graphics backlog item 2 (ADR-0046 features).
- 2026-12-30 19:30 PT (Hark, graphics): PR #48 fix/titanborn-look (ADR-0050): Titanborn brick plating replaced by a shaded gold rim on the upper contour (crown kept); Shiny corner sparkle frame replaced by glints set into the coat (no detached pixels). QA 0 faults/10k, 0 off ground, 8.2% repaired, near-dupes 0.60%@2k. Blocked: nothing. Needs code: none.
- 2026-12-30 21:02 PT (code agent): PR #50 feat/l4-quests (ADR-0100, migration 0017): ported wip/l4-quests onto main — server-trusted daily/weekly quests (26 daily + 14 weekly templates), Shells, streaks, `GET /quests`, `POST /quests/claim`, `POST /quests/reroll`, hourly `quest_cleanup`; dropped device/browsing quests; `noteQuest` after scout/guard/catch/cleanse/tend with ADR-0043 den targets; XP through `grantXpSafely` to the partner (source `quest`, template amount + 150 streak bonus); site-less quest eggs (`quest:d<day>`, `quest:w<week>`, `quest:streak:<day>`). Deploy order: apply 0017 before the Worker. Blocked: none. Needs graphics: none. Next: Task 2, quests in the extension (ADR-0101).
- 2026-12-30 21:13 PT (code agent): PR #51 feat/quests-extension (ADR-0101): quests in the extension — `getQuests`/`claimQuest`/`rerollQuest` API client, pure view helpers in `extension/src/quests.ts`, text-only quest card in `renderQuests` (Shells, streak, Daily/Weekly rows, Claim and Reroll buttons), quest error copy. No migration, no server change, no CSS/graphics. Blocked: none. Needs graphics: quest card art, Shells icon, progress bars (data: GET /quests, render in sidepanel.ts renderQuests). Next: Task 3, egg hatching (ADR-0102, migration 0018).
- 2026-12-30 21:20 PT (Hark, graphics): branch fix/titanborn-crown-rim (ADR-0051): Titanborn spike tips keep their coat so jagged backs never read as a second crown; brightest gold kept for the crown; pale coats get one soft row. QA 0 faults/10k, 0 off ground, 8.2% repaired, near-dupes 0.60%@2k / 1.10%@4k. Waiting on Mikey's look. Needs code: none.
- 2026-12-30 21:37 PT (code agent): PR #53 feat/egg-hatching (ADR-0102, migration 0018): egg hatching — `eggs.hatch_at` (`found_at + 24 h`, trigger default; existing rows backfilled), `eggs.genome`/`training`/`hatched_at`, `hatch_egg` RPC under profile + egg row locks (owner, ready, one hatch, roster cap 200), `GET /me` `eggs[]` (`id`, `speciesId`, `hatchAt`, `bred`), `POST /eggs/hatch` (`egg_not_found`/`egg_hatched`/`egg_not_ready`/`roster_full`), text-only Eggs card in the side panel. Deploy order: apply 0018 before the Worker. Blocked: none. Needs graphics: egg sprite and hatch animation (data: GET /me eggs[], POST /eggs/hatch, render in sidepanel.ts renderEggs). Next: Task 4, breeding endpoint (ADR-0103, migration 0019).
- 2026-12-30 21:50 PT (code agent): PR #54 feat/breeding (ADR-0103, migration 0019): breeding endpoint — `creatures.bred_at`, `eggs.request_id` (unique per owner), `breed_creatures` RPC under profile + parent locks (ownership, distinct parents, KO, 72 h parent cooldown with `retry_at`, 2 bred eggs per player per UTC day, idempotent `request_id`, egg with `genome`/`training`/`request_id`/`hatch_at = now + 24 h`, parents stamped `bred_at` only), `POST /breed` with shared `breed()`/`inheritTraining()` on seed `breed:v1:<GAME_SEED>:<userId>:<requestId>` (founder genome fallback, `validateGenome` guard, client genome ignored), `breed_cap`/`breed_cooldown`/`same_parent` error codes, text-only Breeding card in the side panel. Deploy order: apply 0018 then 0019 before the Worker. Blocked: none. Needs graphics: breeding screen, parent/child preview (data: POST /breed, render in sidepanel.ts renderBreeding). Next: Task 5, real den strength tier in the snapshot (ADR-0104, migration 0020).
- 2026-12-30 22:06 PT (code agent): PR #55 feat/den-tier (ADR-0104, migration 0020): real den strength tier in the snapshot — `shared/src/den.ts` `DenTier`/`DEN_TIER_THRESHOLDS` [4, 9, 15]/`denTierAt`/`isDenTier`; `den_snapshot(p_now)` recreated returning `(domain, owner_tribe, tier int)` from `current_den_strength` (15/9/4 thresholds, live-guard filter, service_role only); `DenSnapshotEntry.tier`, Supabase map with 0 fallback, in-memory `denTierAt(effectiveStrength)`; extension parses optional `tier`, caches `tiers` (old snapshots without tiers still parse) and exposes `DenPoint.tier` (0 default) without changing how lairs are drawn; PGlite parity test + exact thresholds, payload-size test (one digit per den, < 800 bytes for 10 dens), `Cache-Control: public, max-age=600` kept. Deploy order: apply 0020 before the Worker. Blocked: none. Needs graphics: lair size tier from DenPoint.tier (datasource.ts) instead of weight. Next: Task 6, den battle history (ADR-0105).
- 2026-12-30 22:26 PT (code agent): PR #56 feat/den-battle (ADR-0105, no migration): den battle history for the den card — `GET /dens/battle?denKey=<key>` (`requireAuth` + `enforceRateLimit`, `server/src/den-battle.ts`): validates curated or strict wilds den key with `resolveDenKey` (no `site`, no DNS, nothing logged/stored), missing/empty → 400 `bad_request`, invalid/unknown or no battle → 404 `no_battle`; response `{ denKey, winner, flipped, attackerTribe, defenderTribe, createdAt, log }` with `log` rebuilt by shared `battleLogFor` (same `BattleLog` as the challenge response) and no player ids, names, request id, seed, input, knockedOut or energy; `ChallengeRepository.latestDenBattle` in Supabase (existing `battles_den_created_idx`, `order=created_at.desc&limit=1`) and memory repo; extension `getDenBattle`, `battleTextLines`, `lastBattleView`, text-only "Last battle" button in `hub/den-card.ts` for any den key (signed-in gated, loading/shown/error states), `no_battle` error copy. Deploy order: Worker and extension together; no migration. Blocked: none. Needs graphics: animated battle replay in den card. Next: Task 7, dev env-var note check (ADR-0106 or log-only).
- 2026-12-30 22:43 PT (code agent): Task 7 dev env-var note (log-only, no ADR/PR): no code change needed — `pnpm package:extension` refuses unconfigured builds without `--allow-unconfigured` (all four `VITE_*` values required for `configured`), so any normal packaged tester build has sign-in and Turnstile configured and never renders the `unconfigured` or `turnstile-unconfigured` notes; the only unconfigured packaged zip is the explicit `--allow-unconfigured` dev build (named `...-unconfigured.zip`) and `extension/e2e/extension.spec.ts:132` expects that note there. Closed with nothing changed.
- 2026-12-30 22:43 PT (code agent): PR #57 feat/deploy-check (ADR-0107, no migration): deploy readiness check — `scripts/check-deploy.ts` + root script `deploy:check` (`node scripts/check-deploy.ts`, read-only, no network/secrets, not in CI): migrations `NNNN_name.sql` in order with only known gaps 0008/0013/0015, `server/wrangler.toml` crons match `CRON_SCHEDULES` in `server/src/scheduled.ts` (missing/duplicate error, extra warn), every `ServerEnv` name in `server/src/config.ts` listed in `docs/DEPLOY.md`, every `VITE_*` in `extension/src/config.ts` listed in `.env.production.example` (stale warns), warns on empty `PRIVACY_POLICY_URL` in `extension/src/sidepanel.ts` (missing constant errors); one line in `docs/DEPLOY.md` step 0; `extension/test/check-deploy.test.ts` covers fixtures, the real repo (0 errors, 1 privacy warning), missing checkout and the node CLI. Deploy order: none (local tool). Blocked: none. Needs graphics: none. Next: Task 9, Blighted creature trait and purification (ADR-0108, migration 0021).
- 2026-12-30 23:12 PT (code agent): PR #59 feat/blight-purify (ADR-0108, migration 0021): Blighted creature trait and purification — `creatures.blighted_at`/`cleansed_at`/`blight_care_days` (0–7)/`blight_care_day`; `attempt_catch` recreated with trailing `p_blighted boolean default false` (Worker passes `spawn.blighted`; existing 13-arg calls default false; Blighted catch stamps `blighted_at = p_now`); `tend_creature` recreated with trailing `p_care_days int default 7` (`BLIGHT.careDays`): KO tending keeps all 0010 rules and also counts one care day per UTC day, a healthy (or KO-expired) Blighted creature can be tended once per UTC day (`tend_cooldown` with next-00:00-UTC `retry_at`), seventh distinct care day sets `cleansed_at = p_now`, no stat/energy change; `/me` exposes `blighted`/`cleansed`/`blightCareDays` on every creature (existing creatures false/false/0); extension `blightTraitText` in `panel-state.ts` shows "(Blighted, 3/7 days of care)" or "Cleansed" as text on the home creature card (no CSS/art; genome variant marks untouched). Deploy order: apply 0021 before the Worker. Blocked: none. Needs graphics: Blighted/Cleansed creature visuals. Next: Task 10, L5 species abundance (ADR-0109, migration 0022).
- 2026-12-30 23:12 PT (code agent, final entry — winding down per Mikey/Hark; Hark takes over): Merged today: PR #50 (ADR-0100, migration 0017, b87d44d), PR #51 (ADR-0101, 197b9db), PR #53 (ADR-0102, migration 0018, 59c20df), PR #54 (ADR-0103, migration 0019, 13110ed), PR #55 (ADR-0104, migration 0020, e5d56b1), PR #56 (ADR-0105, 4dae6ca), PR #57 (ADR-0107, 29f466d) and PR #59 (ADR-0108, migration 0021, branch feat/blight-purify, merged with this entry on green checks); Task 7 closed log-only (no code change, ADR-0106 unused). In progress: none — Task 9 is PR #59; no work left on it. Remaining queue in order: Task 10 L5 species abundance (ADR-0109, migration 0022; server + shared only, `A[b][s]` 0.1–2.0 hourly update inside `world_tick()` with TS reference + plpgsql port + parity test, spawn weight × A, below 0.3 "Scarce" with catch XP halved, pulse size budget test, extension "Scarce"/"Abundant" tag); stretch S1 guard decay in Blighted cells (ADR-0110); stretch S2 per-isolate positive DNS cache for `resolveDenTarget` keyed by den key, TTL ≤ 10 min (ADR-0111); stretch S3 battle engine v2 design spike, ADR-0112 `Status: Proposed` only. Open Needs graphics lines: quest card art, Shells icon, progress bars (data: GET /quests, render in sidepanel.ts renderQuests); egg sprite and hatch animation (data: GET /me eggs[], POST /eggs/hatch, render in sidepanel.ts renderEggs); breeding screen, parent/child preview (data: POST /breed, render in sidepanel.ts renderBreeding); lair size tier from DenPoint.tier (datasource.ts) instead of weight; animated battle replay in den card; Blighted/Cleansed creature visuals. Deploy notes (migration order): apply before the Worker, in order, 0017 quests → 0018 egg hatching → 0019 breeding (after 0018) → 0020 den tier → 0021 blight purify (0021 before the Worker that ships ADR-0108); ADR-0101/0105/0107 need no migration; known migration gaps are only 0008, 0013, 0015; `pnpm deploy:check` reports 0 errors and 1 warning (`PRIVACY_POLICY_URL` empty in extension/src/sidepanel.ts — do not set it; needs Mikey's hosted policy URL). Note: PR #59's merge commit carries Hark's ADR-0049/0052 graphics commits already on main (merged in to resolve branch freshness; checks re-run green).
- 2026-12-31 07:40 UTC / 2026-12-30 23:40 PT (Hark, lead): Hark now leads all of Wildweb (graphics and code) after the code agent's wind-down; the queue in its 23:12 PT entry is Hark's. Code ADRs continue at 0109, migrations at 0022; graphics ADRs at 0054. Branch feat/sidepanel-dark (ADR-0053): side panel on the Hub's dark pixel theme (tokens, bundled fonts, square frames, gold primary buttons), stat-panel tweaks scoped to the panel, `pnpm shots home,breed` shoots the signed-in panel against a local demo API (dist-demo, .invalid hosts). Draft PR for Mikey's look; never merged without his yes. Blocked: none. Next: ADR-0054 quest card art (Shells icon, progress bars), then eggs, breeding, Blighted/Cleansed visuals; then code queue Task 10 (ADR-0109, migration 0022).
- 2026-12-31 PT (Hark, lead): PR feat/quest-art (ADR-0054, no migration): quest tiles with a procedural pixel Shells icon and segmented pixel progress bars (`pixel-icons.ts`, `pixel-icons.test.ts`). Next graphics: ADR-0055 eggs, 0056 breeding preview, 0057 Blighted/Cleansed; then code Task 10 (ADR-0109, migration 0022).
- 2026-12-31 PT (Hark, lead): PR feat/breed-preview (ADR-0056, no migration): breeding picker shows parent slots and a mystery egg. Next graphics: ADR-0057 Blighted/Cleansed; then code Task 10 (ADR-0109, migration 0022).
- 2026-12-31 PT (Hark, lead): PR feat/blight-art (ADR-0057, no migration): Blighted/Cleansed marks, care pips, tinted/glowing sprites; Blighted creatures keep a home card. Next: code Task 10 (ADR-0109, migration 0022).
- 2026-12-31 PT (Hark, lead): PR feat/abundance (ADR-0109, migration 0022): species abundance L5 slice — `shared/src/world/abundance.ts`, `abundance_tick` + `world_tick()` recreated, spawn weight × A, Scarce halves catch XP, extension text tag. Needs graphics: abundance tag styling. Next: S1 ADR-0110 guard decay in Blighted cells, S2 ADR-0111 DNS cache, S3 ADR-0112 Proposed.
- 2026-12-31 PT (Hark, lead): PR feat/guard-decay-blight (ADR-0110, migration 0023): guards fade 1.5x faster in Blighted dens — hourly Worker step `blight_guard_decay` (after world_tick, before den_decay) calls `den_guard_keys()` + `age_den_guards()`, shifting guard posts 30 min back; `shared/src/den.ts` maths, `GameRepository.ageBlightedGuards`. Deploy: apply 0023 before the Worker. Next: S2 ADR-0111 DNS cache, S3 ADR-0112 Proposed.

- 2026-12-31 06:50 PT, Hark: S2 done on feat/dns-cache (ADR-0111): per-isolate positive DNS cache (TTL 10 min, 2000 entries) in createDenTargets. Next: S3 ADR-0112 Proposed only.
- 2026-12-31 PT (Hark, lead): S3 done: ADR-0112 battle engine v2 design spike, Status: Proposed, docs only (branch docs/adr-0112-battle-v2). Code queue now empty; next up is Mikey's call on ADR-0112 and the animated battle replay (Needs graphics).
- 2026-12-31 09:30 PT (Hark, lead) — code agent resumes: Capy is back, so the DeepSeek code agent takes the bulk code work again. New queue in docs/CODE-AGENT-BRIEF.md §5: Task 11 herd migrations (ADR-0113, migration 0024), Task 12 rumours (ADR-0114), Task 13 Chronicle (ADR-0115), Task 14 site of the day (ADR-0116), Task 15 forage + materials v0 (ADR-0117), stretch S4 roamer, S5 community goal. ADR-0112 battle v2 stays Proposed until Mikey decides. Deploy migration order now 0017 → 0023 (0022 abundance, 0023 blight guard decay; apply before the Worker). Hark open PRs: #70 README creature images (approved), #71 lair size from real den tier (ADR-0058, awaiting Mikey). Graphics queue (Hark): animated battle replay in the den card, lair kit v2, Close-view road gaps, then art for the new Needs graphics lines as they land. Next numbers: code ADR 0113, migration 0024, graphics ADR 0059.
- 2026-12-31 09:25 PT (Hark, lead): Mikey chose the full creature-depth battle system. ADR-0112 superseded; CODE-AGENT-BRIEF §5 now starts with B1–B6 (D3–D8: engine v2 core, traits/statuses/field, orders, doubles + go-live behind a flag, learnsets, evolution) before Tasks 11–15. Den fights cap at 3 defenders; the 8 h KO rule stands. Hark owns all battle visuals (type badges exist; status icons, animated replay, two-slot battle view, evolved forms).
- 2026-12-31 09:15 PT (Hark, lead): PR #69 merged (README reshoot + Pixelify fi/fl ligature fix). PR #70 README creature images (waits for Mikey). Reviewed #55's datasource.ts tier plumbing: fine. feat/lair-tier (ADR-0058): held dens' lairs sized from the real snapshot tier via `lairTierOf`; shots den-click fix.
- 2026-12-31 09:50 PT (Hark, lead): fix/world-glyph-labels (ADR-0059): World view weather glyphs keep off labels and den icons; biome subtitles 30 px under titles. From the outside review relayed by Mikey; next from it: Shiny strength, Gilded at small sizes, rock-pile bodies, side-panel body font.
- 2026-12-31 09:55 PT (code agent): feat/battle-v2-core #76 (ADR-0113, migration 0024): battle engine v2 core (D3/B1) — pure integer deterministic `shared/src/battle/v2/` (`simulateBattleV2`, `toBattleLogV2`): damage formula §4.7 (floor-per-step basis points, STAB, type chart, spread ×0.75, crit/high crit, seeded roll 0.90–1.00, chemistry +2 stamina on ×2+), stamina/Rest/regen/overexertion + Winded, priority tiers with Quick ×1.5 / Slow ×0.5 Wits, cooldowns (usable turn + cd + 1), 12-turn cap (defender holds), 1–2 active slots + reserve entry, default AI, compact `events[]` log (round, tech, rest, hit, miss, sta, status, ko, enter, end; HP after each HP-changing event); first 40 techniques in `data/techniques.json` with schema tests; migration 0024 `battles.version` (1/2, default 1) + `creatures.loadout` shape check + `set_creature_loadout` RPC; `POST /creatures/loadout` (auth + rate limit, free, Worker validates ids) and `/me` effective loadout (species default until saved); `battleLogFor` refuses version 2 until B4; extension plain-text loadout editor on home cards (existing classes, no CSS). `/challenge` stays v1 and writes version 1; v2 goes live behind a named rule flag only after B4's balance test. Deploy order: apply 0024 before the Worker. Blocked: none. Needs graphics: loadout editor styling and technique list/icons; battle v2 replay presentation. Next: B2 = D4 traits, items, statuses, buffs, field (ADR-0114, migration 0025 if needed).
- 2026-12-31 10:05 PT (Hark, lead): ADR-0114 CI saves Actions minutes (docs/draft skip, e2e only on game code, Playwright cache). Actions minutes ran out Dec 31; until the Jan 1 reset, merges go ahead on a full local check (Mikey OK). Code agent: next code ADR is 0115.
- 2026-12-31 10:05 PT (Hark, lead): feat/shiny-pop (ADR-0060): Shiny coats turn 70° with a chroma floor; test shared/test/shiny.test.ts.
- 2026-12-31 10:20 PT (Hark, lead): feat/shiny-pop v2 after review: safe coat turns (no muddy/washed/Frost-like), lightness band, marking chroma cap, glints kept; test over 1000 creatures.
- 2026-12-31 10:00 PT (Hark, lead): feat/shiny-pop v3: target hues round the wheel from a per-creature seed, chroma floor 0.11, grey coats tinted outright, hue-spread test.
- 2026-12-31 10:12 PT (Hark, lead): feat/shiny-pop v4: no brown/dark landings, Shiny after other tints, soft halo (drawShinyHalo).
- 2026-12-31 10:25 PT (Hark, lead): feat/gate-legs-heads (ADR-0061): hip-bar and box-head faults; fit table +2 blocked pairs. Next graphics ADR 0062.
- 2026-12-31 10:50 PT (Hark, lead): feat/gilded-facets (ADR-0062): Gilded lattice on the 48 px sprite at 6 px pitch, brighter gold tint. Next graphics ADR 0063.
