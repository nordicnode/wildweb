# Wildweb handoff

Read this first if you are picking up development (a person or an AI agent). It is the single entry point; everything else is linked from here. Keep it current when milestones land.

## What Wildweb is
A browser-extension MMO (Chrome, Edge, Firefox; MV3). Every website is a place in a pixel-art world of six biomes. Players join one of three tribes, catch and raise creatures while they browse, hold dens on sites, fight for them (KO only, never death), and cooperate against the Blight. Owner: Mikey (solo dev).

## Owner's standing rules
- **Make the best game possible.** Design, balance and merge calls are delegated to the developer; use good judgment.
- **Ask Mikey first** before spending money, adding paid services, or submitting to any store.
- **$0 budget until March 2027**, and real people must be able to play before then. Target about 100 players first; free tiers only (Cloudflare Workers free, Supabase free; no per-action KV writes).
- Non-negotiables (see `docs/design/contributor-brief.md`): no perma-death (KO + recovery, creatures never deleted or stolen); server-authoritative; browsing processed on-device only (the current site's domain sent only on a player action, verified and keyed with a secret pepper by the Worker, never logged or stored; ADR-0043); no remote code; cosmetic-only monetisation; fixed permission list.

## Where things are
- `docs/DEVELOPING.md`: workspaces, commands, local dev, packaging, env vars and secrets, loading the unpacked extension.
- `docs/PLAN.md`: milestones. `docs/DECISIONS.md`: every ADR (0001 onward). `docs/DEPLOY.md`: free-tier deploy steps. `docs/TESTERS.md`, `docs/store/`: distribution. `docs/ART.md`: art pipeline.
- `docs/design/`: the design docs behind the roadmap:
  - `depth-proposal.md`: whole web, co-op and Blight story, PvP and clan wars, world map.
  - `living-world.md`: World Pulse, clock, weather, ecosystems, Blight spread, quests, economy, seasons (milestones L1-L5).
  - `creature-depth.md` + `creature-depth-data-draft.json`: 12 types, stats, 80 techniques, traits, buffs, battle engine v2, orders (milestones D1-D11).
  - `titans.md` + `titans-brand-policy.md`: Capitals and weekly titans on the biggest sites, brand-safe rules (milestones T1-T5).
  - `contributor-brief.md`: how parallel contributors work (own clone, one PR each, ADR per PR, all checks green, coordinator merges).

## Status (2026-12-30)
Merged to main: sign-in, tribes, starter hatch; on-device site classifier and tab badge; dens on any site (hashed keys); scout/guard; pixel-art set; Hub page with PixiJS world map and fog of war; wild encounters, catching and dex; challenge battles with KO and den flips; rate limiting in Postgres; release kit (packaging for Edge, Chrome testers, Firefox); Firefox support; World Pulse, biome clock and weather (ADR-0034, migration 0009); procedural creatures from 50 bases (ADR-0033); D1 types (ADR-0035); alpha polish (ADR-0036, migration 0010); the Blight, Hearts and Cleanse (L3, ADR-0037, migration 0011); live genomes and the RNG seed mixer (ADR-0038, migration 0012); creature parts fix, quality gate and 20 variants (ADR-0039); D2 creature stats (ADR-0040, migration 0014); verified wild dens, secret pepper, real-visit rule and soft daily cap (ADR-0043, migration 0016); the map rebuild: painted atlas with World/Region/Close, roads, rivers, names, search, "you are here", den cards and procedural lairs (ADR-0044, no migration).

Numbering: check `docs/DECISIONS.md` and `supabase/migrations/` before taking a number. The next free ADR is 0046 (0041 is taken by `wip/l4-quests`, 0042 is creature polish, 0043 is verified wild dens, 0044 is the map rebuild, 0045 is more creature parts) and the next free migration 0017 (0015 is taken by `wip/l4-quests`, 0016 by verified wild dens; 0013 is reserved and unused, renumber freely).

## Handoff snapshot (2026-12-30 evening PST)
Merged to main since the last snapshot:
- #33 creature parts fix + quality gate + 20 variants (ADR-0039, no migration): single ground line, attach-or-drop composer, `creature-quality.ts` repair ladder (`resolveGenome`), exhaustive fit table (`data/creature-fit.json`), 20 variants with recessive inheritance, breeding never hatches an exact parent look-alike.
- #32 onboarding banner fix: biome banners stay inside the side panel's intro card.
- #31 D2 creature stats (ADR-0040, migration 0014): seven stats derived on read, genes, 13 temperaments, training points (`POST /creatures/train`), levels 1-50 from lifetime XP, XP/TP from scout, catch, guard and battles, stat panel in the side panel and Hub, v1 battle bridge. Reward API for quests: server `grantXp(repository, userId, creature, source, amount)` in `server/src/progress.ts` (shared pure preview `grantXp(creature, source, amount)` in `shared/src/creature-stats.ts`); quests should use source `"quest"` with an explicit amount.

Still WIP (pushed, not reviewed, may not pass CI):
- `wip/l4-quests` (ADR-0041, migration 0015): daily/weekly quests, Shells currency, streaks. Early stage. Rebase onto main (D2 is merged) and grant quest XP through `grantXp` with source `"quest"`.

Other follow-ups: breeding endpoint (shape in ADR-0038), Blighted creature trait and purification, titans T1-T5, clans M5, battle v2 (D3+), set PRIVACY_POLICY_URL, real Firefox smoke test, deploy the closed alpha.

How work was run: a coordinator dispatched parallel specialists, each with its own clone, branch, ADR number and migration number, one PR each, merged only when `ci` and `extension-e2e` were green. The brief each specialist followed is `docs/design/specialist-brief.md`.

## Next steps, in order
1. **More creature parts** landed in ADR-0045 (29 code-drawn feature kinds on 7 anchors, bolder variant marks, water under aquatic creatures, lifted rims on dark coats, readable Chimeras, `breedClutch` for varied siblings; its weaknesses are listed at the end of ADR-0045). **Creature polish** landed in ADR-0042 (bolder Chimera/Spectral/Nocturnal/Charged, thick stalks, no table crabs or boxed talons, visible mixing in breeding, seahorse snouts and fins). Remaining weaknesses are listed at the end of ADR-0042 (Charged bolts on slim trunks, small seahorse fins, Echo Bat near-duplicates, about 4% of children resembling a parent).
2. **Map follow-ups** (ADR-0044 landed the painted atlas): lair kit v2 (more bases, tops and props per biome; seasonal and Blighted lairs), real den strength in the snapshot so lair tiers follow it, battle replay inside the den card, a quadtree tile `MapDataSource` when the player base grows, road meander and bridges in the Close view, fog cloud polish in the World view. Code: `extension/src/hub/atlas/*`, `extension/src/hub/atlas-view.ts`, `extension/src/hub/den-card.ts`; art rules in docs/ART.md "Map art style".
3. **Art-direction pass:** bring the side panel to the Hub's dark pixel theme; hide the dev env-var note for the alpha; smaller reveals and landmark discovery (the "% of the map" label shipped with ADR-0044).
4. Finish and merge `wip/l4-quests` (Living world L4, ADR-0041, migration 0015).
5. Deploy the closed alpha per `docs/DEPLOY.md` (Mikey creates the free Supabase, Cloudflare and Edge/AMO accounts; never submit to a store without asking him). Set the Worker secret `WILDS_SECRET_PEPPER` (ADR-0043) or deep-wilds actions answer 503.
6. Living world L5 (and L3 follow-ups in ADR-0037), creature depth D3-D11, then titans T1-T5 and clans (M5).
7. Not yet verified in a real Firefox; run the Firefox smoke test in DEPLOY.md.

## Working conventions
- One focused PR per change, with tests that check real behaviour and an ADR. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` must pass; CI (`ci`, `extension-e2e`) must be green before merging. Never leave main red.
- Do not change `.github/workflows` or the permission list without a clear reason recorded in an ADR.
