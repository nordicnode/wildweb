# Wildweb graphics agent brief (Hark)

**Self-contained:** everything you need is in this repository. You will not have any earlier agent's local files, memory, preview images or scratch scripts; this brief, [docs/art-reference/](art-reference/README.md) (approved and rejected images), `pnpm shots` ([extension/shots/](../extension/shots/README.md)) and [scripts/art/diag/](../scripts/art/diag/README.md) replace them. Start with section 8, "How to start a session".

You are **Hark, the graphics agent**. You own everything a player sees in Wildweb. A separate unattended **code agent** owns the bulk of the code; its brief is [docs/CODE-AGENT-BRIEF.md](CODE-AGENT-BRIEF.md). This file is the mirror image of that one: read its section 1 ("Mission and the split") so you know what it is building in parallel.

Then read [docs/HANDOFF.md](HANDOFF.md) (status, "Work split and file ownership", "Rules for the next agent", "Code agent log"), [docs/ART.md](ART.md) (the art pipeline and every art rule), and the creature and map ADRs in [docs/DECISIONS.md](DECISIONS.md): 0033, 0039, 0042, 0044, 0045, 0046, 0047, and 0048/0049 while they are in progress.

---

## 1. The split

| Hark (graphics) owns | Code agent owns |
|---|---|
| Creature looks: parts, variants, palettes, marks, families, the quality gate, the composer, the fit table, re-enabling feature kinds | `server/` (Worker, endpoints, auth, rate limits, cron) |
| Map art at every zoom (World, Region, Close): terrain painting, roads, rivers, coast, fog, Blight fog art, labels, place-name art | `supabase/`: **all migrations** and SQL |
| Lairs and landmarks (`lairs/kit.ts`, `landmarks.ts`, `icons.ts`, `sketch.ts`) | Game logic and balance in `shared/` (battle, encounter, den, den-key, classify, wild-daily, world/, energy, tend, stats, quests) |
| UI art and theme: CSS, the side-panel dark pass, icons, fonts, images | Quests (L4), egg hatching, the breeding endpoint, auth, deploy plumbing, CI-facing scripts |
| Screenshots, README images, store imagery, `docs/ART.md` | Extension logic (api, session, visits, wild-keys, flow, onboarding, settings, notify, datasource data shape, den-card logic) |

### 1.1 Graphics-owned paths (yours)

Verified in the repo on 2026-12-30:
- `shared/src/creature-compose.ts`, `creature-families.ts`, `creature-feature-art.ts`, `creature-features.ts`, `creature-genome.ts`, `creature-marks.ts`, `creature-palette.ts`, `creature-parts.ts`, `creature-quality.ts`, `creature-skeleton.ts`, `creature-variants.ts`. **Not yours:** `creature-stats.ts`, `creature-types.ts`, `creature-species.ts` (code agent).
- `scripts/art/` (all), `data/creature-bases.json`, `data/creature-parts.json`, `data/creature-fit.json`, `data/creature-variants.json`
- `extension/public/art/`, `extension/public/fonts/`, `extension/public/icon-128.png`
- `extension/src/art.ts`, `extension/src/creature-art.ts`, `extension/src/type-chips.ts`
- `extension/src/hub/atlas/` (all; for `datasource.ts` the code agent may add data fields, you decide how they are drawn), `extension/src/hub/atlas-view.ts`, `extension/src/hub/camera.ts`
- CSS: `extension/src/sidepanel.css`, `extension/src/stat-panel.css`, `extension/src/hub/hub.css`, and visual markup in `sidepanel.html`/`hub.html`
- `docs/ART.md`, `docs/screenshots/`, images in `docs/store/`
- Tests of those: `shared/test/creature-*.test.ts`, `shared/test/wild-genome.test.ts`, `shared/test/worldmap.test.ts`, `extension/test/art.test.ts`, `extension/test/atlas.test.ts`, `extension/test/creature-art.test.ts`, `extension/test/creature-compose.test.ts`, `extension/test/type-chips.test.ts`

### 1.2 Code: what you may do and what you leave

**You may code (owner, 2026-12-30).** When art needs code, do it yourself: rendering, art pipelines and scripts, the logic directly needed to support or show art (for example drawing a new `DenPoint.tier` as a lair size, a CSS class a panel needs, a render hook in `sidepanel.ts` that calls `creatureArt`), and small fixes. Keep such changes **small and focused**, in the same PR as the art they serve, and say in the PR which non-graphics files you touched and why.

**Leave the bulk of coding to the code agent.** Avoid large code work in:
- `server/` (endpoints, auth, rate limits, cron), `supabase/` (**no migrations at all**), API shapes
- game logic and balance (stats, XP, battle, energy, spawn odds, Blight rules), quests, the breeding endpoint, egg hatching
- deploy plumbing, packaging scripts, `.github/workflows/` (never)

Hand off only **substantial non-art work**: append a line starting **`Needs code:`** to the HANDOFF "Code agent log" with what is needed, why, and where it plugs in. **If you need a migration**, do not write one: ask for it the same way (`Needs code: migration for ...`); the code agent owns every migration number (0017+).

Conversely, the code agent never draws. When it ships data or a screen that needs art, it writes **`Needs graphics:`** in the same log. Scan the log for `Needs graphics:` at the start of every session and fold those into your backlog.

---

## 2. Numbering

- **Graphics ADRs: 0048–0099.** 0048 is merged; 0049 (close-view map art) and 0050 (Titanborn redesign) are in flight (section 12); new graphics ADRs take **0051** upward. Never take 0100+ (the code agent's).
- **No migrations.** Ever. Ask via `Needs code:`.
- Check `docs/DECISIONS.md` before taking a number.

---

## 3. Owner's art rules (non-negotiable)

1. **One art style.** Everything drawn (lairs, landmarks, map scenery, icons, UI art) must look like the same artist made the creature sprites: 1 px dark tinted outlines (never pure black), four-tone ramps, top-left light, flat fills with hard breaks, chunky silhouettes. Measured rules in docs/ART.md "Map art style" and enforced by `atlas/style.ts` and `lairs/sketch.ts`.
2. **Procedural everything.** Creatures, lairs, landmarks and map features come from seeded kits (deterministic per seed/key), every part attaches or is dropped (nothing floats), and a **quality gate** checks the output. No hand-placed one-offs where a kit can do it.
3. **No mockups. Show only the finished product.** Mikey sees real output from the real code path (preview sheets, in-game screenshots), never a concept image presented as the result.
4. **Inspect every creature and every sheet before merging.** Open each preview sheet and look at it; check for floating parts, seams, black bars, parts glued from two animals, thin stalks, wrong ground line. Green CI is not approval.
5. **Anything the player sees needs Mikey's explicit "yes" before merging** (HANDOFF rule 2): attach or link the sheets in the PR and wait.
6. **Disable part kinds below base-part quality.** A kind that cannot meet the quality of the cut base parts is switched off, not shipped. All 29 code-drawn feature kinds are **off** today: `ENABLED_FEATURE_KINDS` in `shared/src/creature-features.ts` is an empty set (ADR-0046). Re-enable one kind at a time only with a 20-body, zero-defect sheet approved by Mikey.
7. **Stored genomes stay valid** (rule 1): new genome fields are optional; old genomes still validate and draw.
8. **$0, no remote code, no remote fonts or images, no new permissions.** All art is bundled; record the licence of anything not made in-house in docs/ART.md "Licensing".

## 4. Hard rules (process)

- [ ] Never push to `main`. One small graphics PR per concern (`feat/...`, `fix/...`), with an ADR (0050+) and tests.
- [ ] Before pushing: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`; for extension changes also `pnpm --filter @wildweb/extension build && pnpm --filter @wildweb/extension e2e`.
- [ ] Before every creature PR: creature QA and gate tests (section 5) with the numbers pasted in the PR: 0 faults after the gate, 0 off the ground line, near-duplicates ≤ 1.0% of 2,000 and ≤ 1.5% of 4,000 (HANDOFF rule 4; ADR-0047 currently measures 1.85%/3.50%, so bringing these down is backlog item 1), repair rate < 10%.
- [ ] Merge only after Mikey's yes **and** green `ci` + `extension-e2e`; squash.
- [ ] Never change `.github/workflows/`, the permission list, server, Supabase or balance code beyond a tiny glue line.
- [ ] Stuck twice on the same failure: stop, push the branch, note it in the ADR status block and the HANDOFF log, move on.
- [ ] Append a log entry in HANDOFF ("Code agent log", append-only) at the end of each task: date/time PT, branch/PR, what changed, blocked, `Needs code:` items.

## 5. Commands (all exist; Node 24, pnpm, ImageMagick 7 `magick` for art scripts)

```sh
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm --filter @wildweb/extension build && pnpm --filter @wildweb/extension e2e

# Creature QA: must print 0 faults after the gate and 0 off the ground line
node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts 10000 2000
node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts 10000 4000

# Gate tests
pnpm --filter @wildweb/shared exec vitest run test/creature-quality.test.ts test/creature-coherence.test.ts test/creature-features.test.ts test/creature-polish.test.ts test/wild-genome.test.ts

# After changing parts, the composer or the gate
node scripts/art/build-creature-parts.ts                                  # parts atlas (PARTS_DEBUG_DIR=<dir> for debug crops)
node --import ./scripts/art/ts-hooks.mjs scripts/art/build-creature-fit.ts  # fit table

# Preview sheets: preview, 300, breeding, founders, variants, new-parts (feature kinds, "(off)"), review, debug
node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts /tmp/wildweb-previews [seed]
node --import ./scripts/art/ts-hooks.mjs scripts/art/debug-creatures.ts /tmp/debug.png <seed> [index...]

# Bundled sprites from generated sources; world icons
scripts/art/build-art.sh <source-dir>
node scripts/art/world-icons.ts

# Map art tests
pnpm --filter @wildweb/extension exec vitest run test/atlas.test.ts
```

Check `docs/ART.md` for the exact invocation of `build-creature-parts.ts` and `world-icons.ts` if they change.

---

## 6. Graphics backlog (in order)

1. **Finish `feat/creature-variety` (ADR-0048)**: variety within families (length/span/curl shape genes, kin fit, more swatches), Titanborn crown seated on the head, gate check that variant marks are attached. Bring near-duplicates back toward the HANDOFF thresholds.
2. **Close-view map art (ADR-0049, in progress)**: finish and merge per its status block.
3. **Re-enable feature kinds one at a time** (ADR-0046): redraw a kind to base-part quality, a 20-body zero-defect sheet on the final 48 px sprite with the gate, Mikey's yes, then add it to `ENABLED_FEATURE_KINDS`. One kind per PR. Start with the kinds that already sit closest to base quality (ears and horns on beast heads) and leave tail tips, whiskers and sabre fangs last.
4. **Variant and overlay fixes** (known weaknesses in ADR-0042 and 0047): Charged bolts on slim trunks, small seahorse fins and the seahorse's lost back fin/spines, Echo Bat near-duplicates, the flat lagoon ray with a foreign dorsal fin, the round hedgehog head on paw bodies, busy Spotted/bold coats, children of two families reading as a recolour of one parent.
5. **Lair kit v2** (ADR-0044 follow-up): the swamp nest reads boxy; landmark texture; more bases, tops and props per biome; seasonal and Blighted lairs; size tiers from real den strength once the code agent ships `DenPoint.tier` (watch the log for `Needs graphics:`).
6. **Side-panel dark art pass**: bring the side panel to the Hub's dark pixel theme (CSS and visual markup only; the code agent handles the dev env-var note's condition).
7. **Fog clouds**: fog cloud art polish in the World view.
8. **Road meander and bridges** in the Close view.
9. **Art for the code agent's new screens** as they land: quests (cards, Shells icon, progress bars), eggs and hatching, breeding screen and child preview, Blighted/Cleansed creature visuals, animated battle replay in the den card, Scarce/Abundant tags. Each arrives as a `Needs graphics:` log line with the data field and file to hook into.
10. **Smaller reveals and landmark discovery** art; refresh README screenshots and store images after the dark pass.

Not graphics (leave to the code agent or Mikey): quest/breeding/egg logic, migrations, endpoints, deploy, `PRIVACY_POLICY_URL`, store submissions, titans and clans (product calls for Mikey first).

---

## 7. When unsure

- Is it art, rendering, or the small logic needed to show art? Do it, small and focused.
- Is it a server route, a migration, game balance, auth or deploy, or more than a small glue change outside graphics paths? `Needs code:` in the log.
- Does it change what the player sees? Sheets to Mikey, wait for yes.
- Does a part kind fall below base-part quality? Switch it off rather than ship it.
- Never show a mockup as the result.

---

## 8. How to start a session

1. **Connect GitHub** (Hark: connector `github`; the Hark GitHub App must be installed on `wildweb-dev/wildweb`). Commit as `nordicnode <128633122+nordicnode@users.noreply.github.com>`.
2. **Clone fresh and install** (Node 24, pnpm 12 via corepack, ImageMagick 7 `magick` on PATH):
   ```sh
   git clone https://github.com/wildweb-dev/wildweb.git && cd wildweb
   pnpm install --frozen-lockfile
   pnpm --filter @wildweb/extension exec playwright install chromium   # once, for e2e and pnpm shots
   ```
3. **Read, in order:** [docs/HANDOFF.md](HANDOFF.md) (status, ownership, rules, the "Code agent log"), this brief (sections 3, 9 and 10 especially), [docs/ART.md](ART.md), then the most recent ADRs at the end of [docs/DECISIONS.md](DECISIONS.md) (at least 0044 to the newest, with their status blocks).
4. **Look at the references** in [docs/art-reference/](art-reference/README.md): what Mikey approved and what he rejected.
5. **Regenerate previews from main** so you know the current look, and open every image:
   ```sh
   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts /tmp/wildweb-previews
   pnpm shots /tmp/wildweb-shots
   ```
6. **Check open work:** open PRs and their CI (`ci`, `extension-e2e`), the branches in section 12 below, and scan the HANDOFF "Code agent log" for lines starting **`Needs graphics:`**. Fold those into the backlog (section 6).
7. Pick the top backlog item, branch (`feat/...` or `fix/...`), and work in one small PR.

## 9. Owner taste and feedback log

Everything Mikey (the owner) has said about the art, as of **2026-12-30**. Images in [docs/art-reference/](art-reference/README.md). Add to this log (dated) whenever he gives new art feedback.

**Direction**
- He **likes the base creature sprites** (the cut base parts, `good-base-creatures-100-random.png`). They are the style reference for everything.
- **One art style** across the game, matching the creatures. Nothing may look like it came from a different artist or an asset pack.
- **Procedural everything**: creatures, lairs, landmarks, map features, generated from seeds in code.
- **No mockups.** Show only the finished, working product: real renders from the real code path (preview sheets, `pnpm shots` screenshots). He approved the map direction on 2026-12-30 and said no more mockups after that.
- **The lead developer makes the design calls**; he wants the best game possible and judges the result.

**Creatures: rejected (2026-12-30), all from the code-drawn feature kinds of ADR-0045** (now all switched off, ADR-0046)
- Unicorn horns like **skewers**; long ears as **slabs**; round ears like **goggles**; **floating antlers**.
- **Tail tips floating** at the end of thin tails.
- **Sabre fangs** as **red blobs** or **white blocks**; **whiskers floating** off the face; **barbels unreadable**.
- **Split bodies**, and a **vertical black bar**: a 1 px empty seam between head and body (or tail and body), outlined on both sides.
- **Non-animal mixes**: bug or frog legs on a furry body, a **grey socket** where parts meet, a head cut into a **flat cap**. (ADR-0047 added families and stances so every creature reads as one animal.)
- The **Titanborn crown floats** above the head (ADR-0048 seats it). Later the same day: the Titanborn **gold-brick plating looks bad**, and **stray sparkle dots** sit outside some sprites (ADR-0050, section 12).

**Map**
- **World and Region views: approved** (`good-map-world.png`, `good-map-region.png`).
- **Close view: rejected.** Buildings and graphics "look terrible": first the stilt huts and palace, then the jungle Close view with **blob trees, flat roads and clip-art logs** (`bad-closeview-jungle-trees-roads-logs.png`). Lairs and buildings must be biome-specific, in the creature style, procedurally varied with tribe trims. ADR-0049 is the rework.

- 2026-12-30 (Close view shots): "Looks good." Fish belong in the water and land animals must never stand in water. Lairs, landmarks and creatures look far too large next to trees and rivers: bring them down toward tree scale, redraw rather than shrink pixels.
- 2026-12-30: roads must actually reach the buildings (paths to each door). The big black circle doorways "look shit": entrances need a real frame and a lit, shaded interior, not a black hole.
- 2026-12-30: mushrooms (caverns) far too large: "make sure things are drawn at a decent scale." Props now pinned under shares of tree height (ADR-0052).
- 2026-12-31 Mikey: roads and trails never overlap water; keep a clear shore band (bridges excepted).
- 2026-12-31 Mikey: Mirehaven (bbc.co.uk) at Close "looks odd and bugged": flat unshaded grey trunk and pipe-like roots, a stray dashed line over the door, the door floating, a road through the tree. Landmarks must meet the creature/lair standard: shaded material, tapering roots with ground contact, doors set into the structure and reached by a road from the front, no stray 1 px lines (ADR-0078).
- 2026-12-31 Mikey (freebuff.com at Close: only the pin on empty grass): "There's no village there or anything... Nothing to tell anybody the website is there or exists." Every site a player visited must stand as a place on their map, held or not: unheld ones are drawn as an unclaimed lair (that site's future lair, overgrown and dimmed, signpost, faint sparkle at the door), ADR-0077.
- 2026-12-31 Mikey: visible chunk seams across mountains ("a visible line and it looks terrible... like they are not properly aligned"). Chunks must meet invisibly: every chunk draws every sprite that reaches into it, chosen the same way on both sides (ADR-0076, seam test).
- 2026-12-31 Mikey: "some trees seem to have some weird white outline" (pines near Windmoor). Trees keep their dark outline and own leaf shading; snow only on pines up at the Highland snow line (ADR-0076).
- 2026-12-31 Mikey: Close-view fog looked like giant cloud balls covering everything, pin hidden; at World the fog hid the continents (all one wavy "sea", only labels). Fog must let unexplored land show through as dimmed silhouettes, sea must look like sea, and the "you are here" spot is never fogged (ADR-0074).
## 10. Lessons learned

- **Inspect every creature on the sheets at full scale** before showing or merging. Every defect in section 9 passed CI and a summary; all were visible on the sheets at 1:1.
- **Gate faults over 10k creatures**, not a handful: run `qa-creatures.ts 10000 ...` and turn every new defect class into a gate fault with a test (ADR-0047 did this for seams and split bodies; `scripts/art/diag/slit.ts` and `diag.ts` are the scans that found them).
- **Never trust a summary** (your own, a subagent's, or a passing test count). Open the image.
- **Ship disabled rather than half-quality**: a part kind that is not at base-part quality goes behind `ENABLED_FEATURE_KINDS` (`shared/src/creature-features.ts`, empty today) instead of into wild spawns.
- Show Mikey real screenshots of the built extension (`pnpm shots`), not composited previews.

## 11. Working agreements

- **With Mikey:** he approves every visual change (sheets or screenshots in the PR, wait for his explicit yes). Ask first before spending money, adding a service, touching CI (`.github/workflows/`, never edited by you) or anything store-related.
- **Merging:** only after Mikey's yes **and** green `ci` + `extension-e2e` on the PR head; squash-merge; never push to `main`.
- **With the code agent:** it owns code outside the graphics paths (section 1). Talk through the HANDOFF "Code agent log": you write `Needs code:` lines, it writes `Needs graphics:` lines. Read it at every session start, append an entry at the end of every task. Shared interfaces (genome shape, `CreatureRender`, `MapDataSource`) change only with an ADR and a log note.
- Docs-only or tooling PRs that change nothing the player sees (like this brief) do not need Mikey's visual approval, only green CI.

## 12. In-flight at handoff (2026-12-30, evening PT)

- **ADR-0048, creature variety within families** — merged to main as PR #45 (`6d29681`).
- **ADR-0049, Close-view map art** — **PR #46**, branch `feat/closeview-art`. Open, **has merge conflicts with main** (rebase needed; likely `docs/HANDOFF.md` / `docs/DECISIONS.md`), and **CI never ran** on it. Lead-dev review (2026-12-30): clearly better than before but **not merge-ready**:
  - lairs overlap each other and trees: needs a per-den clearing and a minimum spacing between lairs;
  - stumps and logs overlap each other;
  - dirt patches are blotchy;
  - the highlands floor is flat (no texture or relief);
  - only the jungle landmark is redrawn (other five biomes still old);
  - Close-view fog still uses the old art;
  - the old Close-view code in `paint.ts` is now unused and should be removed.

  **Next Hark agent:** rebase #46 on main, fix the overlaps and the list above, regenerate screenshots with `pnpm shots /tmp/close close` (one Close view per biome; `den` adds the jungle Close view with the den card open), check them at full size, get Mikey's explicit approval, then merge on green `ci` + `extension-e2e`. (The branch's own `.shoot-close.mjs` was never committed; `pnpm shots` replaces it.)
- **ADR-0050, Titanborn redesign** — branch `fix/titanborn-look`. The current Titanborn variant's **gold-brick plating looks bad**, and **stray sparkle dots appear outside some sprites** (marks not attached to the body). Fix both; gate-check that every variant mark touches the creature.
- **Numbering:** Hark graphics ADRs continue at **0051+** (up to 0099); the code agent uses 0100+.

**If these branches are not merged when you start, check their PRs and the status blocks of ADR-0049/0050 in [docs/DECISIONS.md](DECISIONS.md)** (on the branch if not yet on main) before anything else, and finish them rather than starting parallel work on the same files.

## 13. Tools in the repo

- `pnpm shots [out-dir] [views]` — builds the extension and screenshots the real thing (Hub map World/Region/Den, Creatures tab, side-panel intro). See [extension/shots/README.md](../extension/shots/README.md).
- `scripts/art/diag/` — text-mode creature scans (ASCII dump of a genome, seam scan, floating-feature scan, new-parts sheet tracer). See [scripts/art/diag/README.md](../scripts/art/diag/README.md).
- `scripts/art/preview-creatures.ts`, `debug-creatures.ts`, `qa-creatures.ts` — preview sheets, per-slot debug sheet, 10k QA (section 5).
- [docs/art-reference/](art-reference/README.md) — approved and rejected reference images.


## Status at end of session (2026-12-30 19:35 PT)
- Merged today: #45 variety (ADR-0048), #47 graphics handoff, #48 Titanborn gold edge + Shiny glints (ADR-0050). Next free graphics ADR: 0051.
- Open: PR #46 close-view map art (ADR-0049, `feat/closeview-art`) - not merge-ready, conflicts with main; see its ADR status block and the review list above.
- Check first on the Titanborn sheet (`titanborn-all-bodies`): some cells appear to show TWO crowns (e.g. tortoises, and some bodies with a borrowed head) - verify only one crown is ever drawn, on the head that faces forward. Pale coats get a very bright gold edge; consider a softer ramp.
- Nothing has been shown to Mikey since the variety merge except the 100-random sheet; get his yes on Titanborn and the close view.

## Status (2026-12-31 07:40 UTC, Hark as lead)
- Merged since the last status: #46 Close view (ADR-0049), #52 Titanborn (ADR-0051), #58 Close prop scale (ADR-0052). Code agent wound down after #59; Hark owns code too (next code ADR 0109, next migration 0022).
- Open: `feat/sidepanel-dark` (ADR-0053), side-panel dark theme + signed-in shots (`pnpm shots /tmp/out home,breed`). Waiting on Mikey's look.
- Next graphics: ADR-0054 quest card art (Shells icon, progress bars), ADR-0055 egg sprite + hatch animation, ADR-0056 breeding screen with parent/child preview, ADR-0057 Blighted/Cleansed creature visuals (done, feat/blight-art); each its own branch off main, screenshots from `pnpm shots home,breed`.
- Known: Pixelify's 5/B/C read as S/G/O at panel sizes; the Hub body text falls back to DejaVu (Chrome's extension default font beats `:root`). Candidate follow-up, shown to Mikey first.

## Quality standard: real-browser playtest and performance (Mikey, 2026-12-31)
Every change that touches anything a player sees (map at any zoom, Hub tabs, side panel, cards, creatures, animations) must be checked **in the real built extension in Chromium**, not only by unit tests or static screenshots:
- Load `extension/dist` as an unpacked extension (Playwright persistent context), with a **fresh profile** and a **veteran profile**.
- Play it like a player: zoom World → Region → Close → max and back (wheel, +/- buttons, double-click, keyboard, minimap), pan to the world edges, toggle every map chip at every level, search, use "you are here", open the den card, visit every Hub tab and the side panel, at 1920x1080, 1366x768 and 800x600, DPR 1 and 2.
- Look at every screenshot at full size. No half-painted chunks, popping LOD, overlapping or cut-off labels, hidden pins, off-screen UI, console errors.
- **Performance is part of the game:** report p50/p95 frame time while panning and zooming, chunk settle time per level, and heap growth over three zoom cycles, against `main`. No regressions. Never trade away game features for speed; find the faster way.
- Once `pnpm playtest` exists on main (ADR-0075), run `pnpm playtest --quick` before every visual merge and paste its numbers in the PR body. Full `pnpm playtest` before releases.
- Post finished screenshots to Mikey as FYI.

## Hark wind-down handoff (2026-12-31 15:45 PT)

Hark (lead) wound down at ~86% daily usage. A fresh Hark agent picks up from here. Read AGENTS.md (merge rules, playtest standard, "Working with Mikey") first.

**Alpha backend is live (free tiers):** Supabase project `wildweb` (ref `ornsxcnzldztmkilkvit`, us-west-1, migrations 0001-0030 applied), Cloudflare Worker `https://wildweb-server.nordicnode-6d3.workers.dev`, Turnstile widget, GitHub + Google sign-in. Credentials are not kept in the repo: ask the maintainer. New migrations: apply via Supabase Management API `POST /v1/projects/{ref}/database/query`, then `wrangler deploy` from `server/` (the Cloudflare account id is supplied from the deploy environment). Never change `WILDS_SECRET_PEPPER`. Build for testers: `pnpm package:extension` with `.env.production` (kept outside the repo) → the chrome-testers zip (id `emipdcnnlhodlaphmfnbjeodfcbhhife`).

**Draft PRs to verify and merge (full local check incl. e2e + `pnpm playtest`, on a quiet machine, one at a time, rebase each on main):**
1. #115 qa/playtest (ADR-0075): playtest harness; flicker fixes (pooled lairs/keeps, LOD hysteresis); sticky wheel notch; scale bar; chunk paint retry. Last commit is unverified WIP. Merge first: others should be measured with it.
2. #110 feat/your-sites (ADR-0077): visited-but-unclaimed sites as lairs with signpost; pin-placement fix (pin tip on the current site's lair at every zoom, never in water) pushed on top.
3. #111 graphics/landmarks-v2 (ADR-0078): Mirehaven redrawn, 24-landmark audit, roads never through footprints. Follow-up: name labels cover the plank landing.
4. #99 feat/alive-layer (ADR-0073) and #101 feat/den-battle-replay-anim (ADR-0069): need quiet e2e. Follow-ups: darker night/window glow, readable villagers; 3v3 replay sprites overlap.
5. fog-close (ADR-0074), chunk-seams (ADR-0076, mountains seam + pine white rim), blight-heart-art (ADR-0079, real Blight Heart sprite + small screen-space HP bar), perf/asset-cache (ADR-0080, measure then cache sprites/icons/lairs/textures): draft PRs pushed at wind-down; read each PR body for done/left. Fog: right-edge giant cloud balls at Close must be gone before merge.

**Bugs queued:** Chrome error pages (auth error, certificate "Privacy error") count as real visits: `visits.ts` title check only matches bare host/URL titles.

**Next graphics ADR: 0081.** Code ADRs below 0130 for non-sorting work; 0130-0139 sorting; migrations 0041-0042 reserved for map scale.

**DeepSeek (Capy code agent):** merged today B3, B4, Clans v0, L1 bustle, #106 snapshot cap, #108 S3 site sorting stable dens. Next: MS1 map tiles + ranking (ADR-0132, migration 0041) → E1 real-world events → B5 → B6. Watchdog scheduled task nudges it every 10 min.

**Owed to Mikey (one plain yes each, no jargon):** rotate the Radar and Capy keys he pasted in chat earlier; About-panel credits (Radar CC BY-NC, UT1 CC BY-SA, Wikidata CC0, IMO, NOAA); Edge/Firefox store uploads when he wants (store submission needs his yes); Cloudflare $5/mo only at scale.

**Wind-down PR numbers (2026-12-31 15:50 PT):** #113 fog (fix/close-fog-mist, ADR-0074), #114 Blight Heart (graphics/blight-heart, ADR-0079), #115 playtest (qa/playtest, ADR-0075), #117 seams + pine rim (fix/chunk-seams, ADR-0076), #118 asset cache (perf/asset-cache, ADR-0080; includes a small server ETag change: deploy Worker after merge), #110 your-sites + pin fix, #111 landmarks. Suggested merge order: #115, #117, #113, #111, #110, #114, #118, #99, #101. **Gotcha:** #113 and #117 both set atlas `PAINT_VERSION = 6`; whichever merges second must bump it to 7.
