# Wildweb handoff

Read this first if you are picking up development (a person or an AI agent). It is the single entry point; everything else is linked from here. Keep it current when milestones land.

## What Wildweb is
A browser-extension MMO (Chrome, Edge, Firefox; MV3). Every website is a place in a pixel-art world of six biomes. Players join one of three tribes, catch and raise creatures while they browse, hold dens on sites, fight for them (KO only, never death), and cooperate against the Blight. Owner: Mikey (solo dev).

## Owner's standing rules
- **Make the best game possible.** Design, balance and merge calls are delegated to the developer; use good judgment.
- **Ask Mikey first** before spending money, adding paid services, or submitting to any store.
- **$0 budget until March 2027**, and real people must be able to play before then. Target about 100 players first; free tiers only (Cloudflare Workers free, Supabase free; no per-action KV writes).
- Non-negotiables (see `docs/design/contributor-brief.md`): no perma-death (KO + recovery, creatures never deleted or stolen); server-authoritative; browsing processed on-device only (curated domains or peppered hashes sent only on a player action); no remote code; cosmetic-only monetisation; fixed permission list.

## Where things are
- `docs/PLAN.md`: milestones. `docs/DECISIONS.md`: every ADR (0001 onward). `docs/DEPLOY.md`: free-tier deploy steps. `docs/TESTERS.md`, `docs/store/`: distribution. `docs/ART.md`: art pipeline.
- `docs/design/`: the design docs behind the roadmap:
  - `depth-proposal.md`: whole web, co-op and Blight story, PvP and clan wars, world map.
  - `living-world.md`: World Pulse, clock, weather, ecosystems, Blight spread, quests, economy, seasons (milestones L1-L5).
  - `creature-depth.md` + `creature-depth-data-draft.json`: 12 types, stats, 80 techniques, traits, buffs, battle engine v2, orders (milestones D1-D11).
  - `titans.md` + `titans-brand-policy.md`: Capitals and weekly titans on the biggest sites, brand-safe rules (milestones T1-T5).
  - `contributor-brief.md`: how parallel contributors work (own clone, one PR each, ADR per PR, all checks green, coordinator merges).

## Status (2026-12-30)
Merged to main: sign-in, tribes, starter hatch; on-device site classifier and tab badge; dens on any site (hashed keys); scout/guard; pixel-art set; Hub page with PixiJS world map and fog of war; wild encounters, catching and dex; challenge battles with KO and den flips; rate limiting in Postgres; release kit (packaging for Edge, Chrome testers, Firefox); Firefox support; World Pulse, biome clock and weather (ADR-0034, migration 0009); procedural creatures from 50 bases (ADR-0033); D1 types (ADR-0035); alpha polish (ADR-0036, migration 0010); live genomes and the RNG seed mixer (ADR-0038, migration 0012).

In review (check open PRs):
- Living world L3, the Blight and Cleanse (ADR-0037, migration 0011): hourly spreading Blight grid in the pulse, weekly Blight Hearts with shared HP and rewards, `POST /cleanse`, `GET /blight`, side-panel Cleanse, Hub Blight fog and Blight tab.

Numbering: check `docs/DECISIONS.md` and `supabase/migrations/` before taking a number; the next free ADR is 0039 and the next free migration 0013.

## Handoff snapshot (2026-12-30 14:15 PST)
Merged to main through #29: World Pulse (clock, weather), alpha polish (Tend, onboarding, notifications, enemy-den rule), D1 types, procedural creatures (50 bases), live genomes on spawns/catches + rng seed fix, Blight + Hearts + Cleanse. Migrations 0001-0012 exist on main (0011 Blight, 0012 genome).

Unfinished work, pushed as WIP branches (not reviewed, may not pass CI):
- `wip/creature-parts-fix` (ADR-0039, no migration). Highest priority; Mikey is watching creature quality closely. Done: slicing fixes, rewritten composer (single ground line, attach-or-drop, speck cleanup), stricter fit rules + `data/creature-fit.json`, `creature-quality.ts` repair ladder (`resolveGenome`), variety (>=3 foreign slots, shape genes, code-drawn appendages, more patterns/palettes), 20 variants (`data/creature-variants.json`) with recessive inheritance. Local QA: 0 faults over 10k genomes, repair ~2.5%, near-duplicates 0.20%. To do: heads sitting on tortoise shells, one crescent-shaped creature, Giant/Tiny too subtle, Striped/Charged too faint; full typecheck/lint/test/build; write ADR-0039 + docs/ART.md; regenerate previews (preview, breeding with 3 pairs, variants, debug); PR.
- D2 creature stats (ADR-0040, migration 0014), PR from `wip/d2-stats`, finished and in review: seven stats derived on read, genes, 13 temperaments, training points (`POST /creatures/train`), levels 1-50 from lifetime XP, XP/TP from scout, catch, guard and battles, a stat panel in the side panel and Hub, and the v1 battle bridge. Reward API for quests: server `grantXp(repository, userId, creature, source, amount)` in `server/src/progress.ts` (shared pure preview `grantXp(creature, source, amount)` in `shared/src/creature-stats.ts`); use source `"quest"` with an explicit amount.
- `wip/l4-quests` (ADR-0041, migration 0015): daily/weekly quests, Shells currency, streaks. Early stage.
Migration 0013 is reserved and unused (renumber freely). Next free ADR after these: 0042; next free migration 0016.

Other follow-ups: breeding endpoint (shape in ADR-0038), Blighted creature trait and purification, titans T1-T5, clans M5, battle v2 (D3+), set PRIVACY_POLICY_URL, real Firefox smoke test, deploy the closed alpha.

How work was run: a coordinator dispatched parallel specialists, each with its own clone, branch, ADR number and migration number, one PR each, merged only when `ci` and `extension-e2e` were green. The brief each specialist followed is `docs/design/specialist-brief.md`.

## Next steps, in order
1. Finish and merge the in-progress PRs above.
2. Deploy the closed alpha per `docs/DEPLOY.md` (Mikey creates the free Supabase, Cloudflare and Edge/AMO accounts; never submit to a store without asking him).
3. Living world L4-L5 (and L3 follow-ups in ADR-0037), creature depth D2-D11, then titans T1-T5 and clans (M5).
4. Not yet verified in a real Firefox; run the Firefox smoke test in DEPLOY.md.

## Working conventions
- One focused PR per change, with tests that check real behaviour and an ADR. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` must pass; CI (`ci`, `extension-e2e`) must be green before merging. Never leave main red.
- Do not change `.github/workflows` or the permission list without a clear reason recorded in an ADR.
