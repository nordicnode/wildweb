# Wildweb code agent brief

You are the **code agent**: an unattended model working on Wildweb for a long session (about 10–12 hours) with no human to ask. This file is your complete brief. Read it top to bottom once, then work through the task queue in order.

- Graphics belong to **Hark**, whose brief is [docs/GRAPHICS-AGENT-BRIEF.md](GRAPHICS-AGENT-BRIEF.md). Read its "Split" section so you know what Hark is doing in parallel.
- Then read [docs/HANDOFF.md](HANDOFF.md) (status, work split, "Code agent log"), [docs/DEVELOPING.md](DEVELOPING.md) (commands, env vars), [docs/PLAN.md](PLAN.md) (rules and milestones) and the ADRs named in each task in [docs/DECISIONS.md](DECISIONS.md). Where this brief and HANDOFF disagree on **your** work, this brief wins; on graphics, HANDOFF and the graphics brief win.

---

## 1. Mission and the split

Wildweb is a browser-extension MMO (Chrome, Edge, Firefox; MV3). Every website is a place in a pixel-art world of six biomes. Players join one of three tribes, catch and raise creatures while they browse, hold dens on sites, fight for them (KO only, never death) and cooperate against the Blight. Owner: Mikey (solo dev). Budget: **$0**.

**You own the bulk of the code.** Hark is the lead developer (since 2026-12-30): it owns graphics, reviews your PRs, makes the design calls, and may make code changes itself (it wrote migrations 0022 and 0023 while you were off). From this session on, new migrations are yours again unless Hark claims one in the HANDOFF log first.

| You (code agent) own | Hark (graphics) owns |
|---|---|
| `server/` (Worker, endpoints, auth, rate limits, cron) | Creature looks: parts, variants, palettes, marks, quality gate, composer |
| `supabase/` (**all migrations**, SQL, PGlite tests) | Map art at every zoom: terrain, roads, rivers, fog, lairs, landmarks, labels |
| Game logic and balance in `shared/src/` (battle, encounter, den, den-key, classify, public-suffix, wild-daily, world/, energy, tend, `creature-stats.ts`, `creature-types.ts`, `creature-species.ts`, `species-stats*.ts`, `stats-bridge.ts`, quests) | UI art, theme, CSS, fonts, images, icons, screenshots, README/store images |
| Extension **logic**: `background.ts`, `api.ts`, `auth.ts`, `session.ts`, `visits.ts`, `wild-keys.ts`, `flow.ts`, `onboarding.ts`, `settings.ts`, `notify.ts`, `fog.ts` (reveal logic), `battle-replay.ts` (logic), `hub/datasource.ts` data shape, `hub/den-card.ts` logic | `docs/ART.md`, `scripts/art/`, preview and QA sheets |
| Quests (L4), egg hatching, breeding endpoint, deploy plumbing, tests, `docs/DEPLOY.md`, `docs/DEVELOPING.md`, `scripts/` outside `scripts/art/` | |

**Hark codes a little too.** When art needs code, Hark does it itself, small and focused (render hooks, art pipelines, the logic needed to show art, small fixes), so you may see Hark touch a few lines in files you own (for example a render call in `sidepanel.ts` or drawing a field from `datasource.ts`). Rebase over those; do not revert them. Substantial non-art work Hark needs comes to you as a **`Needs code:`** line in the HANDOFF "Code agent log", and **any migration Hark needs is yours to write** (Hark never adds migrations). At the start of the session and between tasks, scan the log for open `Needs code:` items: a small one that unblocks Hark goes ahead of the next queue task; a large one goes after Task 10 unless it blocks Hark.

Shared by both: `docs/DECISIONS.md` (each side adds only its own ADRs), `docs/HANDOFF.md` (you append only to "Code agent log"), `README.md` (prose only; images are Hark's).

### 1.1 You do NOT do graphical work. At all.

> **Owner's rule (2026-12-30).** The code agent must not touch graphical work, except really basic UI.
>
> **Allowed basic UI:** wiring a button to an action; showing a value or a line of text; laying out a list or card **with existing components and existing CSS classes** (for example the `el(...)` and `actionButton(...)` helpers in `extension/src/panel/core.ts`); hiding or disabling an element.
>
> **Forbidden:** any sprite, pixel, canvas, WebGL or PixiJS drawing code; creature rendering or anything that changes how a genome looks; map, tile, lair, landmark or atlas art; palettes and colours; fonts; new images or icons; new or changed CSS rules; restyling or theme changes; animation.
>
> **When a task needs art or a visual design call:** do the logic and data only, show plain text with existing classes (or nothing), and append a line to the HANDOFF "Code agent log" that starts with **`Needs graphics:`** saying what Hark should draw or style, where it plugs in (file, function, data field) and which PR added the data. Then move on. Never draw a placeholder yourself.

### 1.2 Graphics-owned paths: do not edit

Verified in the repo on 2026-12-30. Do not create, edit, move or delete anything here. You may **import and call** exported functions from these files read-only (for example `breed`, `founderGenome`, `validateGenome`, `creatureArt`).

- `shared/src/creature-compose.ts`, `creature-families.ts`, `creature-feature-art.ts`, `creature-features.ts` (holds `ENABLED_FEATURE_KINDS`), `creature-genome.ts` (holds `breed`, `breedClutch`, `founderGenome`, `randomGenome`, `validateGenome`), `creature-marks.ts`, `creature-palette.ts`, `creature-parts.ts`, `creature-quality.ts`, `creature-skeleton.ts`, `creature-variants.ts`
  - Exception, **yours**: `creature-stats.ts`, `creature-types.ts`, `creature-species.ts`.
- `shared/src/worldmap.ts` terrain generator: do not change it (pinned checksum, `WORLD_SEED`); den placement code that already lives there or in `den-key.ts` stays as is unless a task says otherwise.
- `scripts/art/` (all of it: `build-art.sh`, `build-creature-fit.ts`, `build-creature-parts.ts`, `preview-creatures.ts`, `qa-creatures.ts`, `debug-creatures.ts`, `world-icons.ts`, `ts-hooks.mjs`, `creature-bases/`, `style-ref-ibex-right.png`)
- `data/creature-bases.json`, `data/creature-parts.json`, `data/creature-fit.json`, `data/creature-variants.json`
- `extension/public/art/` (biomes, creatures, parts, tribes, types, world), `extension/public/fonts/`, `extension/public/icon-128.png`
- `extension/src/art.ts`, `extension/src/creature-art.ts`, `extension/src/type-chips.ts` (visual)
- `extension/src/hub/atlas/` (cache, features, labels, lod, noise, paint, pix, places, pool, protocol, search, sprites, style, terrain, worker, `lairs/icons.ts`, `lairs/kit.ts`, `lairs/landmarks.ts`, `lairs/sketch.ts`) **except** `datasource.ts`, whose data interface you may extend (adding a field) but whose drawing use is Hark's
- `extension/src/hub/atlas-view.ts`, `extension/src/hub/camera.ts`
- All CSS: `extension/src/sidepanel.css`, `extension/src/stat-panel.css`, `extension/src/hub/hub.css`
- `docs/ART.md`, `docs/screenshots/`, images in `docs/store/`
- Tests of those: `shared/test/creature-*.test.ts`, `shared/test/wild-genome.test.ts`, `shared/test/worldmap.test.ts`, `extension/test/art.test.ts`, `extension/test/atlas.test.ts`, `extension/test/creature-art.test.ts`, `extension/test/creature-compose.test.ts`, `extension/test/type-chips.test.ts`

If one of your tasks truly cannot be done without a change in these paths, do not make it: finish what you can, write `Needs graphics:` in the log, and continue.

---

## 2. Numbering (avoid collisions)

- **ADRs: you use 0100 upward**; next free is **0113** (Hark took 0109–0112 overnight). Hark's graphics ADRs use 0048–0099 (next 0059). Never take a number below 0100. Before taking one, `grep -n "ADR-01" docs/DECISIONS.md` and take the next free one.
- **Migrations: next free is 0024** (0022 and 0023 were written by Hark). New migrations are yours; if Hark ever needs one it claims the number in the HANDOFF log first. Before taking a number, `ls supabase/migrations/` and `git fetch && git log origin/main --oneline -5`.
- Never reuse 0013 or 0015 (0013 is reserved and unused; 0015 was the old quest draft). Never edit an already-merged migration: write a new one that `create or replace`s.
- Suggested numbers for the queue below are given per task; if one is taken when you get there, take the next free one and say so in the ADR.

---

## 3. Hard rules

Check this list before every push.

- [ ] **Never push to `main`.** One focused branch and one PR per task (`feat/...`, `fix/...`, `docs/...`).
- [ ] **No graphics** (section 1.1). Basic UI only.
- [ ] Every PR has **an ADR** (your number, added to the index at the top of `docs/DECISIONS.md` and as a section at the end with `Status: Accepted.`) and **tests that check real behaviour** (no tests that pass while checking nothing).
- [ ] Before pushing, from the repo root: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`. If you changed anything in `extension/`, also `pnpm --filter @wildweb/extension build && pnpm --filter @wildweb/extension e2e`.
- [ ] Open a **non-draft** PR into `main`. **Merge only when both `ci` and `extension-e2e` are green, with squash.** If either fails, read the log, fix, push again. Never merge red, never merge with checks still running.
- [ ] **Never change `.github/workflows/`** (read `.github/workflows/ci.yml` only).
- [ ] **$0:** no paid services, no new external services, no new KV/R2/Durable Object bindings, no per-action KV writes. Supabase free and Cloudflare Workers free only. No new npm dependencies unless unavoidable (say why in the ADR).
- [ ] **Privacy (rule 3, ADR-0043):** never log, store, echo or put in an error message a visited domain. The domain reaches the Worker only on a player action, inside `site`, and is turned into a den key by `resolveDenTarget` (`server/src/wild-sites.ts`) with the secret pepper, then dropped. Store only den keys, biomes and counts. No new browsing data leaves the device (no "visit N sites" uploads).
- [ ] **No new permissions** in `extension/public/manifest.json` (or the Firefox manifest in `extension/build/firefox-manifest.ts`). `extension/test/manifest.test.ts` pins them.
- [ ] **Server-authoritative (rule 2):** the client sends intents only. The Worker decides every number. Every new route uses `requireAuth` + `enforceRateLimit` like the existing ones.
- [ ] **Rule 1:** no perma-death; creatures are never deleted, consumed or taken. Stored genomes stay valid.
- [ ] **Keep patches small.** No sprawling refactors, no renames you do not need, no reformatting of files you do not otherwise touch.
- [ ] **Stuck twice on the same failure → stop that task.** Push the branch, leave the PR open (draft is fine for a stuck PR) with a "Blocked:" note in its description and in the ADR status block, log it, and move to the next task.
- [ ] **At the end of each task**, append one entry to the "Code agent log" at the end of `docs/HANDOFF.md` (append-only; never edit earlier entries; if the section is missing, create it with that exact heading). Do this inside the task's PR. Format:
  `- 2026-12-31 03:10 PT (code agent): feat/xyz #NN merged (ADR-0100, migration 0017). What changed. Blocked: none. Needs graphics: ... (if any). Next: ...`
- [ ] Commit identity: `nordicnode` / `128633122+nordicnode@users.noreply.github.com`.
- [ ] Do not deploy, create accounts, set secrets, or submit to any store. Those need Mikey.

---

## 4. Setup and exact commands

All commands below exist in this repo (checked 2026-12-30). Node 24, pnpm 12.

```sh
# fresh clone (in a Hark sandbox, run the shell with credentials [{"provider":"github"}])
git clone -c http.sslCAInfo="$SSL_CERT_FILE" https://github.com/wildweb-dev/wildweb.git ww-code
cd ww-code
git config user.name nordicnode
git config user.email 128633122+nordicnode@users.noreply.github.com
pnpm install --frozen-lockfile

# start every task from fresh main
git fetch origin && git checkout -b feat/<task> origin/main
```

Checks (what CI runs):

```sh
pnpm lint            # biome check . ; auto-fix with: npx biome check --write .
pnpm typecheck
pnpm test            # shared, server, extension, supabase (PGlite)
pnpm build           # extension vite build + wrangler dry-run bundle
pnpm --filter @wildweb/extension exec playwright install chromium   # once
pnpm --filter @wildweb/extension build && pnpm --filter @wildweb/extension e2e
```

Faster loops while working:

```sh
pnpm --filter @wildweb/shared exec vitest run test/creature-stats.test.ts
pnpm --filter @wildweb/server exec vitest run test/progress-grant.test.ts
pnpm --filter @wildweb/extension exec vitest run test/api.test.ts
pnpm --filter @wildweb/supabase test                                  # all SQL tests (~1-3 min)
pnpm --filter @wildweb/supabase exec vitest run test/migrations.test.ts
```

**Supabase tests run on in-process PGlite** (ADR-0013); no Docker, no network. `supabase/test/helpers.ts` gives you `createTestDb()` (applies every migration in file-name order), `createTestDb({ before: "0017" })` (stop before a migration, to seed old data and then `applyMigrationFile(db, "0017_x.sql")`). Copy the pattern of an existing test such as `supabase/test/creature-stats.test.ts` or `supabase/test/verified-wild-dens.test.ts`. `supabase/test/migrations.test.ts` checks the migration list; update its expectations when you add a file.

**Server tests** use a fake repository in `server/test/helpers.ts` and `createApp(deps)` from `server/src/app.ts`; see `server/test/progress-grant.test.ts` and `server/test/wild-sites.test.ts` (the privacy tests that assert a domain never reaches logs or responses: extend them for new routes that take `site`).

Pushing and PRs (Hark sandbox: `apicall`, credentials `[{"provider":"github"}]`; if your environment has `gh`, the equivalents are `gh pr create`, `gh pr checks`, `gh run view --log-failed`, `gh pr merge --squash`):

```sh
git push -u origin feat/<task>
apicall github pull_create owner=wildweb-dev repo=wildweb head=feat/<task> base=main title="feat: ..." body="$(cat)" draft=false
apicall github pull_get owner=wildweb-dev repo=wildweb pull_number=<N>            # read head.sha, mergeable
apicall github check_runs_list owner=wildweb-dev repo=wildweb ref=<head sha>      # need ci + extension-e2e: status completed, conclusion success
apicall github workflow_job_logs_get owner=wildweb-dev repo=wildweb job_id=<check run id>   # on failure
apicall github pull_merge owner=wildweb-dev repo=wildweb pull_number=<N> merge_method=squash sha=<head sha>
```

Poll check runs every ~2 minutes; CI takes roughly 5–10 minutes. If main moved while you worked: `git fetch origin && git rebase origin/main`, re-run checks, `git push --force-with-lease` (only on your own branch).

---

## 5. Task queue (in order) — resumed 2026-12-31

> **Status (2027-01-01, against main `8f88824`).** This queue is the historical record of the code-agent sessions; most of it (B1–B6, C1, L1, S3, MS1, E1, L4 quests, eggs, breeding, den tiers) has since shipped. Work now runs as parallel crews with numbered ADR and migration blocks, one merge train and a visual queue. For the current picture read [HANDOFF.md](HANDOFF.md) "State of main", [PLAN.md](PLAN.md) "Status check" and the open pull requests; [DEVELOPING.md](DEVELOPING.md) has the 10-minute contributor path, the CPU rules and the merge train.

**Session 2 (from 2026-12-31 ~09:30 PT).** Mikey brought you back after Capy came back up. While you were off (Dec 30 23:18 to Dec 31 09:30), **Hark (lead dev) finished your old queue**: Task 10 species abundance (#65, ADR-0109, migration 0022), S1 guard decay in Blighted dens (#66, ADR-0110, migration 0023), S2 DNS cache (#67, ADR-0111), S3 battle engine v2 spike (#68, ADR-0112, **Proposed**, waits for Mikey; do not build it). Hark also drew the art for your text-only cards (quests, eggs, breeding, Blighted/Cleansed: ADR-0054 to 0057) and is doing graphics again from here. Read the HANDOFF Code agent log entries from 2026-12-31 before you start.

Done before this session: Tasks 1–10 and S1–S3 (ADR-0100 to 0112, migrations 0017 to 0023). Their specs are in git history if you need them (`git log -p docs/CODE-AGENT-BRIEF.md`).

Budget: about 10–12 hours a session; the battle tasks alone are 15+ hours, so expect two sessions. Do them in order; skip a task only by the "stuck twice" rule. The source design for every task is `docs/design/living-world.md` (section in brackets). UI is text only with existing classes; anything visual is a `Needs graphics:` line.

### Battle engine v2 first (Mikey, 2026-12-31 09:16: "Let's ship the full thing")

Do **B1–B6 before Task 11**. Source: `docs/design/creature-depth.md` (sections 5–12, milestone table §13; D1 types and D2 stats are already done as ADR-0035 and ADR-0040). ADR-0112 records the decision. Non-negotiables: v1 stays frozen and every stored v1 battle replays exactly (`battles.version`); one pure deterministic function in `shared/src/battle/v2/`, integer maths, seeded RNG; all content in JSON under `data/` with schema tests; KO only, 8 h recovery unchanged; the server picks the version, v2 goes live behind a named rule flag only when B4 is merged and its balance test passes. Each B task is one or two PRs of 300–900 lines with its own ADR (0113 upward) and real tests. Den fights cap at 3 defenders per challenge (§14.2). Extension work is text and existing classes only; every visual is a `Needs graphics:` line (Hark draws badges, status icons, the animated replay and the battle view).

- **B1 = D3 engine v2 core** [~3 h] · migration 0024 (`battles.version`, loadouts): damage formula (§4.7), STAB ×1.5, type multiplier from `type-chart.ts`, stamina/Rest/overexertion (§5.1), priority and cooldowns (§5.2), the first 40 techniques in `data/techniques.json` (start from `docs/design/creature-depth-data-draft.json`), default AI, compact `events[]` replay log (hit, technique, status, ko, round) with HP after each event. `/challenge` keeps using v1 until the flag flips. Loadout (4 techniques) stored per creature; plain-text loadout editor.
- **B2 = D4 traits, items, statuses, buffs, field** [~3 h] · migration if needed: all 80 techniques, `statuses.json` (ids must match ADR-0035), `traits.json`, `items.json`, stat stages, timed buffs, auras, veils, hazards, weather and terrain (ambient weather from the World Pulse), cleanses, the §7.9 stacking order. Held item equip endpoint.
- **B3 = D5 orders (gambits)** [~2.5 h]: `orders.json`, evaluator, presets, "Suggest orders"; validation and storage; text orders editor; client-side sparring vs den ghosts (pure, no server writes).
- **B4 = D6 doubles and synergy, and go-live** [~3 h]: 3-creature squads, 2 on the field + 1 reserve, targeting, Cover, Withdraw, synergy, spread ×0.75; den lineup rules (3 defenders); formation in `/challenge`. Add a balance harness test (seeded tournaments: attacker win rate near 45% per den tier, no species/type above a set band, level fairness §11.1, newcomer protection §11.2 as written except the KO softening). When it passes, flip `/challenge` to v2 behind the rule flag, in the same PR or the next.
- **C1 = Clans v0** [~3 h] (Mikey 2026-12-31: more co-op and competitive play, especially clans; goes **after B4, before B5**): spec and decisions in `docs/design/clans.md` phase 1 (clans must scale to thousands of members: warbands, paginated rosters, aggregate counters, size brackets) — clans + members tables and endpoints, clan in `/me`, text clan card, weekly clan goal, clan credit on Blight Hearts with region naming from word lists. Next free ADR and migration numbers. Add `Needs graphics:` lines for the banner generator, crest and map label style.
- **L1 = Bustle pipeline** [~2.5 h] (after C1): `docs/design/bustle.md` — Tranco + Wikimedia daily fetch in the existing daily tick, hourly batch processing, `regions` field on `GET /world`, fixed-URL `sites` tier table, privacy tests proving no domain/hash/query leaves the client. Radar trending only once Mikey sets `RADAR_API_TOKEN` (do not create secrets yourself). The client hook is `bustle` in the ADR-0073 animation layer.
- **S3 = Site sorting v2, stable dens** [~3 h] (after L1): `docs/design/site-sorting.md` phase S3 — Hark's specialists build S1 (category table) and S2 (page signals) first. Use ADRs 0130–0139 and migration 0040 (reserved for site sorting); everything else keeps taking the next free numbers below 0130.
- **MS1 = Map scale: server map tiles + ranking** [~3.5 h] (after S3, before E1): `docs/design/map-scale.md` phase MS1 — replace the whole den snapshot with versioned, Cache-API-cached map files (`/map/v1/world`, `/map/v1/close/<tx>/<ty>/<ver>`, `/map/v1/village/<cell>/<ward>/<ver>`), `dens.cell`/`map_bits`/`map_score` + `map_cells` with cron backfill/reconcile, `TileDataSource` behind the existing `MapDataSource`, IndexedDB tile cache, on-device promotion of your dens (nothing sent), badge feeds that never fetch on tab change, snapshot capped to the top 1,000 by score (it silently truncates at Supabase's 1,000-row default today). Payload budgets and privacy tests as written. Use ADR-0132 and migration 0041 (MS3 takes ADR-0133/0042, MS4 ADR-0134; block 0130–0139 is reserved for scale/sorting). **Needs graphics:** settlement kit and Region settlement icons (MS2, Hark).
- **E1 = Real-world events, first slice** [~3 h] (after S3): `docs/design/world-events.md` — sky calendar, Starfall, Aurora from NOAA Kp, curated festivals; `world_events` real kind, pulse overrides, quest `event` condition, banner text. Add `Needs graphics:` lines for aurora, falling stars, lanterns, event banner.
- **B5 = D7 learnsets, scrolls, part techniques** [~2 h]: archetype learnsets, part tags (ADR-0033) adding techniques, scroll teaching data (crafting hooks only; materials come in Task 15).
- **B6 = D8 evolution with branches** [~2.5 h]: branch conditions (weather, phase, biome, item, bond), signature techniques, `POST /evolve` re-deriving weather and phase from the pulse; text branch preview. **Needs graphics:** evolved forms (Hark decides how a genome shows its stage).
- Later, not now: D9 duels (needs Realtime), D10 ranked, D11 titans (brand policy, needs Mikey).

Renumber the living-world tasks below as you go (take the next free ADR and migration numbers; the numbers written below assume B1–B6 did not exist).

### Task 11 — L5b herd migrations [~2.5 h] · ADR-0113 · migration 0024 (living-world §1.4)

**Goal.** The world moves on its own: herds cross between continents. Builds on abundance (ADR-0109, `shared/src/world/abundance.ts`, `abundance_tick` in `world_tick()`).
- **Pressure-driven:** when `A[home][s] < 0.4` and a neighbour biome (adjacency from `CONTINENTS`, 3x2 grid, vertical neighbours) has less Blight, the species spawns in that neighbour at weight 0.3 for 48 h. At most one active herd per species.
- **Scheduled:** species marked `migratory` in the species data move one biome per week along a route seeded by `weekSeed`. Pick 3–4 launch species and justify them in the ADR.
- Pure TS reference in `shared/src/world/` plus the plpgsql port inside `world_tick()`, with a parity test (copy the ADR-0109 pattern: TS reference, PGlite parity, pulse size budget test). Active herds go in the pulse as `migrations: [{species, from, to, until}]`; spawn tables read them.
- Extension: one text line on the site card when a herd is in the current biome ("A herd of {species} is passing through"). **Needs graphics:** herd trails on the Hub map (data: pulse `migrations`).

### Task 12 — L4b Rumours sifter [~2 h] · ADR-0114 · migration 0025 if needed (living-world §2.2)

**Goal.** Up to 5 rumours an hour from SQL sifters in `world_tick()` over data the server already has (abundance, weather, den flips, Blight hearts, catch counts). Start with 6–8 sifters (forward: swarm stirring when abundance > 1.6 and dusk is due, storm gathering; backward: den changed hands N times today, heart broken, Nth catch of a species).
- **Privacy (rule 3):** rumours name curated landmarks only; a wild den is "deep in the {biome} wilds", never its key. A test must prove no den key or domain appears in any rumour text.
- Stored in the pulse (bounded, check the pulse size budget test) or a small table; your call in the ADR. Templates in a JSON file under `data/`.
- Extension: plain-text rumour list in the side panel with existing classes. **Needs graphics:** rumour ticker styling.

### Task 13 — L6 Chronicle [~2 h] · ADR-0115 · migration 0026 (living-world §4.3)

**Goal.** Append-only `chronicle` table of sifted events: a den flip with 8+ participants, a Blight Heart broken, firsts and records. About 50 rows a week. Written by the same sifter pass as Task 12. `GET /chronicle?before=` (cursor, 20 per page, `requireAuth` + `enforceRateLimit`, cacheable). Same privacy rule as rumours. Rows are never edited or deleted.
- Hub: a plain-text history list in an existing tab with existing classes. **Needs graphics:** Chronicle map pins and the history layout.

### Task 14 — Site of the day [~1 h] · ADR-0116 · no migration (living-world §2.4)

**Goal.** One curated site per biome per day, chosen by a pure function of `daySeed` (curated list only, never a wild den), with boosted spawns there (a named constant, justify it). Exposed in the pulse. Side panel text line when the player is on that site, and the list of six in the Hub as text. Materials do not exist yet, so no 2x materials. **Needs graphics:** map banner.

### Task 15 — L7a Forage and materials inventory v0 [~2.5 h] · ADR-0117 · migration 0027 (living-world §3.4/§3.5, roadmap L7)

**Goal.** Materials exist and can be gathered; crafting comes later. `inventory(owner_id, material, count)` table; `data/materials.json` (6–12 materials, two per biome); scouting a den may yield a material (server-rolled, seeded, daily cap per player as a named constant); `GET /me` lists the inventory; quest reward hook documented but not wired unless trivial. Text list in the side panel. **Needs graphics:** material icons.

### Stretch (only if all above are merged)

- **S4 — Roamer v0** (living-world §2.4): weekly roamer picked by `weekSeed` hopping between curated landmarks every 2 h along a seeded path; pulse carries its current landmark and the last 3. No raid yet. ADR-0118. Text only.
- **S5 — Community goal counter** (§2.4): one weekly world mission row (purge N Blight points) with tiered thresholds; progress in the pulse; no rewards wired. ADR-0119.


### Skip — needs Mikey

- Deploying the alpha, creating Supabase/Cloudflare/store accounts, setting secrets (`WILDS_SECRET_PEPPER`), store submissions.
- Setting `PRIVACY_POLICY_URL` (needs a hosted policy URL).
- Real Firefox smoke test (needs a person and a real browser).
- Titans T1–T5 (brand policy), clans M5, monetisation, seasons reset.
- Quadtree map tiles on R2/KV (new storage; not needed at 100 players).
- Anything listed under graphics (section 1.1, and the graphics brief's backlog).

---

## 6. When unsure

1. **Is it visual?** If it changes what a player sees beyond plain text or wiring a button with existing classes, do not do it: `Needs graphics:` in the log.
2. **Does it send or store anything about where a player browses?** Do not.
3. **Does it cost money or need a new service, permission, secret or account?** Do not; "skip — needs Mikey".
4. **Does it change a non-negotiable rule** (docs/PLAN.md "Non-negotiable rules") or the permission list? Do not.
5. **Balance numbers not given here?** Pick conservative values that keep energy as the main rate limit, write them as named constants in `shared/`, and justify them in the ADR. Mikey delegated balance calls, but keep them small and reversible.
6. **Two docs disagree?** The newest ADR wins over design docs; this brief wins over HANDOFF for code work.
7. **A test from someone else fails on main?** Do not "fix" graphics tests. If main is red because of a graphics path, log it and work on a task that does not depend on it.
8. **Unclear spec?** Implement the smallest version that is safe and testable, document the open questions in the ADR, move on.
9. **Never leave main red, never force-push main, never merge your own PR before both checks are green.**

---

## 7. Glossary

- **Biome**: one of six: swamp (news), bazaar (shopping), caverns (dev/tech), reef (social), jungle (video), highlands (reference). `BIOMES` in `shared/src/constants.ts`.
- **Tribe**: Mossborn, Emberclaw, Tidewalkers.
- **Den**: a site's territory. Curated sites (`data/domains.json`) are keyed by domain; any other site is a **wild den** keyed `wilds:<biome>:<HMAC>` by the Worker (ADR-0043).
- **Den key vs site key**: den key = server's secret-peppered key (sent back in responses, cached on device in `wild-keys.ts`); site key (`siteKeyFor`/`wildSiteKey`) = public-pepper key computed and kept on the device for spawns and fog, never sent.
- **Real-visit rule**: a site counts only after ~20 s in the foreground (`extension/src/visits.ts`).
- **Scout / Guard / Challenge / Cleanse / Tend**: the player actions (energy 1 / 2 / 3 / 2 / 0; `ACTION_COSTS` in `shared/src/constants.ts`, Cleanse in ADR-0037, Tend in `shared/src/tend.ts`).
- **Energy**: 1 per 20 min, cap 12 (`shared/src/energy.ts`).
- **KO**: a defeated creature is knocked out for 8 h; never dies (rule 1).
- **World Pulse**: hourly `world_tick()` seed + state (clock, weather, Blight) every client derives from (ADR-0034).
- **Blight / Heart**: spreading purple grid on the map; weekly Hearts players strike together (ADR-0037).
- **Genome**: a creature's look (body base, parts, palette, variants); validated by `validateGenome`; Hark's domain. **Genes / temperament / TP / XP / level**: a creature's stats (ADR-0040); your domain.
- **Partner**: the player's starter, else oldest creature; receives scout/catch/quest XP.
- **`grantXp`**: server reward API, `server/src/progress.ts`; quests use source `"quest"` with an explicit amount.
- **Shells**: quest currency (task 1).
- **Feature kinds / `ENABLED_FEATURE_KINDS`**: code-drawn creature features, all switched off (ADR-0046); Hark re-enables them.
- **ADR**: an entry in `docs/DECISIONS.md`. **Migration**: a file in `supabase/migrations/`, applied in name order.

## Quality standard: real-browser playtest and performance (Mikey, 2026-12-31)
Every change that touches anything a player sees (map at any zoom, Hub tabs, side panel, cards, creatures, animations) must be checked **in the real built extension in Chromium**, not only by unit tests or static screenshots:
- Load `extension/dist` as an unpacked extension (Playwright persistent context), with a **fresh profile** and a **veteran profile**.
- Play it like a player: zoom World → Region → Close → max and back (wheel, +/- buttons, double-click, keyboard, minimap), pan to the world edges, toggle every map chip at every level, search, use "you are here", open the den card, visit every Hub tab and the side panel, at 1920x1080, 1366x768 and 800x600, DPR 1 and 2.
- Look at every screenshot at full size. No half-painted chunks, popping LOD, overlapping or cut-off labels, hidden pins, off-screen UI, console errors.
- **Performance is part of the game:** report p50/p95 frame time while panning and zooming, chunk settle time per level, and heap growth over three zoom cycles, against `main`. No regressions. Never trade away game features for speed; find the faster way.
- Once `pnpm playtest` exists on main (ADR-0075), run `pnpm playtest --quick` before every visual merge and paste its numbers in the PR body. Full `pnpm playtest` before releases.
- Post finished screenshots to Mikey as FYI.
