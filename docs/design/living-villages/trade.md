# Trade routes and village economy (Living villages: trade)

Specialist design, 2027-01-01. Read against origin/main `c376d2a`. It builds on ADR-0034 (pulse), 0044 (roads, harbours, sea lanes), 0120 (bustle regions), 0145 (materials/forage), 0146 (crafting, open PR #156), 0151/0235 (Trader), 0155 (den yield), 0160 (biome control), 0119 (clans), 0161 (Renown), 0185 (herds/Chronicle), 0215 (Heart strikes), 0225 (site of the day), 0296 (sink proposals) and map-scale.md (settlements). Note: **ADR-0420 does not exist** on main or in open PRs. The Shells-sink evidence is ADR-0296 (with 0230), and this design uses it.

## 0. What it should look like

Pack trains of creatures plod along the painted highways between the 24 landmark cities. Barges cross the 7 sea lanes. The Reef sells pearls cheaply while the Highlands pay double for them. When the Blight creeps over a road, the caravans thin out and marauders appear; players clear the road or post creatures as escorts. Goods that reach a city make it grow. Clans that escort a road all week fly their banner on its caravans. All of it comes from the seed, the clock and one hourly state row of about 250 bytes, and no player's browsing is involved.

## 1. Ground truth this must respect

- `features.ts` (roads, harbours, lanes) lives in the **extension**, not in shared code. The server can't read road polylines today, so the route graph must be a shared, topology-level structure that the atlas *also* uses. Otherwise drawing and pricing would disagree.
- Roads are built as a per-continent MST over the 4 `LANDMARKS` plus the harbours, and `SEA_LANE_PAIRS` gives 7 lanes. That makes 14 port ends: swamp 2, bazaar 3, caverns 2, reef 2, jungle 3, highlands 2.
- Sites carry **only a biome** (the site table's classes 1–6 and `domains.json`). There is no sub-category, so a village's output = its biome's two materials, with the split decided by terrain (below).
- Materials are already one wallet (`profiles.materials`). Their base value is `MATERIAL_PRICES`: 3 for common, 5 for fine, 12 for Blightshard. Forage caps at 20 a day and 1 per site per day.
- The Blight grid is 64×40 cells of 4 tiles. That is the same grid as map cells (`MAP_CELL_TILES = 4`) and it is already in the pulse.
- Tests already budget the pulse size (herds worst case < 1.6 KB, `/world` ~1.2 KB).

## 2. Who makes what

**Village output (pure, seed-only, `shared/src/world/trade-goods.ts`)**
- Each land map cell (the `MAP_CELL_*` grid) gets `produce(cell) = {common, fine, ratio}` for its biome's two materials.
- The ratio comes from terrain sampled at the cell's 16 tiles with `sampleWorldTile`:
  - The coast share (beach/shallow tiles) pushes toward the "water" material: reed, silk, wire, pearl, amber, wool are *fine*, and coral/pearl are both reef.
  - The lake share pushes toward the fine material.
  - `hash2(cell)` adds ±15% jitter.
- Examples: a coastal Reef village makes mostly Pearl, an inland one Coral. A Highlands peak cell makes Slate, a meadow makes Wool.
- The settlement den card shows this as "Makes: Pearl, Coral · Sends to: Lorepeak" (Muse). It costs nothing: the data is seed-derived, and the art reads it.

**Goods families.** The economy trades **6 families** (one per biome: its 2 materials). It doesn't trade 12 separate goods. This halves the state, and the common/fine split is still priced 3 vs 5. Blightshard is not traded: it stays cleanse-only, to protect the purifier loop.

**Hub cities** = the 24 `LANDMARKS`. They are already curated, have names and grand lairs, and are privacy-safe as a Trader `at=` location (the ADR-0151 pattern). **Ports** = the 14 sea-lane ends.

## 3. The route graph, deterministic (`shared/src/world/trade-graph.ts`)

```ts
type NodeId = `hub:${string}` | `port:${BiomeId}:${BiomeId}`;   // port:<own>:<toward>
interface TradeNode { id: NodeId; biome: BiomeId; x: number; y: number }
interface TradeLeg  { id: number; a: NodeId; b: NodeId; kind: "road" | "sea";
                      lengthTiles: number; cells: number[] }       // corridor cells, 1-cell buffer
interface TradeRoute { id: number; from: BiomeId; to: BiomeId; legs: number[]; name: string }
export const TRADE_GRAPH_VERSION = 1;
export function tradeGraph(seed = WORLD_SEED): { nodes; legs; routes }   // memoised per isolate
```
- **Move `coastToward` and `mst` from the atlas into shared.** `coastToward` only needs the continent field, which `sampleWorldTile` already provides. `features.ts` then imports them and tags each highway it builds with `legId`. One code path produces both the painted road and the server's leg, so they can't drift.
- **Legs:** the per-continent MST gives 32 road legs (the node counts 6, 7, 6, 6, 7, 6 give 5+6+5+5+6+5 edges), plus 7 sea legs, for **39 legs**.
- `lengthTiles` is the Euclidean length × 1.3, or the real polyline length if the atlas reports it (a test keeps the two within 25%).
- `cells` is the segment sampled every 0.5 tile and mapped through `cellOfPoint`, plus neighbours. It is computed once per isolate, in under 1 ms.
- **Routes:** for every ordered pair of biomes (30 pairs), take the fewest-legs path (ties by length, then by leg id), plus 6 domestic "home" routes. Names come from the biome syllables plus a goods word ("the Pearl Way", "Slate Road"), **never from a domain**.
- `routeLegs` is constant per seed, so the hourly tick sums along fixed index arrays.

## 4. Hourly state (server-authoritative, tiny, TS-only)

Follow the bustle-regions precedent (ADR-0120): the state lives in its **own table and rides `GET /world`**. It does *not* go inside `world_tick` plpgsql, so there is no SQL port and no parity suite, and the Worker computes it in TypeScript.

```sql
-- migration N: trade_states + trade_tallies
create table trade_states (hour bigint primary key, state jsonb not null check (octet_length(state::text) <= 1024), created_at timestamptz default now());
create table trade_tallies (hour bigint, scope smallint, kind smallint, n int not null default 0,
                            primary key (hour, scope, kind));   -- scope = leg id | 100+biome*8+family | 200+hub
-- RLS on, service_role only; both pruned after 48 h by the existing activity_cleanup step.
```
`TradeState` (hex-encoded bytes, with strict `parseTradeState` that drops junk the way `parsePulse` does):

| field | bytes | meaning |
|---|---|---|
| `safety` | 39 | per leg, 0–255 |
| `supply` | 30 | per (biome, foreign family), 0–255 |
| `prosper` | 24 | per hub, 0–255 |
| `charter` | ≤39×2 | optional: leg → clan short id, only for chartered legs |

That comes to **~93 bytes, about 230 bytes of JSON**. `/world` grows to under 1.5 KB, and the budget test moves from 1.2 to 1.6 KB.

**`tradeTick(prev, inputs) → next`** lives in `shared/src/world/trade.ts`. It is pure integer maths: the formulas are multiplied through and rounded half up, as `abundance.ts` does.

```
Production   Pr_g  = clamp(bustle_g·3/4 + min(64, 4·F_g), 0, 255)
               bustle_g = today's region byte (the NPC baseline: the world trades with 0 players)
               F_g = player forages of family g in the last hour (tally)
Leg target   T_l   = 255 − 96·[any corridor cell Blighted] − 64·[a Heart within 2 cells]
                     − 48·[beset, unanswered]  + min(96, 8·E_l) + min(64, 16·C_l)
               E_l = escort strength units on the leg (§5.2), C_l = road clears this hour (§5.3)
Safety       S'_l  = S_l + round((T_l − S_l)/2)
Path factor  P_r   = Π_{l∈r} S_l/255 · 0.9^(hops−1)          (basis points)
Supply       target_{b,g} = Pr_g · P_{route(g→b)} + min(64, 4·D_{b,g})
               D = units delivered into biome b of family g (§5.1)
             U'_{b,g} = U + round((target − U)/4)              (goods take hours to respond)
Price mult   m_{b,g} = clamp(2.5 − 1.7·U/255, 0.8, 2.5);  m_{b,b} = 0.8 (cheapest at home)
Prosperity   H'_h  = H − ceil(H/24) + min(32, 2·deliveries_to_hub_h)
Leg flow     (derived, not stored) flow_l = Σ_{r∋l} U_{r}·S_l/255, normalised → caravans
```
- **Cron:** add a `trade_tick` step to the existing hourly `decay` cron, right after `world_tick`. It needs no new slot. It reads:
  - the new pulse's Blight grid and hearts,
  - the bustle regions (one RPC, already cached),
  - one `select scope, kind, n from trade_tallies where hour = prev`,
  - one escort aggregate (§5.2).
  
  Then it computes and does one insert.
- If the step fails, `GET /world` serves the newest state up to 3 h old. After that it serves `defaultTradeState` (everything 128 and safe), and the Worker refuses market sales with `market_closed` until the next tick.
- The Worker keeps the latest state in isolate memory, like the pulse. Prices are checked against the state hour the client quotes (current or previous, within a 2-minute grace), as catch verification does.

## 5. What players do

### 5.1 Market at the Trader: buy and deliver (slice 3)
This adopts ADR-0296's recommended **endless sink** and gives regional prices a purpose.
- **Buy** a material (Trader sink): `price = ceil(base × m × 4)`. That is 10–30 Shells for common goods and 16–50 for fine ones. Reef pearls are cheap in the Reef and dear in the Highlands. There is no per-player cap, because it's a sink. There is a 20-per-material per-4-hour buy limit (the RuneScape rule), because buys also add a little supply.
- **Deliver/sell** a material to a hub city market: `pay = floor(base × m × 0.5)`, which is 1–6 Shells.
  - Cap: **12 units per player per UTC day** (warden tribe +2, charter clan +4; §5.4).
  - Each delivery adds to `D_{b,g}` and to its hub's prosperity.
  - Where to deliver: a player may pick **any hub** from the panel or Hub. The hub is curated data and names nothing about browsing. Standing on that landmark (the curated `at=`, like the Bazaar discount) doubles the prosperity credit. That gives players a reason to visit a real site.
- **Invariant (test):** for every material and every legal multiplier, `max sell ≤ floor(5·2.5·0.5)+2 = 8 < min buy = ceil(3·0.8·4) = 10`. Buying and then selling always loses Shells, whatever the prices do.
- **SQL** `market_trade(user, request_id, kind, material, qty, hub, unit_price, state_hour, now)` extends the `trade_buy` pattern:
  - it takes the profile row lock `for update`, is idempotent on `(user, request_id)`, and never lets Shells or materials go negative;
  - the daily cap is a counter in `profiles.market_day jsonb {day, sold}` (no new table);
  - it does one `trade_tallies` upsert and writes the `trades` row.
- **Slippage guard:** the client sends the unit price it saw. The Worker recomputes it and answers `price_changed` (409, with the new price) if the real price is worse. A batch body `{lines:[{material, qty}]}` keeps it to one request per visit.

### 5.2 Escort a caravan (slice 4)
- `POST /escort {creatureId, legId}` posts a healthy, non-guarding creature for **4 h**. It stores `creatures.status='escort', escort_leg, escort_until` in columns (the `tend` pattern, no log table). The limit is 1 escort per player, rising to 2 at player level 10. The account must be at least 3 days old (the clan rule).
- Strength units = `1 + tier(creature level)` (1–4). Warden-tribe escorts count ×1.25.
- The hourly tick reads `select escort_leg, tribe, clan_id, sum(units) … where status='escort' and escort_until > now group by 1,2,3`, which is at most 39 × (tribes + clans) rows, using a partial index on `status='escort'`.
- **Pay happens on the tick, never on a claim.** When a post ends, the owner gets guard-equivalent XP (12), Renown (the guard amount, under the 60/day cap), and **1 unit of the leg's destination family** ("a share of the cargo"). At most 6 units a day per player, against a forage cap of 20.
- A beset leg (§5.3) gives each escort a 15% KO risk per hour, unless the leg was cleared that hour. This is a KO, never a loss (rule 1), and it makes "clear the road" matter.

### 5.3 Blight: raid and protect (slice 5)
- A leg is **beset** when any corridor cell is Blighted at the tick. That hour's pulse seed plus the leg id seeds a **marauder band**: a Blight-typed v2 team, the same for everyone that hour, the way Heart strikes are (ADR-0215).
- **Clear the road:** from the Hub, no site needed. It costs 2 energy and is a v2 battle, replayed from the seed and not stored. A win gives +1 road clear to the leg's tally, 1 Blightshard (the existing `grant_material`, so there is still no other shard source) and Renown. The cap is 3 per player per day, in `profiles.market_day.clears`.
- **Unanswered beset legs drop to near zero safety.** Supply downstream falls, and prices in the cut-off biome climb toward 2.5×. The Blight now has an economic shadow that players can see, one that every tribe benefits from lifting.
- **"Raid" is PvE only.** Player goods are never stolen (living-world §3.5: every transfer is consensual). Competition between players happens through charters (§5.4).

### 5.4 Tribe and clan control (slice 6)
- **Warden tribe of a leg:** the ADR-0160 controller of the leg's biome. A sea leg has one only when both ends share a controller. Perks: escorts count ×1.25, +2 daily sell cap, and the warden colour on that leg's caravans. It reuses the weekly control and adds no new tally.
- **Clan charter:**
  - Each hour the tick upserts `leg_charter_points(week, leg, clan_id, points += units)` from the escort aggregate.
  - At the Sunday control tally (the existing daily `season` step on Sunday), the top clan per leg charters it for the next week. At least 24 points are required. Ties go to the first to reach the total.
  - Perks: the clan banner on that leg's caravans (Muse), +4 sell cap at the leg's two hubs, a Chronicle line ("Clan Emberwake chartered the Pearl Way"), and Renown.
  - **No Shells tolls**, so no new faucet.
- **Hub prosperity tiers** (H ≥ 64/128/192/240 gives tiers 1–4): market stalls and then a settlement-class bump in art, −5% per tier on the *material buy price* at that hub (at most −20%, still above the sell ceiling), and Chronicle lines "Grand Souk grew into a trade city". Prosperity decays about 4% an hour, so it needs a steady supply.

### 5.5 Feeds into other systems
- Quests: `trade.deliver`, `trade.escort` and `trade.clear` tags (the ADR-0256 prefix).
- Site of the day: a featured hub's market credits prosperity ×2.
- Herds: a herd crossing a biome raises that biome's production +16.
- Events: Gold Rain in the Bazaar halves the 4× buy factor to 3× for the Bazaar family (living-world §2 already promises "trade tax halved").
- The settlement den card gets "Makes / Sends to".

## 6. Caravans and ships on the map (client, seed + time, zero server state)

`shared/src/world/caravans.ts` (pure):
```ts
caravansOnLeg(leg, flowByte, daySeed, tMs): { u: number; dir: 1|-1; kind: "pack"|"barge"; cargo: FamilyId; banner?: ClanShortId }[]
```
- **Count** = `flowByte >> 6`: 0–3 per leg (at most 117 worldwide, typically 30–50).
- Caravan i's **phase** = `hash(daySeed, leg, i)`. Travel time is `lengthTiles × 40 s` (a 30-tile road takes 20 minutes). `u = frac(tMs/travel + phase)`, and the direction alternates with i.
- Positions are continuous across the hour turn, because they come from the day seed. When the count changes, a caravan spawns or ends at a city gate, which reads as arrival or departure.
- Cargo is the route family with the most supply on the leg. It picks the sprite: a slate cart, a pearl barge.
- **Rendering (Muse draws, code supplies positions):**
  - Arc-length tables per leg, from the atlas polyline and the lane's quadratic curve: 39 × 64 samples, about 20 KB, built once in the atlas worker.
  - The sprites use the existing `keyed-pool.ts`. They are culled to the viewport, drawn only at Region and Close zoom, and capped at 48 instanced.
  - They update at **4 fps while the Hub is visible and the camera is still**, and not at all while it is hidden. The renderer stays ticker-off between updates.
  - With Reduce motion, caravans are static markers at `u = 0.5`.
- **World zoom:** no sprites. 39 flow lines whose thickness and brightness follow flow, with beset legs dashed purple. They redraw once an hour as a separate Graphics container, with no chunk repaint.
- **Art direction for Muse:** caravans are *creatures*, drawn with the creature sprite rules: an ibex pack train in the Highlands, a puffer-towed raft in the Reef, a howler litter in the Jungle, a brass beetle wagon in the Bazaar, a newt punt in the Swamp, a crystal mole cart in the Caverns. Plus 16-pixel cargo crates and a banner pennant. One style, no asset packs.
- **Perf guard:** an atlas playtest harness check (ADR-0075) that caravans add < 0.5 ms median frame time and no heap growth over 10 minutes.

## 7. Exploit resistance (checklist)

- Every price, payout and cap is computed on the Worker from the stored state and the shared constants, then clamped again in SQL. The client only sends intents plus the price it saw.
- **No profitable loop:** sell ceiling < buy floor (tested). Sells are capped at 12 (+6) a day. Escort cargo is capped at 6 a day and paid by the tick. Clears are capped at 3 and pay only the existing shard.
- **Supply manipulation is bounded:** player terms are capped (`min(64, …)`) inside every target, and smoothing (÷2, ÷4) means a burst moves prices a few steps, not to the clamp.
- **Alts:** 3-day age gate for escort, charters and sells. Sells need materials already in inventory, which only come from capped faucets. Risk: if clan material gifting lands (audit #13), tag gifted units as not sellable, or count them against the *sender's* sell cap.
- **Idempotency:** each request id is `(user, request_id)` unique, and refusals store nothing (the ADR-0151/0235 pattern). The profile row lock serialises purchases against the daily counter.
- **Privacy (ADR-0043):** hubs are curated, `at=` only accepts curated landmark keys, and all aggregates are per leg, biome or hub. Forage tallies increment per biome inside `forage_material`; the den key is never stored in a tally. Nothing is logged with a domain.

## 8. Cost on free tiers

Assumptions: peak hour has 25% of daily players active. Per player per day: 1 market batch (sell), 0.5 buys, 1 escort post, 1 clear, plus the forage calls that already exist.

| per hour (peak) | 100 players | 10,000 players |
|---|---|---|
| Tick: reads | 4 queries | 4 queries (aggregates stay at ≤ a few hundred rows) |
| Tick: writes | 1 state row + ≤39 charter upserts | 1 + ≤ ~600 charter upserts |
| `trade_tallies` upserts (forage, sell, clear; piggybacked in the action RPC) | ~15 | ~1,500 |
| Market / escort / clear RPCs (each also updates the profile and a `trades` row) | ~10 requests, ~25 writes | ~1,000 requests, ~2,500 writes |
| **Total Postgres writes** | **~80/h** | **~4,600/h (~1.3/s)** |
| Extra rows kept | states 48 + tallies ≤ 48×~150 + charters ≤ 40/week; `trades` +~60/day | tallies ≤ 7k, charters ≤ 5k/week, `trades` +~60k/day (prune at 30 d: ~1.8M rows ≈ 180 MB, so **prune at 7 d, ≈ 40 MB**) |
| Worker requests | +~250/day | +~25k/day (batched) |
| KV writes | 0 | 0 |
| `/world` bytes | +~230 B per hourly cached fetch | same, served from the HTTP cache |

- 10k daily players already exceed Workers Free (100k requests a day) because of the base game. Trade adds about 2.5 requests per player per day. That is why buying and selling are one batch and prices ride `/world`.
- Supabase stays far below 500 MB if `trades` is pruned to 7 days. The existing table needs that prune anyway.

## 9. Files touched

- **shared:** `world/trade-graph.ts`, `world/trade.ts` (tick, prices, parse/encode), `world/trade-goods.ts`, `world/caravans.ts`, `world/index.ts`, `materials.ts` (family helpers), `trader.ts` (market goods via `traderGoods(extra)`), `quests.ts` (tags).
- **server:** `trade.ts` (tick step, `/market`, `/escort`, `/road/clear`), `scheduled.ts` (step after `world_tick`), `world.ts` (`trade` in `/world`), `repository.ts`, `supabase-repository.ts`, test helpers mirror.
- **supabase:** one migration per slice (`trade_states`/`trade_tallies`; `market_trade` plus `profiles.market_day`; escort columns and partial index; `leg_charter_points` plus the charter in the Sunday tally).
- **extension (code):**
  - `api.ts`, `world.ts` (cache `trade`);
  - atlas: `features.ts` imports the shared `coastToward`/`mst` and tags `legId`, bumps `FEATURES_VERSION`, and builds arc-length tables in `worker.ts`;
  - pure view models `market.ts` and `trade-lines.ts`.
- **Muse (art/UI):**
  - caravan and barge sprites, cargo crates and pennants, flow lines;
  - market section on the Trader card, escort picker, beset-road marker;
  - prosperity stalls and tiers, charter banners;
  - "Makes / Sends to" on the den card.

## 10. Phased slices (PR-sized)

**S1: Visible trade, zero server cost.** Shared `trade-graph.ts` plus the `coastToward`/`mst` move, and `caravans.ts`. Flow comes from the existing bustle regions and the pulse Blight grid only (client-side `provisionalFlow`), and Muse draws the caravans.
*Acceptance:*
- The graph has 39 legs, 24 hubs and 14 ports for `WORLD_SEED`, and is identical across runs.
- Atlas harbours equal the shared harbours, and every highway carries a valid `legId`.
- Caravan positions are continuous across an hour turn (max jump < 1 tile).
- A Blighted corridor leg shows 0–1 caravans.
- The playtest harness shows < 0.5 ms frame cost and no heap growth.
- No new network request (e2e request count unchanged).

**S2: The hourly trade state.** Migration for `trade_states`/`trade_tallies`, `tradeTick`, the cron step, `trade` in `/world`, forage tallies added inside `forage_material`. The Trader card shows regional price lines (text).
*Acceptance:*
- Tick determinism (same inputs give the same bytes), and an idle world converges to the bustle baseline.
- A Blighted leg drops downstream supply and raises that biome's multiplier within 3 ticks.
- Encoded state is ≤ 300 bytes, and the `/world` budget test stays ≤ 1.6 KB.
- The cron is idempotent per hour, and the stale (>3 h) fallback works.
- The tallies contain no den key (privacy test).

**S3: Market (the meaningful part).** `market_trade`, `POST /market` (batch buy and sell, slippage guard), the daily cap, deliveries feeding supply and prosperity, and the sim proposal updated to the real prices.
*Acceptance:*
- The invariant test: sell ceiling < buy floor for every material and multiplier.
- The 13th sale in a day is refused with nothing taken.
- A replayed request id makes no second charge.
- `price_changed` when the state moved.
- The ADR-0230 simulator: with the market, every lifestyle's day-84 hoard is ≤ 200 Shells and no lifestyle's net Shells rise faster than without the market.

**S4: Escort.** Escort columns and index, `POST /escort`, the tick aggregate feeding safety, payout at the end of the post, and the beset KO risk.
*Acceptance:*
- A guarding, KO'd or second escort is refused.
- 4 h later the tick pays exactly once (XP, Renown ≤ cap, 1 cargo unit).
- Escorts raise leg safety by the formula.
- A 2-day-old account is refused.

**S5: Clear the road.** Marauder bands seeded by pulse plus leg, `POST /road/clear`, the shard grant, the cap of 3 a day, and Chronicle lines for beset and cleared roads.
*Acceptance:*
- The band is identical for two players in the same hour and differs the next hour.
- A win adds 1 clear and 1 shard.
- The 4th clear in a day is refused.
- No clear on a leg that isn't beset.

**S6: Charters and prosperity.** `leg_charter_points`, the Sunday charter step, warden perks, prosperity tiers and discounts, and the Chronicle.
*Acceptance:*
- The top clan with 24 or more points charters a leg once per week (idempotent).
- Ties resolve deterministically.
- The prosperity discount never brings the buy price below the sell ceiling.
- Warden and charter sell-cap bonuses apply only at the right hubs.

**Minimum first slice that makes trade visible *and* meaningful: S1 + S2 + S3.** S1 alone is free and shows a moving economy (from real traffic and the Blight). S2 makes it a real shared state. S3 gives players a reason to care: regional prices, an endless Shells sink (ADR-0296's recommendation) and deliveries that visibly grow cities. Escort, clears and charters then build on the same state.

## 11. Risks and open calls

- **Moving `coastToward` changes the harbours** if the shared version differs at all. Keep the algorithm byte-identical, test it against the current atlas output, and bump `FEATURES_VERSION` (which costs a one-time repaint of cached chunks).
- **The corridor cells approximate the road polyline.** The 1-cell buffer covers curvature; S1 measures the worst road to check.
- **Economy tuning** (the 4× buy and 0.5× sell factors, the caps) is data in `TRADE` constants, validated by the simulator before S3 merges. It's the Trader owner's call (WILA-6).
- **Product call for Mikey:** no PvP theft of caravans (I recommend keeping to rule 1 plus consent). If he wants tribe-versus-tribe raiding, do it as an escort-strength contest that lowers a rival's charter points, never as goods taken.
- **Alt and gifting interaction:** see §7.
- **Numbering:** PR #156 (crafting) is still open. Market goods must not collide with the lure skus planned in `traderGoods(extra)`, so use the sku prefix `mat:<id>`.
