# Wildweb code agent brief

You are the **code agent**: an unattended model working on Wildweb for a long session (about 10–12 hours) with no human to ask. This file is your complete brief. Read it top to bottom once, then work through the task queue in order.

- Graphics belong to **Hark**, whose brief is [docs/GRAPHICS-AGENT-BRIEF.md](GRAPHICS-AGENT-BRIEF.md). Read its "Split" section so you know what Hark is doing in parallel.
- Then read [docs/HANDOFF.md](HANDOFF.md) (status, work split, "Code agent log"), [docs/DEVELOPING.md](DEVELOPING.md) (commands, env vars), [docs/PLAN.md](PLAN.md) (rules and milestones) and the ADRs named in each task in [docs/DECISIONS.md](DECISIONS.md). Where this brief and HANDOFF disagree on **your** work, this brief wins; on graphics, HANDOFF and the graphics brief win.

---

## 1. Mission and the split

Wildweb is a browser-extension MMO (Chrome, Edge, Firefox; MV3). Every website is a place in a pixel-art world of six biomes. Players join one of three tribes, catch and raise creatures while they browse, hold dens on sites, fight for them (KO only, never death) and cooperate against the Blight. Owner: Mikey (solo dev). Budget: **$0**.

**You own the bulk of the code.** Hark owns graphics and may make small code changes that art needs (rendering hooks, art pipelines, the logic needed to show art). Hark avoids large code work and never adds migrations.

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
> **Allowed basic UI:** wiring a button to an action; showing a value or a line of text; laying out a list or card **with existing components and existing CSS classes** (for example the `el(...)` and `actionButton(...)` helpers in `extension/src/sidepanel.ts`); hiding or disabling an element.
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

- **ADRs: you use 0100 upward** (0100, 0101, ...). Hark uses 0048–0099. Never take a number below 0100. Before taking one, `grep -n "ADR-01" docs/DECISIONS.md` and take the next free one.
- **Migrations: you own every migration from 0017 upward.** Hark will not add migrations; if Hark needs one it asks in the HANDOFF log and you write it. Before taking a number, `ls supabase/migrations/`.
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
git clone -c http.sslCAInfo="$SSL_CERT_FILE" https://github.com/nordicnode/wildweb.git ww-code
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
apicall github pull_create owner=nordicnode repo=wildweb head=feat/<task> base=main title="feat: ..." body="$(cat)" draft=false
apicall github pull_get owner=nordicnode repo=wildweb pull_number=<N>            # read head.sha, mergeable
apicall github check_runs_list owner=nordicnode repo=wildweb ref=<head sha>      # need ci + extension-e2e: status completed, conclusion success
apicall github workflow_job_logs_get owner=nordicnode repo=wildweb job_id=<check run id>   # on failure
apicall github pull_merge owner=nordicnode repo=wildweb pull_number=<N> merge_method=squash sha=<head sha>
```

Poll check runs every ~2 minutes; CI takes roughly 5–10 minutes. If main moved while you worked: `git fetch origin && git rebase origin/main`, re-run checks, `git push --force-with-lease` (only on your own branch).

---

## 5. Task queue (in order)

Budget: about 10–12 hours. Estimated hours in brackets. Do them in order; skip a task only by the "stuck twice" rule or when marked "skip — needs Mikey". If you finish early, take the stretch tasks.

### Task 1 — L4 quests, server side (port `wip/l4-quests`) [~3 h] · ADR-0100 · migration 0017

**Goal.** Daily and weekly quests with Shells currency and streaks, server-authoritative, merged on main.

**Why.** Living world L4: a reason to come back every day (docs/design/living-world.md §2.1 and roadmap row L4).

**Starting point.** Remote branch `origin/wip/l4-quests` (one commit `6787289`, branched from main before D2, verified wild dens and the map rebuild). Files: `data/quests.json`, `shared/src/quests.ts`, `shared/test/quests.test.ts`, `server/src/quests.ts`, edits to `server/src/app.ts`, `encounters.ts`, `blight.ts`, `tend.ts`, `scheduled.ts`, `repository.ts`, `supabase-repository.ts`, `errors.ts`, `server/test/helpers.ts`, `supabase/migrations/0015_quests.sql`, `supabase/test/quests.test.ts`. **There is no ADR-0041 text** on the branch, only code comments that say "ADR-0041"; write ADR-0100 from those comments and this section.

**How.** Do not `git rebase` the old branch (it conflicts across 19 files). Branch `feat/l4-quests` from `origin/main`, then bring files over: `git checkout origin/wip/l4-quests -- data/quests.json shared/src/quests.ts shared/test/quests.test.ts server/src/quests.ts supabase/test/quests.test.ts` and `git show origin/wip/l4-quests:supabase/migrations/0015_quests.sql > supabase/migrations/0017_quests.sql`; re-apply the small edits to the other files by hand from `git diff ad3cdae origin/wip/l4-quests -- <file>`.

**Decisions already made.**
- Renumber: every "ADR-0041" in code and JSON comments becomes "ADR-0100"; the migration is `0017_quests.sql` (fix its header comment).
- ADR-0043 rename: the old code calls `resolveDenKey(...)` and `isWildDenKey(domain)` on a raw domain. On main, routes take `site` and resolve through `denTargets` / `resolveDenTarget` in `server/src/wild-sites.ts`. Call `noteQuest` **after** the action succeeded, with the resolved target's `biome` and `wilds: isWildDenKey(target.denKey)`. Never pass the domain or site to `noteQuest` or store it. `denKeyFor`/`wildDenKey` no longer exist; on the device the public key is `siteKeyFor`/`wildSiteKey` (`shared/src/den-key.ts`), which must never be sent.
- **Drop device-trust quests** (`trust: "device"`: `explore-biomes`, `explore-sites` and any other template whose metric starts with `visit.`). The design says a quest is "never visit N sites, which would need browsing data" (living-world.md §2.1), and ADR-0043's real-visit rule makes trusted browsing claims a farming hole. Keep the `QuestTrust` type with `"server"` only, remove `deviceClaimsPerDay`/`deviceRewardCap` and the device branch of the claim route, and test that `data/quests.json` has no device template.
- **XP rewards through `grantXp`.** Add `xp: number` to `QuestReward` and to each template (daily 30–60, weekly 120–150, streak bonus 150; all ≤ 200, the per-award clamp). On a successful claim, after the claim row is written, call `grantXpSafely(repository, userId, { partner: true }, "quest", reward.xp)` from `server/src/progress.ts` (never-throw; a failed award must not undo the claim). Return the `ProgressUpdate` in the claim response as `progress` (or null). Use the shared pure `grantXp(creature, "quest", amount)` from `shared/src/creature-stats.ts` in tests for the expected level-up.
- Eggs from quests go into the existing `eggs` table with `domain = 'quest:<d|w><period>'` (no site). Shells live where the draft put them (`quest_streaks` / state row); keep the draft's caps.
- Check the draft's `quest_readings` against main's schema (it joins `den_guards.den_domain` to `dens.domain`; still valid on main, but re-run the tests). Wild dens were re-keyed by 0016; readings must not care.
- Routes (keep): `GET /quests`, `POST /quests/claim`, `POST /quests/reroll`, hourly `quest_cleanup` in `scheduled.ts`. All with `requireAuth` + `enforceRateLimit`. Execute grants on new SQL functions: service_role only (copy `0016_verified_wild_dens.sql`'s revoke/grant pattern).

**Acceptance.**
- [ ] `pnpm --filter @wildweb/supabase test` passes, including `quests.test.ts` against `0017_quests.sql` (claim is idempotent per player/period/slot; a claim with unmet progress is refused; cleanup deletes old rows).
- [ ] Server tests: claim grants XP to the partner via `award_progress` with source `quest` and the template amount; a failing award still answers 200; noteQuest is called after scout, guard, catch, cleanse, tend only on success; no domain in logs or responses for any quest-related path (extend the privacy assertions in `server/test/wild-sites.test.ts` style).
- [ ] Shared tests: generator determinism, template validation, no device templates, XP ≤ 200.
- [ ] ADR-0100 written (trust model, rewards, XP, storage, cost per action, deploy order: apply 0017 before the Worker).

**Risks.** Large port: keep it to the files above. Extra writes per action: the draft adds one `quest_note` RPC per action; acceptable (no KV). If the port exceeds ~4 h, merge the shared generator + migration + `GET /quests` first and claim/reroll in a follow-up PR.

### Task 2 — Quests in the extension (basic UI) [~1.5 h] · ADR-0101 · no migration

**Goal.** Players see today's 3 daily and 3 weekly quests with progress, can claim and reroll.
**Starting files.** `extension/src/api.ts` (add typed calls for the three routes; copy the existing call style and error mapping), `extension/src/sidepanel.ts` (render a "Quests" section with `el(...)`/`actionButton(...)`, existing classes only), `extension/src/error-copy.ts` (friendly text for new error codes), tests in `extension/test/api.test.ts`, `extension/test/error-copy.test.ts`, and an e2e assertion in `extension/e2e/extension.spec.ts` only if it follows the existing mocked-API pattern there.
**Decisions.** Text only: title, "n / goal", reward line ("+20 Shells, +1 energy, +40 XP"), Claim button when complete, Reroll button on one unclaimed daily slot, Shells total and streak as plain text. No icons, no progress-bar styling. Log `Needs graphics: quest card art, Shells icon, progress bars (data: GET /quests, render in sidepanel.ts renderQuests)`.
**Acceptance.** Unit tests for the API client and rendering decisions (pure helpers); all checks green; e2e green.
**Risks.** `sidepanel.ts` is large (1,600+ lines): add a small `extension/src/quests.ts` module for pure logic and keep the sidepanel edit minimal.

### Task 3 — Egg hatching [~1.5 h] · ADR-0102 · migration 0018

**Goal.** Eggs (scout eggs, Blight-heart eggs, quest eggs) can be hatched into creatures. Today they are stored in `eggs` (`0003_dens.sql`) and never hatch (ADR-0019 says "a follow-up needs an egg-hatch flow").
**Decisions.**
- Migration 0018: `eggs.hatch_at timestamptz` (existing rows: `found_at + 24 h`; new rows: default `found_at + interval '24 hours'`), `eggs.genome jsonb null`, `eggs.training jsonb null` (for bred eggs, task 4), `eggs.hatched_at timestamptz null`. Never delete egg rows on hatch; set `hatched_at` (rule 1 spirit, and an audit trail).
- `hatch_egg(p_user_id, p_egg_id, p_now, p_roster_cap)` RPC under a row lock: owner check, `hatch_at <= now`, not hatched, roster cap (`roster_full`, the same `ENCOUNTER.rosterCap` = 200 from `shared/src/encounter.ts` that the Worker passes to `attempt_catch` as `p_roster_cap`). Inserts a creature of the egg's `species_id` (genome from the egg if set, else null = founder look; genes/temperament from the egg's `training` if set, else the existing before-insert trigger fills them), level 1. Returns the creature.
- `POST /eggs/hatch {eggId}` and egg list in `GET /me` (id, speciesId, hatchAt, bred: boolean). No energy cost.
- Extension: list eggs with "Hatches in 5 h" or a Hatch button (text and existing button only). Log `Needs graphics: egg sprite and hatch animation`.
**Acceptance.** PGlite: early hatch refused, double hatch refused, roster full refused, hatched creature has genes/temperament, existing eggs get `hatch_at`. Server: ownership, rate limit, error codes. Extension unit tests.

### Task 4 — Breeding endpoint [~2 h] · ADR-0103 · migration 0019

**Goal.** `POST /breed {parentA, parentB, requestId}`: server-authoritative breeding that produces an egg (task 3 hatches it). Shape from ADR-0038 "Breeding hook" and design living-world.md §3.1.
**Decisions.**
- Both parents owned by the caller, different ids, not KO'd (`koStateAt`). Posted guards may breed. Parents are **never consumed or changed** apart from a `bred_at` timestamp.
- Limits (design §3.1): 72 h cooldown per parent (`creatures.bred_at`), at most 2 breeds per player per UTC day, 24 h incubation (`hatch_at = now + 24 h`). No energy cost (cooldowns are the limit; note it as a balance choice in the ADR). "At one of your dens" from the design is deferred (note it).
- Genomes: the stored genome, else `founderGenome(speciesId)` (ADR-0038). Child: `breed(a, b, seed)` from `shared/src/creature-genome.ts` (read-only import), seed `breed:v1:<GAME_SEED>:<userId>:<requestId>`; validate with `validateGenome` (and `body === species`) or refuse 500 and log without ids of other players. Genes/temperament: `inheritTraining(a, b, seed)` from `shared/src/creature-stats.ts` with the same seed. Child species = child genome's `body`.
- `ENABLED_FEATURE_KINDS` is respected automatically (`breedFeatures` passes on only switched-on kinds). Do not touch it. Add a test: parents whose stored genomes carry a switched-off feature produce a child with none.
- Idempotency: unique `(owner_id, request_id)` on eggs (nullable column `request_id`); a retry answers the same egg.
- RPC `breed_creatures(...)` enforces ownership, cooldowns and the daily cap under locks and inserts the egg with `genome` and `training`. Service role only.
- Extension: in the side panel creature list, a "Breed" mode: pick two creatures (reuse the pick pattern of `togglePick` in `battle-replay.ts` if it fits), button, result line "Egg laid. Hatches in 24 h." The child is not drawn. Log `Needs graphics: breeding screen, parent/child preview`.
**Acceptance.** PGlite: cooldown, daily cap, ownership, idempotency, parents unchanged except `bred_at`. Server: seed determinism (same requestId → same child), client-sent genome ignored, KO parent refused, stored invalid genome falls back safely. All checks green.
**Risks.** Do not modify `breed`/`breedClutch`. If a shared genome function seems wrong, log `Needs graphics:` with the failing case instead.

### Task 5 — Real den strength in the snapshot [~1 h] · ADR-0104 · migration 0020

**Goal.** `GET /dens/snapshot` entries carry a small strength tier so map lairs can size by real strength (ADR-0044 follow-up; `extension/src/hub/atlas/datasource.ts` `DenPoint.weight` says "until the source carries real strength").
**Decisions.** `den_snapshot` (from `0003_dens.sql`, returns `domain, owner_tribe`) is recreated in 0020 to also return a tier 0–3 computed from effective strength at `p_now` (match `shared/src/den.ts`'s decay maths; put the thresholds in `shared/src/den.ts` as constants with a test that SQL and TS agree on sample dens). Response stays small (one digit per den); keep `Cache-Control: public, max-age=600`. Extension: parse `tier` in `api.ts`/snapshot cache and expose it on the data source (`DenPoint.tier`), but **do not** change how lairs are drawn. Log `Needs graphics: lair size tier from DenPoint.tier (datasource.ts) instead of weight`.
**Acceptance.** PGlite + server tests; payload-size test; old cached snapshots without tier still parse.

### Task 6 — Den battle history for the den card [~1.5 h] · ADR-0105 · migration only if needed (0021)

**Goal.** The Hub den card can show the latest battle on a den as a text replay (ADR-0044 follow-up "battle replay inside the den card").
**Decisions.** `GET /dens/battle?denKey=<key>` (auth + rate limit) returns the latest stored battle for that den key (battles keep seed + snapshot, ADR-0031; 28-day retention in `server/src/scheduled.ts`), as the same `BattleLog` the challenge response returns. Public game data only: tribes, species, levels, outcome; **no player ids or names**. Den keys only; no `site` needed (the den card already has the key). Extension: `hub/den-card.ts` shows the text log via existing `battle-replay.ts` logic, behind a "Last battle" button. Log `Needs graphics: animated battle replay in den card`.
**Acceptance.** Server tests incl. no player id in the response; unknown den → 404 `no_battle`; extension unit test for the card's state.

### Task 7 — Dev env-var note in the signed-out panel [~0.5 h] · ADR-0106 (or log-only)

**Goal.** Testers must never see "Set VITE_SUPABASE_URL, ..." (`extension/src/sidepanel.ts` `renderSignedOut`, `data-note="unconfigured"`; HANDOFF lists "hide the dev env-var note for the alpha").
**Check first.** `pnpm package:extension` refuses unconfigured builds unless `--allow-unconfigured` (`scripts/package-extension.ts`, tested in `extension/test/package-extension.test.ts`), and `extension/e2e/extension.spec.ts:132` expects the note to be visible in the unconfigured e2e build. If packaged tester builds therefore can never show the note, change nothing in code: write a short log entry explaining why and close the task. Otherwise: show the note only when the build is unconfigured **and** not a packaged build (a build-time flag set by the package script), keeping the e2e assertion working. This is a condition, not a visual change; the Turnstile note gets the same treatment.

### Task 8 — Deploy readiness check [~1 h] · ADR-0107 · no migration

**Goal.** A local, read-only preflight Mikey can run before the alpha deploy (docs/DEPLOY.md checklist).
**Decisions.** `scripts/check-deploy.ts` + root script `"deploy:check": "node scripts/check-deploy.ts"` (follow how `package:extension` runs `.ts` with node). It checks without network or secrets: migrations are in order with only the known gaps (0008, 0013, 0015); `server/wrangler.toml` has the crons the Worker expects; every Worker secret named in `server/src/config.ts` is listed in `docs/DEPLOY.md`; `.env.production.example` lists every `VITE_*` the extension reads (`extension/src/config.ts`); warns when `PRIVACY_POLICY_URL` in `extension/src/sidepanel.ts` is empty (do not set it). Prints a checklist, exits 1 on errors. Add one line to `docs/DEPLOY.md` step 0. Not added to CI.
**Acceptance.** Unit test of the check functions on fixture inputs (put tests where an existing scripts test lives, e.g. next to `extension/test/package-extension.test.ts`, or add a vitest config only if trivial).

### Task 9 — Blighted creature trait and purification (L3 follow-up) [~2 h] · ADR-0108 · migration 0021 (or next)

**Goal.** ADR-0037 follow-up and living-world.md §1.5: "A Blighted creature is caught normally. Seven days of care purifies it and leaves a permanent Cleansed trait, a story mark."
**Decisions.** `creatures.blighted_at timestamptz null`, `creatures.cleansed_at timestamptz null`. `attempt_catch` sets `blighted_at` when the Worker says the spawn was Blighted (it already knows: `spawn.blighted`); recreate the function with a trailing defaulted argument as 0012/0014 did. Purification: each day with a successful `POST /tend` on that creature counts; 7 distinct UTC days after `blighted_at` → `cleansed_at` set (store a small day counter column; no per-day rows). No stat effect. Expose `blighted`/`cleansed` booleans on creatures in `/me`; the extension shows "(Blighted, 3/7 days of care)" or "Cleansed" as text. **Do not** add or change any genome variant mark (the "Blighted" variant mark in the genome is a look, Hark's). Log `Needs graphics: Blighted/Cleansed creature visuals`.
**Acceptance.** PGlite + server + extension unit tests; existing creatures unaffected.

### Task 10 — L5 slice: species abundance (server + shared only) [~2.5 h] · ADR-0109 · migration 0022 (or next)

**Goal.** First slice of living world L5 (living-world.md §1.3): overhunting thins a species in a biome and it recovers.
**Decisions.** Implement only abundance: `A[b][s]` in 0.1–2.0, base 1.0, hourly `A' = A + r·(A0 − A) − h·C/E` with r 0.04, h 0.15, `E = max(5, 0.5 × players active in b)`, C = catches of s in b in the hour (a count per (biome, species, hour), aggregate only, no player ids, pruned after 48 h). Computed inside `world_tick()` like the Blight step (ADR-0037 pattern: a TS reference in `shared/src/world/` and a plpgsql port with a parity test). Spawn weight × A; below 0.3 the species is "Scarce" (catch XP halved). Food webs, migrations, Blight pressure and map herds are **out of scope** (follow-ups in the ADR). Pulse grows by a bounded number of bytes (test the `/world` size budget). Extension: one text tag "Scarce"/"Abundant" on the encounter card. Log `Needs graphics:` for any tag styling.
**Risks.** Highest-risk task (touches `world_tick`). Keep the old pulse readable (optional member, like `state.blight`). If parity or tick tests fight you twice, stop per the rule.

### Stretch (only if all above are merged)

- **S1 — Guard decay in Blighted cells** (living-world §1.5: guards decay 1.5x faster in Blighted dens). Small balance change; ADR-0110; test with `isDenBlighted`.
- **S2 — Per-isolate positive DNS cache** for `resolveDenTarget` keyed by den key (ADR-0043 follow-up), in memory only, never the domain as a stored value beyond the request; TTL ≤ 10 min. ADR-0111.
- **S3 — Battle engine v2 (D3) design spike**: an ADR-0112 with `Status: Proposed` only, from docs/design/creature-depth.md, listing the data and migration plan. No behaviour change.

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
