# Villages from sites: every site is a place, and bigger sites are bigger places

Specialist design for "Living villages" (Hark, 2027-01-01). Repo read at `origin/main` c376d2a. This builds on `docs/design/map-scale.md` (settlement classes, the Village zoom level, wards, MS1 `shared/src/map-scale.ts`), `bustle.md` (ADR-0120, the `/sites` top-10k tier table in `extension/public/bustle-sites.txt`), `site-sorting.md` (ADR-0130/0135, `data/site-categories.json`), `titans.md` (Capitals) and `living-world.md` (the Pulse). It does not replace any of them. Trade routes, agents ("people going about their lives") and weather/lights (PR #99) belong to sibling topics. This doc only gives them hooks.

## 0. The idea in five lines
1. **A Charter** is a public, seasonal list of about 7k well-known sites: the curated 1,084 plus the non-sensitive top 10k from Tranco. Only chartered sites become real villages, because only they have public keys and public positions. Every other site stays a **hamlet**, so the long tail never leaks anything.
2. **Tier** (hamlet → village → town → city → capital) comes from the site's public rank, frozen once a season with hysteresis. **Category** picks the signature buildings.
3. **`villageSpec()`** is one pure, deterministic function in `shared/`. It turns (key, biome, tier, category, stage, geography) into a `VillageSpec` with plot, roads, districts, lots and features. It runs in the atlas worker, and the server runs it only to check services.
4. **Population** is a displayed statistic from public rank × bustle × biome clock. Hundreds of thousands live on the top ~20 sites. Only a small, capped number of agents is ever drawn.
5. **Prosperity** is a small server-side number per chartered village, updated by `world_tick()` from aggregate player actions. It reveals pre-ordered lots (growth) and feeds services: market prices, tavern errands, walls that count in den battles, shrines that count against the Blight.

## 1. Privacy model (ADR-0043)
- **Why a Charter.** Today a wild site's den key is `wilds:HMAC(pepper, domain)`. Nobody can map a wild den to its domain, so a rank-based tier on a wild den would be a fingerprint: a "tier-7 jungle den" is youtube. So **tier, category, population and prosperity exist only for chartered sites.** Chartered sites use their plain registrable domain as the den key, exactly like curated sites today (ADR-0027). Every rank in the Charter is ≤ 10k, which means millions of visitors, the same k-anonymity we already accept for curated sites.
- **Wild sites are always hamlets.** Their VillageSpec input is `{tier: 0, category: "none"}` whatever their real rank. A crowd of wild dens still grows into a settlement through map-scale's cell classes (hamlet → city by held-den count), so wild land fills up with its own organic towns.
- **Fetching.** The Charter is fetched from **one fixed URL** (`/charter`, no query) at most weekly, and a copy is bundled in each release, the same pattern as `/sites`. Tier, population and services for the current tab are looked up **on the device**. Village interiors load through map-scale's `/map/v1/village/<cell>/<ward>/<ver>`, which reveals only the part of the map being looked at. The Hub never auto-centres on the current tab (map-scale 2.6).
- **Server.** Services are checked only on actions the player already sends (catch, forage, guard, challenge, cleanse, trade), which already carry the den key. Prosperity is aggregated per chartered den key. Nothing new is logged per player.
- **Exclusions.** No `sensitive` or `infra` class, and only site-table entries with high confidence or a curated biome. A takedown denylist (`data/charter-deny.json`) follows titans policy rule 9: removal takes effect within 24 h via a remote override.

## 2. Tier model

```ts
// shared/src/village/tier.ts
export type VillageTier = 0 | 1 | 2 | 3 | 4; // hamlet, village, town, city, capital
export const VILLAGE_TIER_NAMES = ["hamlet","village","town","city","capital"] as const;
```

| tier | who | rank rule (season median Tranco rank) | expected count* | Close footprint | Village plot |
|---|---|---|---|---|---|
| 0 hamlet | every uncharted site | none | unbounded | today's single lair | none (lair card) |
| 1 village | chartered, rank 1,001–10,000; curated floor | ≤ 10,000 or curated | ~5,500 | 2×2-tile composite | 12×8 tiles |
| 2 town | rank 101–1,000 | ≤ 1,000 | ~550 | 3×3 | 16×12 |
| 3 city | rank ≤ 100, not a capital | ≤ 100 | ~60 | 4×4 (one cell) | 24×16 |
| 4 capital | the 24 `LANDMARKS` / titans.md Capitals | curated | 24 | landmark grand lair + ring | 24×16 + citadel |

*After dropping sensitive, infra and duplicate-brand domains. Check with the builder's first run.

- **Rank source.** The weekly `site-table.yml` workflow already downloads Tranco. It also keeps a rolling 28-day median rank per top-10k domain, and later averages CrUX rank buckets (`1k/10k/…`) if the licence checks out. At each **season boundary** (4 weeks, `seasons.ts`) the builder seals `data/charter.bin` with tier = f(median rank).
- **Hysteresis.** A site is promoted when its median clears the band edge. It is demoted only when it falls 25% past the edge (rank > 1.25 × 1,000 to leave town, for example). The Charter is **append-only** within a year: a chartered site can drop to village but keeps its public key. Keys never flip back to wild.
- **Seats (one settlement per cell).** Map-scale gives each 4×4 cell one settlement anchor. A site's cell is that of `mapPositionFor(domain, biome)` (landmark spot or `placeDen`), so **nothing moves**. In each cell, the highest-tier chartered site (ties broken by rank, then `mapBits`) becomes the **seat**. Any other chartered site of tier ≥ 1 in that cell becomes a **quarter**: a named district inside the seat's village plot with its own signature building. Its den still has its own lot and card. The reef has only ~57 land cells, so its big social sites merge into bustling multi-quarter towns. That suits the biome and costs no extra land.
- **Cell class.** `settlementClass(cell) = max(crowdClass(heldDens), seatTier mapped to class)` (village→2, town→3, city/capital→4). This is one extra `max` in `settlementClassFor`'s caller. Players' held dens in a cell then become residents of the seat village: map-scale's ward lots are the village's residential lots (section 4.5).

## 3. Features: tier gives slots, category gives signatures

### 3.1 Sub-categories
`site-table.bin` stores only biome. The Charter stores one **sub-category byte** (`VillageCategory`, 24 values) mapped from Radar/UT1/Wikidata labels through a new `villageCategory` block in `data/site-categories.json`: news, weather, shopping, auctions, travel, realestate, vehicles, jobs, tech, dev, ai, security, files, social, chat, forum, blog, photo, video, music, gaming, sports, reference, education, science, none.

### 3.2 Slots per tier
| tier | civic (always, in order) | signature slots | extra at prosperity stages 2/3 |
|---|---|---|---|
| hamlet | well | 0 (lair only) | none |
| village | well, homes, tavern, notice board | 1 | +1 stall row, +1 home cluster |
| town | + market square, shrine, walls (palisade), gate, watchtower | 2 | +guild hall, +1 signature |
| city | + plaza, stone walls, 2 gates, guild hall, barracks | 3 | +2nd market, +docks upgrade |
| capital | + citadel (the landmark grand lair), titans.md civic role building | 4 | + festival grounds |

**Geography features** come from map features, not category. A seat cell touching a shore band or river (`features.ts`) gets **docks** (jetty → wharf → harbour by tier). A cell on a road gets a caravanserai at town or above. These are the anchors for the trade-routes topic.

### 3.3 Signature buildings by category (escalating by tier: village / town / city+)
| category | signature chain | service it carries (section 6) |
|---|---|---|
| news, weather | Crier's post / Printing house / Gazette tower (weather: weathervane / observatory) | rumours board: reads the Pulse's rumours and Chronicle |
| shopping, auctions | Stalls / Bazaar / Grand bazaar (auctions: haggler's ring) | market price modifier, daily specialty stock |
| travel, vehicles | Stables / Caravanserai / Waystation | route hub (trade routes), herd sightings |
| jobs, realestate | Hiring board / Surveyor's lodge / Guild exchange | extra tavern errand |
| tech, dev, ai | Tinker's shed / Workshop / Foundry (ai: automaton works) | training-tonic discount, future crafting |
| security, files | Watch post / Keep / Vault warehouse | +1 wall level |
| social, forum, chat, blog, photo | Moot green / Moot hall / Thousand Burrows (chat: pigeon loft; photo: gallery) | clan recruiting board, warband goal bonus |
| video, music | Puppet stage / Playhouse / Grand theatre (music: bandstand / drum hall) | festival stage (bustle festivals), bout replays |
| gaming, sports | Games pit / Arena / Colosseum | daily exhibition bout (no stakes), arena title |
| reference, education, science | Schoolhouse / Library / Great library (science: observatory) | scout bonus Bond XP, dex lore |
| none | Shrine grove | cleanse bonus |

Shrines are civic from town up, and every category can also roll one extra civic shrine from the seed.

## 4. `VillageSpec`: data shape, determinism, generator

### 4.1 Types (`shared/src/village/spec.ts`)
```ts
export const VILLAGE_GEN_VERSION = 1;

export interface VillageInput {
  key: string;                 // den key (plain domain for chartered; wild keys only ever tier 0)
  biome: BiomeId;
  tier: VillageTier;
  category: VillageCategory;
  stage: 0 | 1 | 2 | 3;        // prosperity stage (section 6.1)
  quarters: { key: string; category: VillageCategory }[]; // other chartered sites in the cell, rank order, ≤ 3
  geo: { gateSide: "n"|"e"|"s"|"w"; shoreSide?: "n"|"e"|"s"|"w"; river?: boolean; onRoad: boolean };
  worldSeed: string;
}

export type FeatureKind =
  | "well" | "home" | "tavern" | "notice" | "market" | "stalls" | "shrine" | "palisade" | "wall"
  | "gate" | "tower" | "guildhall" | "plaza" | "barracks" | "citadel" | "docks" | "caravanserai"
  | "signature";               // + `sig` names the chain step, e.g. "printing-house"

export interface VillageLot {
  id: number;                  // stable within spec
  x: number; y: number; w: number; h: number;   // plot tiles, integers
  district: number;
  use: "feature" | "home" | "den" | "yard";
  feature?: FeatureKind; sig?: string; level?: 0 | 1 | 2;
  facing: "n"|"e"|"s"|"w";     // door towards its street
  order: number;               // growth order: lot is present when order < visibleLots(stage)
}

export interface VillageSpec {
  v: typeof VILLAGE_GEN_VERSION;
  sig: string;                 // cache key: hash(key|tier|category|stage|quarters|geo|worldSeed|v)
  name: string;                // landmark/capital name, else biome-syllable name (never the domain)
  tier: VillageTier;
  plot: { w: number; h: number };
  roads: { pts: [number, number][]; width: 1 | 2 }[];   // tile-centre polylines
  districts: { id: number; kind: "core"|"market"|"signature"|"residential"|"docks"|"quarter";
               quarterKey?: string; seed: [number, number] }[];
  walls?: { pts: [number, number][]; gates: [number, number][]; towers: [number, number][] };
  lots: VillageLot[];          // all lots at max stage, sorted by order
  denLots: number[];           // lot ids usable as ward lots (residential, in order)
  services: ServiceId[];       // derived from features (section 6)
  agents: { close: number; plot: number };  // draw caps, see 5
}
```
A spec is about 2–5 KB as JSON. Nothing in it is random at runtime.

### 4.2 Determinism
- RNG is `mulberry32(hashString("village:v1:" + key + ":" + worldSeed))` from `noise.ts`/`rng.ts`. It uses integer tile maths only, with no floats in layout decisions, so the Worker and the device agree exactly.
- **Growth never reshuffles.** The generator always lays out the **max-stage** village, then gives every lot an `order`. `visibleLots(stage)` reveals a prefix of it: stage 0 = 55%, 1 = 70%, 2 = 85%, 3 = 100%. Civic and signature lots get low orders. Growth adds buildings. It never moves any.
- A pinned vector test covers 6 biomes × 5 tiers × 3 categories → `sig` plus lot hashes, so any drift fails CI, the same way creature genome vectors do.

### 4.3 Generator (`shared/src/village/layout.ts`), target ≤ 3 ms for a city
1. **Plot and gate.** The plot size comes from the tier. The gate goes on `geo.gateSide`, facing the nearest road from `features.ts` (map-scale's single gate trail meets it).
2. **Main street.** A seeded walk from the gate to the plot centre, 2–3 right-angle bends, 2 wide from town up. The **plaza/market** sits at its end (core district).
3. **Side streets.** Perpendicular branches every 4–6 tiles along the main street, 1 wide: village 2, town 4, city 6, capital 8. Each is clipped to the plot and to a 1-tile wall margin.
4. **Districts.** Seeded Voronoi over district seeds. Core at the centre. Market next to the plaza. The signature district sits on the longest side street. Docks go on `shoreSide`. Quarters get one seed each. Residential takes the rest.
5. **Lots.** Strip subdivision along each street's frontage into 2×2, 3×2 and 3×3 rectangles (a 2×2 minimum fits the lair kit at Close density). Features are placed first, by priority, into the largest lots of their district. Dens get residential lots (`denLots`) in street order. Homes fill the remainder, and leftovers become yards.
6. **Walls.** Town and up: an axis-aligned hull of the built lots, 1 tile out, with towers at corners and every 8 tiles and gates where streets cross. Palisade for town, stone for city and capital.
7. **Validate** with no overlaps, every lot touching a street, and every lot inside the plot. Then assign `order`: civic, signatures, den lots, homes by distance from the core.

### 4.4 Close view
`closeComposite(spec)` picks the 3–9 largest visible feature lots and projects them into the cell's fixed settlement slots (map-scale's kit slots). Close and Village therefore show the same buildings. Its cache signature is `spec.sig + tribeBanner`.

### 4.5 Joining map-scale wards
A ward page holds ≤ 48 dens, and `map-wards.ts` probes lots in key order. For a seat cell, the **ward lot space is `spec.denLots`**: ward w uses `denLots[w*48 … w*48+47]`, and overflow wards get a "suburb" plot (a residential-only spec with the same seed plus `:ward:w`). A cell without a chartered seat uses a crowd spec: `villageSpec({tier: crowdClass-1, category: "none", key: "cell:" + cellId})`.

### 4.6 Caching and budgets
- **Memory.** Spec LRU of 128 in the atlas worker. **IndexedDB**: painted Close composites and Village plots keyed by `sig`, inside the existing ≤ 20 MB map cache (`atlas/cache.ts`).
- **The Charter on the device.** About 7k lines of `domain biome cat tier rankBucket`: ~200 KB raw, ~65 KB gzipped, parsed once into a `Map` (~1.5 MB heap). The Hub builds a cell → seat index once per Charter version (~5 ms).
- **Budgets** (map-scale 2.7): Close composite ≤ 25 ms, Village plot first paint ≤ 150 ms on two cores, spec ≤ 3 ms. The playtest harness (ADR-0075) must show no regression in frame time, chunk settle or heap.

## 5. Population: a statistic, not a crowd

```ts
// shared/src/village/population.ts
residents(rank)   = round(2_000_000 / rank^0.75)   // rank 1 → 2.0M, 10 → 356k, 20 → 212k, 100 → 63k, 1k → 11k, 10k → 2k
hamletResidents   = 12 + (mapBits(key) % 40) + 6 · heldDensInCell   // 12–200
awake(t)          = residents · (0.85 + 0.3·bustle_r) · clockFactor(phase)   // night 0.55, dusk/dawn 0.8, day 1.0
festival          → awake × 1.15 (bustle festival flag)
```
- Capitals use their real rank. Curated sites outside the top 10k use rank 20,000 (about 1.2k residents).
- It is shown on the den card and the village header as "Population 412,300 · 71% awake". Region labels show the capital's figure, and the world total ("Wildweb: 38.2M souls") is the sum of the Charter, recomputed per Charter version.
- **Drawn agents** are a log-scaled budget handed to the agents topic: `close = min(capByTier, 2 + floor(log10(awake)·2))` with caps 3/6/12/20/32 for hamlet/village/town/city/capital. `plot` caps are 0/24/48/80/120, pooled and culled off-screen. Nothing simulates individuals. Everything else is aggregate.

## 6. Gameplay reasons: services, defences, growth

### 6.1 Prosperity (server-authoritative)
- **Table** `villages(key text primary key, prosperity int2 default 0, fort int2 default 0, updated_hour int4)`, chartered keys only, rows created lazily: ~7k rows, well under 1 MB.
- **Hourly, inside `world_tick()`**, no new cron and no KV:
  `P' = clamp(P + round(40·log1p(A_h)) + D_h − ceil(P/48) − 30·[blight ≥ 4] − 60·[besieged], 0, 1000)`
  - `A_h` is distinct-player actions at the key this hour (catch, forage, guard, cleanse, trade, quest claim), counted from the existing action logs.
  - `D_h` is donations (6.3).
  - The decay half-life is about 33 h, so a village needs steady play to stay golden.
- **Stages** at P ≥ 250 / 500 / 800 give stage 1/2/3 (down at 80%). Only **stage changes** are published. The key → stage list is added to the pulse JSON (`villages: [key, stage, fort][]`, changed entries only, ≤ 2 KB) and the Close-tile version bumps, so clients repaint only where a village grew.
- **Chronicle lines** (ADR-0185): "Inkfen grew into a thriving town", "Forkdeep's walls fell to the Blight".

### 6.2 Services (pure `servicesFor(spec, stage, pulse)`, checked by the Worker on the action)
| service | from | effect | cohesion link |
|---|---|---|---|
| Tavern errand | tavern (village+) | 1 extra daily quest template tagged `village:<feature>`, e.g. "Catch 2 natives in a town with a theatre". Claimed on the catch the player already made. Never "visit N sites". | quests → Shells/materials |
| Market prices | market/bazaar | Trader (ADR-0151) buy price × (1 − 0.03·tier − 0.02·stage), capped −15%, plus one **specialty material** per day from `hash(daySeed,key)`. Replaces the flat "10% off at curated Bazaar landmarks". | Shells sink, materials |
| Walls | palisade/wall/tower, `fort` | guard side gets **+fort% Guard, fort ≤ 5** in den battles (`BattleInput.fort`, with the ±10% cap shared with weather) | den battles ↔ donations |
| Shrine | shrine | Cleanse points × 1.25 in its cell | Blight |
| Library | library chain | Scout grants +20% Bond XP, once per day per village | bond |
| Guild hall | town+ | a clan may hold **one** hall: its banner on the plot and +10% warband goal progress from actions there. Taken by holding the seat den at week's end. | clans, den ownership |
| Stage/arena | theatre/arena | hosts bustle festivals: festival spawns ×1.2 in that village, plus replays of the week's top bout | bustle, battles |
| Docks/caravanserai | geography | endpoints for trade routes (sibling topic) | trade routes |
| Den yield | tier | chartered seat den's daily yield × (1 + 0.1·tier), run through `sim/economy.ts` (ADR-0230) before shipping | den yield |

### 6.3 Sinks: donations build the town
`POST /village/donate {key, item|shells}` needs a real visit, the same as forage, since the player is at the site and already sends the domain. Donated materials add `D = 5·qty` to prosperity. Shells add `fort` (10 Shells = 1 point, capped 5, decaying 1 point per 24 h), and only players of the seat den's holding tribe can raise `fort`. This is a real Shells and material sink with a visible result: walls go up on the plot (`fort` maps to wall art level). A daily cap of 50 Shells per player keeps whales from buying fortresses.

### 6.4 Why come back
- **Today:** the tavern errand, the market specialty, a festival at the stage.
- **This week:** push your tribe's village to golden, hold its guild hall, keep the walls up.
- **This season:** the Charter re-seal ("Newhaven was granted a town charter" in the Chronicle) and titans.md's Capital contest.

## 7. Code vs art
**Code crews (logic/data, no pixels):**
- `scripts/site-table/charter.ts` plus a step in `site-table.yml`: rolling median rank, sub-category mapping, denylist, season seal → `data/charter.bin`/`.txt`, embedded in the Worker like `site-table-data.ts`.
- `shared/src/village/{charter,tier,spec,layout,population,services}.ts` and tests.
- The wild → chartered key migration: at the season seal the Worker computes `HMAC(pepper, d)` for newly chartered `d` and renames those den rows and references in a batched SQL call. The domain is never logged.
- Migration: the `villages` table, the prosperity step in `world_tick()`, the pulse `villages` field, `BattleInput.fort` (BATTLE_VERSION bump), `/village/donate`, Trader and quest hooks, and Charter-aware `settlementClass`.

**Muse (art/UI):**
- A building kit per `FeatureKind` × biome × level, in the lair-kit style (attach-or-drop, `sketch.ts` rules, one palette family with the creatures).
- The `closeComposite` painter, the Village plot painter (streets, lots, walls, docks) and wall levels.
- The village header/den-card panel (name, tier, population, services, prosperity bar, donate) and Region tier icons.

The interface between them is `VillageSpec`. The art never decides layout, and the code never draws.

## 8. Risks
- **Land and overdraw.** Seats are capped at one per cell, so composites can't exceed ~900 in the world. The K ≤ 9 lair rule still holds because seat buildings replace lair slots.
- **Charter key migration** is a one-time data move per season. It needs a dry run in PGlite and idempotent renames. If it fails, the site stays wild that season.
- **Rank data licences.** Tranco is CC BY-SA and Radar CC BY-NC, already credited (bustle.md). CrUX only after a licence check.
- **Economy.** Market and yield bonuses must pass the ADR-0230 simulator bands. The `fort` cap plus the shared ±10% cap keep battles fair.
- **Brand policy.** Village names are fantasy names (landmark names for capitals). Signature buildings describe the category, never the company (titans-brand-policy.md).
- **Stale tiers.** Tiers are seasonal by design. A site going viral shows up as a bustle festival, not a tier jump.

## 9. Phased slices (PR-sized)
1. **V1 Charter data** (code). Builder step, `charter.txt` (about 7k rows), bundled copy plus the fixed `/charter` route, the on-device loader (weekly TTL), `charter.ts` lookup.
   *Accept:* no sensitive/infra domain in the Charter; the 24 landmarks are tier 4; every curated site is tier ≥ 1; loader tests prove no query or domain in the fetch and no fetch on tab events; gzipped size ≤ 80 KB.
2. **V2 Tier, seats, population** (code). `tier.ts` with hysteresis, the cell → seat/quarters index, `population.ts`, settlement class = max(crowd, seat).
   *Accept:* pinned seat vectors; tier and population of a wild key are always hamlet; `residents(20) ≥ 200k`; index build ≤ 10 ms for 7k sites.
3. **V3 VillageSpec generator** (code). `spec.ts` and `layout.ts`, growth order, ward ↔ `denLots` mapping.
   *Accept:* pinned sig vectors for 90 combinations; property tests (no overlaps, every lot on a street, inside the plot, walls closed with ≥ 1 gate); stage n+1 ⊇ stage n; city ≤ 3 ms p95 in the worker.
4. **V4 Art** (Muse). Building kit, Close composite, Village plot painter, den-card village panel.
   *Accept:* playtest screenshots at all 5 tiers × 6 biomes; no floating parts; near-duplicate rate < 2%; frame time, settle and heap within ADR-0075 baselines; composite ≤ 25 ms, plot ≤ 150 ms.
5. **V5 Prosperity and services** (code). `villages` table migration, the `world_tick` step, pulse field, Trader price and specialty, tavern errand, shrine, library.
   *Accept:* PGlite parity for the `P'` formula; prosperity decays to 0 with no play; stage changes bump only their Close tile's version; the economy sim stays in band; no per-action KV writes.
6. **V6 Walls, guild halls, donations and the season seal** (code). `BattleInput.fort`, `/village/donate`, guild hall hold, Charter re-seal with the key migration and Chronicle lines.
   *Accept:* battle vectors updated under the BATTLE_VERSION bump; `fort` ≤ 5 and decays; donation caps enforced; migration dry run renames exactly the newly chartered rows and is idempotent.

ADR and migration numbers: to be assigned by the lead from the next free block. The latest migration on main is 0084.
