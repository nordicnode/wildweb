# Living villages: every website is a village (ADR-0520)

Status: **Accepted as direction** by the lead (Hark), 2027-01-01. Slices below land as their own PRs, each with its own ADR and tests.
Owner's ask (Mikey, 2027-01-01): "each site as a village, with larger sites having more features… trade routes, people going about their lives, hundreds of thousands of people on large sites… an extremely smart, sophisticated, performance friendly way of doing all of it. I want websites to have more of a reason to be in the game."

Detailed specialist designs (read before building a slice):
- [villages.md](living-villages/villages.md): Charter, tiers, features, layout generator, prosperity
- [people.md](living-villages/people.md): population model, stateless walkers, LOD, performance budgets, folk sprite spec
- [trade.md](living-villages/trade.md): goods, route graph, hourly trade state, market, escorts, costs
- [reasons.md](living-villages/reasons.md): village identity, familiarity, requests, events, tribe favour, new-player flow

## The idea in two sentences (what a new player is told)
Every website is a village with its own name, patron creature and villagers, and big sites are towns and cities. Help them while you browse and they remember you, trade flows along the roads, and your tribe wins their favour.

## Decisions the lead made (these settle conflicts between the specialist docs)
1. **Words.** A *village* is a website's settlement (hamlet → village → town → city → capital). The crowded 4×4 map cell from docs/design/map-scale.md is now a *district*. map-scale.md's "village" is renamed in the first slice that touches it.
2. **Privacy: the Charter.** Only sites on the public Charter (the 1,084 curated sites plus the non-sensitive Tranco top 10k, about 7k sites, rebuilt once a season and served as one fixed file with a copy in each release) get a size tier above hamlet, a name from real data, or a population from real rank. Every other site is a hamlet whose identity comes only from its peppered den key. A rank-based tier on a hashed wild den would reveal the site, so this is the rule (villages.md §1). Tranco and Cloudflare Radar are already approved with credits (bustle.md).
3. **Tiers.** capital = the 24 landmarks; city = rank ≤ 100; town = 101–1,000; village = 1,001–10,000 and every curated site; hamlet = everything else. 28-day median rank, changes only at season boundaries, 25% margin before a drop.
4. **Population (a displayed number, never a crowd).** Chartered: `2,000,000 / rank^0.75` (≈2M at rank 1, 63k at rank 100), capitals use their best site's rank. Hamlets and districts: `120 · dens^0.9`. Both scale by the region's bustle and the hour's "awake" share. One shared function in `shared/src/world/folk.ts`; villages.md and people.md formulas are replaced by this one.
5. **People are stateless.** Position = f(seed, slot, shift, t). Nothing per person is stored or synced. World: none (the card says "≈ N folk"). Region: ≤ 400 particles (smoke, lit windows, caravans). Close: ≤ 1,500 walkers + 300 "throng" tiles (500 + 120 on low-end), visible count `min(3·walkable tiles, √outdoors)`, an adaptive governor steps down when p95 frame time stays over 22 ms. Reduced motion: frozen folk, no animation.
6. **Build on #99.** PR #99 (living-world layer) is reviewed and merged first; folk slice F3 replaces its rect-drawn villagers with one Pixi `ParticleContainer` + one 512×512 atlas.
7. **Trade has no PvP theft.** "Raids" are players versus seeded Blight marauders only; nobody loses goods to another player (no-loss ethos). Tribe and clan control give perks and banners, never Shells tolls.
8. **Economy gate.** Market buy/sell, village requests, market discounts, den-yield bonuses and donations each pass the economy simulator (ADR-0230/0296 harness) before they ship, with before/after Shells ledgers in the PR. Fixed rules: the best sell price is always below the cheapest buy; requests pay below Trader value; 5 paid requests a day, 1 per village; donations capped 50 Shells per player per day; sell capped 12 a day.
9. **One source of truth for the map.** The route graph (roads, harbours, sea lanes: `coastToward`, `mst`) moves from `extension/src/hub/atlas/features.ts` into shared code so the server's prices and the drawn roads can't disagree (features cache version bump, one repaint).
10. **Server cost.** No per-action KV writes. One ~7k-row prosperity table and one small `trade_states` row per hour, both written inside the existing hourly world tick. Prune `trades` to 7 days. About 80 writes/hour at 100 players.
11. **Cohesion.** Every slice names its input and output systems: prosperity comes from player actions and feeds walls, markets and growth; trade takes forage and feeds the Trader sink; requests take materials and feed favour and the season score (capped at 20%).

## Roadmap (crews = code only; Muse = art and UI)
Order matters: each phase only starts when the one before is merged and green.

### Phase 1: foundations (no visible change, no server cost)
- **C1 Charter data.** Builder script + `data/charter.json` (site, tier, sub-category of 24, rank bucket), season rebuild, release copy, fixed-URL fetch, tests for the privacy rule (no wild key ever gets a tier above hamlet). villages.md V1.
- **C2 Village identity.** Move `placeName` to shared, add `villageFor(denKey)`: name, patron creature, specialities, greeting lines, all from the key. reasons.md slice 1.
- **C3 Folk model.** `shared/src/world/folk.ts` pure aggregate model (decision 4), roles, schedules, pinned test vectors, 0 allocations per tick. people.md F1.
- **C4 Shared route graph.** Move route code to shared; 39 legs, 36 named routes; caravan positions from seed + clock. trade.md S1.

### Phase 2: the map comes alive
- **C5 Village layout.** `villageSpec()` shared pure function (plots, roads, districts, walls, lots with growth order, services, agent caps), ≤ 3 ms per city, pinned vectors. villages.md V2–V3.
- **C6 Walkers.** Routes in the worker, stateless agents, budgets and governor. people.md F2.
- **M1 Muse: building kit + folk + caravans.** Building pieces per feature/tier/biome, 5×8 folk sprites (3 directions, 4-frame walk, role poses, ≤ 6 colours), throng tiles, Region smoke/lights/haze, creature-drawn caravans and rafts, in the creature art style. people.md §7, villages.md §10, trade.md art brief.
- **M2 Muse: Close and Region painters** use C5 + C6 + M1 (GPU renderer at Close, Region particles, settlement card "≈ N folk"). people.md F3–F4.

### Phase 3: reasons to care
- **C7 Prosperity.** Table + hourly tick update, growth stages published in `/world`, 33 h half-life, Blight and siege effects. villages.md V4.
- **C8 Trade state + market.** Hourly `trade_states`, regional prices, buy/sell with the fixed rules. trade.md S2–S3. Economy gate.
- **C9 Village memory + requests.** On-device `village-memory.ts` (20 s real-visit rule, distinct days), `village_claims` + `POST /village/claim` with caps. reasons.md slices 2–3. Economy gate.
- **M3 Muse: village card.** Name, patron, greeting, familiarity, today's request, prosperity, market line, in plain words. Day 1 shows name + one line only; requests from day 2; favour after a tribe is chosen.

### Phase 4: depth
- **C10** village events (market day, patron's day, festivals crowding squares). **C11** escorts and clear the road (trade.md S4–S5). **C12** tribe favour with lazy weekly reset. **C13** walls (+≤5% Guard, battle version bump) and services (tavern quest, shrine Cleanse bonus, library Bond XP, guild hall). **C14** folk reactions (Blight refugees, onlookers at battles, weather). Matching Muse UI/art passes.

## Risks to watch
- Full-stage redraw at 12 fps is the top performance risk (people.md); C6/M2 must measure p50/p95, settle and heap against main and fall back to a separate canvas if needed.
- Shells inflation from requests and market (economy gate).
- The season switch of newly chartered sites from hashed to plain keys needs a dry run before touching real data.
- Hearth (home village) stores one den key on the profile: needs a privacy-policy line before it ships.
