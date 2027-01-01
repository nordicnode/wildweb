# People going about their lives: population simulation and renderer

Hark, 2027-01-01. Design only. Read on origin/main `c376d2a`, plus open PR #99 (`feat/alive-layer`, ADR-0073 living-world layer). Builds on: biome clock (`shared/src/world/clock.ts`, ADR-0034), bustle (ADR-0120, `shared/src/world/bustle.ts`), map scale and settlement classes (ADR-0132, `shared/src/map-scale.ts`), map flags (contested/flipped), weather and events (ADR-0122), the Blight grid (living-world.md §1.5).

**The one idea:** nobody is stored. A settlement has a **population number** (a pure function of public data), split into **activity pools** by role and schedule curve (a pure function of the clock). Only the walkers the camera can see get drawn, and each one's position is `f(seed, t)`: no per-agent state, nothing synced, and every player sees the same person on the same path at the same moment.

---

## 1. What exists today (measured by reading the code)

| Thing | Where | Number that bounds us |
|---|---|---|
| LODs | `atlas/lod.ts` | World < 12 px/tile, Region 12–50 (8 art px/tile), Close ≥ 50 (40 art px/tile), max 160. Close at 1920×1080 shows 836 tiles at zoom 50, 324 at 80 and 84 at 160 |
| Render loop | `atlas-view.ts` | `app.ticker.stop()`: **render on demand** via `requestRender()` → rAF → `app.render()`. Anything that animates has to ask for frames, and every ask redraws the whole stage |
| Worker pool | `atlas/pool.ts`, `worker.ts` | 2–3 workers (`hardwareConcurrency − 1`, clamped). FIFO queue with a `wanted()` prune and an `urgent` unshift. Results come back as transferred `ImageBitmap`s |
| Keyed reuse | `atlas/keyed-pool.ts` | Markers are kept by key across rebuilds, so nothing blanks for a frame |
| Paint budget | map-scale.md §3 | Close chunk ≤ 40 ms median / ≤ 120 ms p95 on a 2-core box. Settlement composite ≤ 25 ms |
| Perf gate | AGENTS.md §Quality, `extension/playtest/` | p50/p95 frame time when panning and zooming, chunk settle per level, heap growth over 3 zoom cycles, all against main, no regressions. Headless is software-rendered, so only same-machine deltas count (MS1 baseline on the load box was p50 116.7 / p95 133.4 ms with heap growth 157 KB) |
| Villagers (PR #99) | `atlas/ambient.ts` | A 2D canvas over Pixi on one ~8 fps `AmbientLoop` that sleeps 60 s after input and is off for reduced motion or hidden tabs. `MAX_FOLK = 12` per view, 5×8 art-px folk drawn as `fillRect`s. A heavy Close frame took ~2.2 ms in node for ~3,000 rects |

**Conclusion.** PR #99 gets the art and the determinism right, but `fillRect` folk on a 2D canvas stop scaling at roughly 100–200 figures. To show crowds we move walkers onto the GPU, into one Pixi v8 `ParticleContainer` with a single baked atlas texture, and keep PR #99's loop, seeding and activity vocabulary (walk, carry, fish, chat, sit, stall). **PR #99 should merge first.** This work then replaces its `villagers()` draw path.

---

## 2. The aggregate model (pure, `shared/src/world/folk.ts`)

### 2.1 Population per settlement (public inputs only, ADR-0043 safe)

```ts
type FolkInput = {
  cell: number;                     // 0..2559 (64×40 map cells)
  biome: BiomeId;
  dens: number;                     // held dens in the cell (map files, public)
  landmarkTier?: BustleSiteTier;    // curated landmark only: tier from the bundled sites table
  regionBustle: number;             // 0..1, GET /world bustle byte
  blight: number;                   // 0..7, pulse Blight grid at the cell
  blightPrev?: number;              // previous pulse, when cached on the device
  flags: number;                    // MAP_FLAG_CONTESTED | MAP_FLAG_FLIPPED
  festival: boolean;                // bustle festival flag | active festival event | site of the day
  weather: WeatherId; phase: PhaseId; dayT: number; // 0..1 through the 6-h web day
};
```

**Base population `P0`:**
- Curated landmark: `P0 = 2000 · 2.2^tier`. Tier 7 is about **498k** (the google/youtube scale), tier 4 about 47k, tier 0 about 2k.
- Any other settlement: `P0 = 120 · max(1, dens)^0.9`. For reference, a 13-den village is about 1.2k, a 400-den city about 26k, and a 3,000-den city in a 1M-den world about 163k.
- Both are then scaled by `(0.5 + bustle)`.

**Effective population:** `P = P0 · (1 − flee(blight))`, where `flee(I) = clamp((I − 2) / 5, 0, 0.9)`. At I ≥ 7 only 10% stay: guards and the stubborn.

The total is shown on the settlement card as "≈ 243,118 folk" (it is the exact function value, rounded for display). It is the one place the player reads "hundreds of thousands" literally.

No domain, no player data. A wild den's settlement never learns which site it is. Only curated landmarks, which are public, use the tier table.

### 2.2 Roles and schedule curves

Eight logic roles. Muse names and dresses them per biome.

| role | swamp | bazaar | caverns | reef | jungle | highlands |
|---|---|---|---|---|---|---|
| farm | .22 | .10 | .08 | .10 | .25 | .20 |
| trade | .10 | .30 | .12 | .15 | .10 | .08 |
| guard | .08 | .08 | .10 | .08 | .08 | .10 |
| lore (scholar) | .06 | .04 | .20 | .06 | .05 | .22 |
| fish | .18 | .04 | .04 | .28 | .12 | .04 |
| craft | .10 | .18 | .26 | .10 | .10 | .12 |
| tend (herder) | .14 | .06 | .06 | .08 | .16 | .16 |
| young/old | .12 | .20 | .14 | .15 | .14 | .08 |

Nine activity places: `home` (indoors), `field`, `market`, `gate`, `shore`, `workshop`, `square`, `road` (commuting), `lore` (library/shrine).

`SCHED[role]` is a 24-slot table per web day (one slot = 15 real minutes) giving each activity's share. The shares in each slot sum to 1, and values are linearly interpolated between slots with `dayT`. Example for farm:

| web-day phase | field | road | home | square |
|---|---|---|---|---|
| dawn | .35 | .30 | .30 | .05 |
| day | .70 | .10 | .10 | .10 |
| dusk | .20 | .40 | .20 | .20 |
| night | .00 | .02 | .98 | .00 |

- Guards invert this: the night shift puts .6 on `gate`, carrying torches.
- Traders peak on `market` in the day. At dusk, with bustle ≥ 0.75, they hold a night market.

**Activity counts:** `N[a] = P · Σ_r mix[b][r] · SCHED[r](dayT)[a] · M[a]`, renormalised so `Σ N = P`. That is 8 roles × 9 activities, about 72 multiply-adds per settlement, so all 2,560 cells take under 0.2 ms. It is recomputed on each hour, pulse, weather or flag change, and every 15 s of `dayT`. Never per frame.

### 2.3 Reactions to game state (the `M[a]` modifiers and the streams)

| Trigger (source) | Effect |
|---|---|
| Night (clock) | Already inside `SCHED`. Bustle's night × 0.7 applies to lit-window density, not to `P` |
| Rain / Downpour / Drizzle | outdoor ×0.55, `shore` ×0.2. Thunderhead / Canopy Storm / Riptide: outdoor ×0.25 |
| Snow | outdoor ×0.5. Walkers slow ×0.8 |
| Gold Rain (Bazaar) | `market` ×1.6, `square` ×1.3: people come out into it |
| Aurora / Starfall (events) | at night, 5% of `home` moves to `square` and high ground, looking up (a "gaze" pose) |
| Festival / site of the day | `square` ×4, `market` ×2, lanterns at night. **Pilgrim stream**: 2% of each neighbouring settlement's `road` share walks toward this one |
| Contested den (flag, 6 h window) | `gate` ×3 (guards), `square` ×0.5, `home` +20% (doors shut). Flipped (24 h): onlookers ×1.5 on `square` |
| Live battle the player is fighting (local only) | 8–20 onlookers ring the den's yard at Close. Never sent anywhere |
| Blight rising (`blight > blightPrev`) | for the first 20 min of the hour, a **refugee stream**: the fled share `P0·(flee(I) − flee(Iprev))` walks the roads toward the nearest settlement with Blight ≤ 2, carrying bundles in a run pose. `field` ×0 once I ≥ 4 |
| Blight cleansed (`blight < blightPrev`) | a mirror **homecoming stream**. This feeds the cleanse loop: players *see* the town fill back up |

Streams sit on the road graph between settlements, the same graph the trade-routes design uses. Their counts feed the same budget allocator as the rest (§4).

### 2.4 Cohesion hooks

**Inputs:** bustle, clock, weather, events, Blight, den flags, settlement class.

**Outputs:**
- The settlement card's population and mood line ("fleeing the Blight", "festival crowds", "gates barred").
- Optional `folkCount` and `mood` fields that the server's rumour sifter can compute from the same pure function (pulse Blight plus `map_cells` counts). This gives Chronicle lines like "Half of Mudford fled the Blight" or "Mudford's folk came home", and a community-goal metric: folk returned home this week.

Nothing economic reads population in v1. If it ever does (for example trade-route volume), the server re-derives it from the same public inputs, so the server stays authoritative.

---

## 3. Stateless agents: `position = f(seed, t)`

### 3.1 The walk graph (per settlement, built in the atlas worker)

**Nodes:**
- `door` at each drawn lair or house anchor
- `spot` per activity: field rows, market stalls, gate, shore points beside water tiles, workshop and lore doors, square
- `exit` where the settlement's roads leave the cell

**Edges:** polylines along the existing Close footpaths, road and trail geometry (`close/paths.ts` `closeRoadPts`, `close/spurs.ts` trails and spurs), in art-pixel coordinates. They never cross water or lair bodies. The PR #99 test "never on water" still applies.

**Output:** for each `(activity, variant)`, a precomputed route from a door to a spot, stored as a `Float32Array` of xy plus a cumulative-length array and a bounding box.
- Size: at most 64 routes per settlement × at most 24 points, about 12 KB.
- Build time: at most 5 ms in the worker, via a new `ToWorker {type:"walkgraph", cell}` message that reuses the pool's `wanted()` pruning.
- Cache: an LRU of 48 settlements (~600 KB) keyed by `cell:FEATURES_VERSION:densSig`, built alongside the Close chunk paint, never on the main thread.

### 3.2 One agent, evaluated

```
slot j of activity a in settlement s (j = 0..v_a−1; v_a from §4)
L_a   shift length: walker 60–180 s, dweller (field/market/shop) 5–15 min, guard = one web-hour
φ_j   = hash01(s, a, j) · L_a                        // staggered, so shifts never swap all at once
k     = floor((t + φ_j) / L_a);  u = frac((t + φ_j) / L_a)
h     = hash32(WORLD_SEED, s, a, j, k)               // this person, this shift
route = routes[a][h % n_a];   speed = (0.5 + 0.3·hash01(h,1)) tiles/s
timeline over u·L_a: fade-in 0.25 s → walk out (len/speed) → dwell (idle/work frames,
          ±2 art px jitter by hash) → walk back (reversed) → fade-out 0.25 s
pos   = pointAt(route, dist)     // binary search on cumLen, then lerp; snapped to art px
dir   = sign of the segment vector → side (mirrored) / toward / away
frame = (floor(t·animFps) + h) % nFrames[pose]
look  = role × biome palette variant (h % 3), plus an accessory (carry, bundle, torch at night)
```

- `t` is UTC seconds, corrected by the server time offset the extension already gets from `/world` (`Date` header), so skew stays under 1 s.
- A stream agent (pilgrim, refugee, caravan hand) works the same way, on a road polyline between two settlements' `exit` nodes.

**Why it is cheap and stable:**
- No array of people exists anywhere, and the same `t` gives the same crowd on every machine.
- When `v_a` grows or shrinks, only the tail slots appear or leave, fading out over 250 ms, so the crowd never reshuffles.
- A panned-away settlement costs nothing, and coming back shows people exactly where they "would have been".

### 3.3 More people than fit on screen: throngs

Honest density is capped, because a road tile cannot hold 400 people legibly.

**Visible individuals per settlement:** `V_s = min(3 · walkableTiles_s, round(1.0 · √O_s))`, where `O_s` is the outdoor count. This gives:

| settlement | population | outdoors | V_s |
|---|---|---|---|
| hamlet | 300 | 120 | 11 |
| village | 3k | 1.2k | 35 |
| town | 30k | 12k | 110 |
| city | 250k | 100k | 316 |
| tier-7 landmark | 498k | ~200k | 447 |

**Throngs:** when `O_s / walkableTiles_s > 40`, squares and markets also get **throng tiles**, pre-baked 40×40 art-px crowd patches with 2 animation frames and 3 densities. Each one is a single particle that reads as 10–30 heads. These are how a city looks packed with hundreds of thousands of people without drawing them one by one.

---

## 4. LOD and the renderer

| LOD | What is drawn | Cap |
|---|---|---|
| **World** (< 12) | No people. The settlement icon size already encodes class, and the card shows the population | 0 |
| **Region** (12–50) | Per settlement: chimney-smoke puffs ∝ `log10(N_home)`, lit-window dots at night ∝ `N_home·lit(phase)·bustle`, a dithered dust/glow haze scaled by `log10(P)`, caravan and pilgrim dots (2×1 px) moving along roads ∝ stream flow. This replaces PR #99's Region windows and smoke with population-driven counts | ≤ 400 particles |
| **Close** (≥ 50) | Individual walkers (§3), throng tiles, torches at night, onlooker rings | ≤ 1,500 walkers + 300 throngs (high tier) |
| **Village** (MS3, later) | Same code. A ward is one settlement fully in view | same budget |

**Allocator (called on camera rest, count change or budget change):**
1. Collect the visible settlements' `V_s` plus their stream counts.
2. If `Σ > budget`, scale each by `budget/Σ`, weighted by on-screen area × (1.5 − distance from screen centre), and round with largest remainders.
3. Skip any slot whose route bounding box misses the view plus a one-tile margin.

It runs in O(visible settlements + slots) and allocates nothing.

**Pixi structure:**
- One `ParticleContainer` for folk and throngs, above the roads layer and below markers, created with `dynamicProperties: { position: true, uvs: true, color: true /* alpha for fades */, rotation: false, vertex: false }`.
- One `ParticleContainer` for Region puffs, lights and caravans.
- Particles are preallocated once to the tier cap (`Particle` objects in a free list, plus SoA `Float32Array`s for state). Unused particles get `alpha = 0`, or are spliced only when the level changes.
- Particles must share one texture source, which is why the art comes as a single atlas (§7).
- Folk are not clickable. A hover or click at Close finds the nearest slot analytically (re-evaluating ≤ 50 candidates) to show "Fisher of Mudford".

**Animation cadence:**
- Extend PR #99's `AmbientLoop` to **12 fps** at Close (walk cycles look choppy at 8) and keep **8 fps** at Region.
- Keep its 60 s idle sleep, its `document.hidden` stop and its behaviour of stepping aside while chunks paint.
- Each tick calls `requestRender()`, so while the camera moves, folk ride the existing rAF frames and the loop does not double-render.

**The full-stage redraw risk:** with the ticker stopped, a 12 fps tick redraws the whole stage.
- Mitigation: mark each LOD root and the folk containers `isRenderGroup = true`. Pixi v8 then reuses static groups' instruction sets, so a tick costs a transform upload plus the draw calls: about 200 chunk quads plus 2 particle batches.
- Fallback if F3 measures more than 1.5 ms GPU per tick on the integrated-GPU profile: a second transparent Pixi canvas that holds only folk, as PR #99 does with its 2D canvas.

### 4.1 Budgets (gates for every slice)

| Budget | High tier | Low tier | How measured |
|---|---|---|---|
| Walkers on screen | 1,500 + 300 throngs | 500 + 120 | playtest counter `data-folk-count` |
| Main-thread folk CPU per tick (eval + particle writes) | ≤ 0.6 ms p95 | ≤ 0.6 ms | `performance.now()` around `FolkLayer.step`, reported in metrics.json |
| Aggregate recompute | ≤ 0.2 ms, at most every 15 s | same | unit perf test |
| Walk-graph build (worker) | ≤ 5 ms per settlement, never on main | same | pool stats |
| Extra frame time while panning at Close | ≤ +1.0 ms p95 vs main (same machine) | ≤ +1.0 ms | `pnpm playtest --quick` |
| Chunk settle | unchanged ±5% vs main | same | playtest settle table |
| Heap | fixed pool ≈ 1,800 × ~160 B ≈ 0.3 MB, route LRU ≤ 0.6 MB, aggregates 2,560 × 9 × 4 B = 92 KB; **0 bytes allocated per tick**; growth over 3 zoom cycles ≤ main + 200 KB | same | playtest heap record + a node test with `--expose-gc` |
| GPU memory | atlas 512×512 RGBA = 1 MB, one texture | same | — |

**Tier choice:**
- Start on low if the WebGL `UNMASKED_RENDERER` names SwiftShader or llvmpipe, or if `hardwareConcurrency ≤ 4`. Otherwise start on high.
- An **adaptive governor** then watches an EMA of frame deltas while the layer is animating. If p95 stays above 22 ms for 3 s, it steps the budget down (1500 → 800 → 300 → 0). It steps back up after 30 s of headroom.
- It never drops below 0 and never touches any other layer: no game feature is traded away, only the extras.

**Reduced motion:** folk are drawn once, frozen at `t` (no loop), so the world still looks inhabited. This differs from PR #99, which draws no layer at all; flag it to Mikey.

### 4.2 Worker offload

- **In workers:** walk graphs (the atlas pool) and the atlas bake (below). The per-frame evaluation stays on the main thread, because 1,500 × ~40 ns is cheaper than a postMessage round trip.
- **Later, if Village wards push beyond about 5k agents:** a dedicated folk worker writes `x, y, frame, alpha` into a `Float32Array`, double-buffered and transferred at 12 Hz. `SharedArrayBuffer` needs COOP/COEP manifest keys, so that is a later ADR, not needed now.

---

## 5. Files

**New:**
- `shared/src/world/folk.ts` (populations, roles, schedules, modifiers, streams), `shared/src/world/folk-data.ts` (the tables), `shared/test/folk.test.ts`
- `extension/src/hub/atlas/folk/walkgraph.ts` (pure, runs in the worker)
- `extension/src/hub/atlas/folk/agents.ts` (eval, sampler, allocator)
- `extension/src/hub/atlas/folk/layer.ts` (ParticleContainers, pool, governor)
- `extension/src/hub/atlas/folk/region.ts` (puffs, lights, haze, caravans)
- `extension/src/hub/atlas/folk/atlas-bake.ts` (templates + palettes → 512² atlas, cached in `AtlasCache` like lairs)
- `extension/test/folk-*.test.ts`

**Changed:**
- `atlas/protocol.ts` and `worker.ts` (messages `walkgraph` and `folkatlas`), `pool.ts` (typed helpers)
- `atlas-view.ts` (mount the layer; feed `setBustle`, `setSky` weather, Blight cells, flags, festival)
- `ambient.ts` (PR #99: delegate villagers to FolkLayer, drive windows and smoke from `N_home`)
- `playtest/run.ts` and `report.ts` (folk metrics plus a "city at noon, festival, downpour" stress step)
- `docs/design/folk.md` and an ADR. Take the ADR number at dispatch; none is reserved here.

**Untouched:** server, Supabase and the wire, in F1–F5. There are no new fetches, because every input is already on the device.

---

## 6. Slice plan (PR-sized, code crews, after PR #99 merges)

**F1: Pure folk model** (`shared/src/world/folk.ts`)
- **Accept when:**
  - `Σ N[a] = P` within ±1.
  - The same inputs give the same output (golden hash).
  - Night `home` share is ≥ 0.9 for farm.
  - `flee` is monotonic, and `P(I=7) = 0.1·P0`.
  - A festival makes `square` at least 3× and contested makes `gate` at least 2.5×.
  - Storms reduce outdoor shares.
  - Landmark tier 7 gives 400k–600k.
  - 2,560 cells take ≤ 1 ms in node.
  - No domain appears in any input type (a type-level test).

**F2: Walk graph + stateless agents** (pure, no rendering)
- **Accept when:**
  - Every sampled point over 10k random `(slot, t)` lies on a walkable pixel: never water, never inside a lair body.
  - Continuity holds: `|Δpos| ≤ speed·dt + 1 px` except across fades.
  - Identical positions result for the same `t` on two runs.
  - Raising `v_a` by one adds exactly one slot and moves none.
  - Evaluating 1,500 agents takes ≤ 0.3 ms median in node, with 0 allocations per step (heap delta test).
  - The worker builds a graph in ≤ 5 ms for a 400-den city fixture.

**F3: Close renderer on the GPU**
- **Scope:** ParticleContainer pool, placeholder atlas baked from PR #99's `FOLK` templates, allocator, governor, 12 fps, render groups.
- **Accept when:**
  - `pnpm playtest --quick` stays within the §4.1 budgets against main, with the numbers in the PR body.
  - Folk appear only at Close.
  - Hidden tab or 60 s idle gives 0 ticks.
  - Reduced motion gives a frozen frame.
  - The e2e tests pass.
  - Screenshots are posted to Mikey.

**F4: Region aggregates and the settlement card**
- **Scope:** population-driven smoke, lights, haze and caravan dots; "≈ N folk" and a mood line on the card.
- **Accept when:**
  - ≤ 400 Region particles.
  - Nothing is drawn at World.
  - Region p95 stays within main + 0.5 ms.
  - The card value equals `folk.ts` for that cell.

**F5: Game-state reactions**
- **Scope:** refugee and homecoming streams, pilgrims, contested guards, local battle onlookers, weather.
- **Accept when:**
  - The fixture tests for each trigger in §2.3 pass, including "a Blight 2 → 6 jump shows a stream along roads toward the nearest safe cell for 20 min, then stops".
  - The streams count against the budget.
  - Nothing new is sent over the network (privacy test).

**M1 (Muse, runs in parallel with F2–F4):** the final atlas templates, throng tiles and Region puffs listed in §7, dropped into `atlas-bake.ts` data with no logic changes.

---

## 7. Sprite requirements for Muse (art only; the logic above does not depend on these choices)

All of it is procedural: pixel templates plus palette ramps in code, baked in the worker into **one 512×512 atlas**. No asset packs. Style, outline and light direction match the creature sprites and PR #99's folk.

**Close folk (40 art px per tile, shown at 1.25–4× scale)**
- **Body:** 5×8 art px, in a 7×10 cell with 1 px padding.
- **Directions:** side (mirrored by the renderer), toward and away.
- **Frames:**

| Pose | Frames |
|---|---|
| walk, per direction | 4 (12 in total) |
| idle / stand | 2 |
| sit | 1 |
| chat / talking | 2 |
| cheer (festival) | 2 |
| gaze up (aurora/starfall) | 1 |
| flee / run | 4 (side only) |
| onlooker wave | 2 |

- **Work poses, 2–4 frames per role:**
  - farm: hoe
  - trade: haggle, arms out
  - guard: spear, with a 2-frame torch variant
  - lore: reading
  - fish: cast then wait
  - craft: hammer
  - tend: crook
  - young/old: small and stooped variants
- **Accessory overlays,** each 5×8 on the same frame grid: basket/carry, refugee bundle, torch/lantern (a 1 px light plus a 3×3 glow sprite), festival garland.
- **Palette:**
  - At most 6 colours per figure, including the outline `#2b1d16`, with no anti-aliasing and light from the top-left.
  - Skin from PR #99's 4 tones and hair from its 5.
  - **Tunics per biome:** 3 variants each, from a 4-colour biome ramp (swamp moss and ochre; bazaar crimson and gold; caverns slate with cyan lamp trim; reef white and teal; jungle earth and leaf; highlands wool, blue and heather).
  - Tint is never used for variety: variants are baked so colours stay in palette. Tint is reserved for the night wash and alpha fades.

**Throng tiles:** 40×40 art px, 3 densities (about 10, 20 and 30 heads), 2 frames, day and night versions (night adds lantern dots), one set per biome. Each tile must tile seamlessly with its neighbours.

**Close extras:** cart 12×8 (2 frames), one 10×7 pack beast per biome (4-frame walk), a 7×9 market stall awning for festivals, a 3×3 onlooker ring marker (optional).

**Region (8 art px per tile):**
- smoke puff 3×5, 4 frames
- window glow dots of 1×1 in two warm colours
- caravan dot 2×1 and pack dot 3×2, 2 frames each
- dust/glow haze 32×32 using a 4-level ordered dither (no smooth alpha gradient), with day and night variants

**Atlas layout:** a fixed grid described by a typed manifest (`{id, x, y, w, h, frames, anchor}`) that the logic looks up by id, so Muse can re-pack without code changes. Total use stays under 60% of 512², which leaves room for the trade-routes specialist's caravans.

**Deliverables:** PNG screenshots at Close zoom 80 and 160 (day, night, festival, downpour, Blight flight), plus Region at zoom 16.

---

## 8. Risks

1. **The full-stage redraw at 12 fps** with the ticker stopped. Measured in F3; render groups first, a separate canvas second.
2. **PR #99 conflicts.** Land #99 first; F3 owns the villager code after that.
3. **Headless playtest noise** (software rendering). Use same-machine deltas only, and run a real-GPU check on Mikey's GTX 1660 class before release.
4. **Believability versus honesty.** The population number is flavour derived from public data and must never be presented as real users. The About panel should say "folk are imagined from public traffic".
5. **Clock skew** gives ±1 s of drift between players. That is acceptable, and the server offset keeps it small.
6. **Walk graphs must follow Close geometry changes** (paths, spurs, MS2 settlement kit), so they are keyed on `FEATURES_VERSION` and the den signature.
7. **The governor hiding regressions.** The playtest pins the tier to high so budgets are measured at full load.
