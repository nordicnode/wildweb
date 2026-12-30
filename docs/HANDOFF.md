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
Merged to main: sign-in, tribes, starter hatch; on-device site classifier and tab badge; dens on any site (hashed keys); scout/guard; pixel-art set; Hub page with PixiJS world map and fog of war; wild encounters, catching and dex; challenge battles with KO and den flips; rate limiting in Postgres; release kit (packaging for Edge, Chrome testers, Firefox); Firefox support; World Pulse, biome clock and weather (ADR-0034, migration 0009); procedural creatures from 50 bases (ADR-0033); D1 types (ADR-0035); alpha polish (ADR-0036, migration 0010).

In progress when this was written (check open PRs):
- Blight (migration 0011).
- Live genomes (ADR-0038, migration 0012): wild spawns carry a genome grown from the World Pulse, den and slot, the server recomputes and stores it on catch (`creatures.genome`), the dex covers all 50 base species, and `createRng` gets a proper seed mixer (battle v1 keeps the legacy RNG). Breeding endpoint is a documented hook, not built.

Numbering: check `docs/DECISIONS.md` and `supabase/migrations/` before taking a number; after the PRs above, the next free ADR is 0039 and the next free migration 0013.

## Next steps, in order
1. Finish and merge the in-progress PRs above.
2. Deploy the closed alpha per `docs/DEPLOY.md` (Mikey creates the free Supabase, Cloudflare and Edge/AMO accounts; never submit to a store without asking him).
3. Living world L2-L5, creature depth D2-D11, then titans T1-T5 and clans (M5).
4. Not yet verified in a real Firefox; run the Firefox smoke test in DEPLOY.md.

## Working conventions
- One focused PR per change, with tests that check real behaviour and an ADR. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` must pass; CI (`ci`, `extension-e2e`) must be green before merging. Never leave main red.
- Do not change `.github/workflows` or the permission list without a clear reason recorded in an ADR.
