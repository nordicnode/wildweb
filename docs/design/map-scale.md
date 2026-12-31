# Map scale: a world map for millions of dens

Status: design, Hark (lead), 2026-12-31. Mikey asked: "How do we intend on handling the display of potentially millions of websites of millions of different users? Won't that fuck the maps up?"

Short answer: the map we have now would break somewhere between 1,000 and 50,000 held dens. The world itself is fine. What breaks is how the data reaches the map and how dens are drawn. The fix:

1. **Keep the world.** It stays 256x160 tiles, and every den keeps the same deterministic spot for every player.
2. **Stop downloading every den.** Replace the whole-snapshot download with small, versioned, cacheable map tiles, fetched only for what is on screen.
3. **Grow the places, not the sprites.** A crowded spot becomes a hamlet, then a village, a town or a city, so a busy map reads as a living civilisation rather than a carpet of huts.
4. **Rank what gets drawn.** At Close, each cell draws a handful of chosen dens: yours, your clan's, contested ones, the strongest. The rest sit inside the settlement, with a count and a list.
5. **Add a fourth zoom level, "Village".** Opening a settlement shows its own seeded streets, where every den has a lot.

Code ADRs **0132–0134** come from the reserved scale/sorting block 0130–0139 (the rest of the block stays with site sorting). Migrations **0041–0042** are reserved here, after site sorting's 0040.

---

## 1. What we have today (measured 2026-12-31 on `main` e4f9e72)

- **World.** 256x160 tiles. `sampleWorldTile` gives **9,786 dry land tiles**: swamp 1,550, bazaar 1,700, caverns 1,946, **reef 911**, jungle 2,152, highlands 1,527. There are also 1,887 beach tiles, and dens never stand on beach. Water covers 29,287 tiles.
- **Placement.** `placeDen(key, biome)` (ADR-0028) spreads dens uniformly over their continent's dry land by hash. Traffic skew does not make hot spots on the map, because a mega-site is still one den. A few hundred sites take most of the traffic, which concentrates *battles* on a few hundred dens, but den *density* is even across each biome. The problem is uniform crowding everywhere, worst on the small reef archipelago.
- **Held dens are bounded by players.** `MAX_POSTED_CREATURES = 3` and the 72 h guard decay (ADR-0019) mean held dens ≤ 3 × players with a live guard. So 10k held dens means at least ~3.4k active players, 1M means at least ~333k, and 10M means at least ~3.3M.
- **Data path.** `GET /dens/snapshot` calls the `den_snapshot` RPC, which returns every owned den with a live guard: `{domain: <den key>, ownerTribe, tier}`, `Cache-Control: public, max-age=600`. The extension refetches it when its 10-minute cache is stale (`extension/src/dens.ts`) and uses it for the badge, the side panel and the whole Hub map. `SnapshotDataSource` places every den on the device (`mapPositionFor`), buckets the dens into 4-tile cells and serves `getRegion`. Close returns at most 160 dens, landmarks first, and `spreadDens` spirals dens that share a tile.
- **Close capacity.** Lair footprints (`LAIR_FOOT`, `lairsClash`, gap 0.25) need about **8.5 tiles of free ground per visible lair**: 8.24 for tier 0, 8.85 for a tier mix, measured by random packing at saturation. Roads, rivers, shore bands, forests, hamlets and landmarks take roughly another 40%. So the Close view can show only **about 700 non-overlapping den lairs in the whole world, and about 64 on the reef**. `denLayout` already folds the losers into a "+n", but it compares every den with every other (O(n²)) and has no ranking beyond the hash weight.

### Dens per dry tile by biome

This assumes the six biomes split the held dens evenly (site sorting decides the real mix). An inland 4x4 cell holds 16 times the per-tile figure.

| held dens | swamp | bazaar | caverns | reef | jungle | highlands | world avg | inland cell (reef / jungle) |
|---|---|---|---|---|---|---|---|---|
| 10k | 1.08 | 0.98 | 0.86 | 1.83 | 0.77 | 1.09 | 1.0 | 29 / 12 |
| 100k | 11 | 9.8 | 8.6 | 18 | 7.7 | 11 | 10 | 293 / 124 |
| 1M | 108 | 98 | 86 | 183 | 77 | 109 | 102 | 2,927 / 1,239 |
| 10M | 1,075 | 980 | 856 | 1,829 | 774 | 1,091 | 1,022 | 29,272 / 12,392 |

There is room for about 0.07 visible lairs per tile. Already at 10k held dens there are roughly 14 dens per lair-sized spot.

### The snapshot at scale

Each den costs 125.5 B of JSON, or 39.1 B gzipped (real 64-hex keys, measured). Placement costs 0.022 ms per den on the device. The Worker's parse, map and re-serialise cost 15.1 ms per 10k dens (sandbox CPU).

| held dens | JSON | gzipped | download at 20 Mbps | device placement | Worker CPU per fetch |
|---|---|---|---|---|---|
| 10k | 1.3 MB | 0.39 MB | 0.16 s | 0.2 s | ~15 ms |
| 100k | 12.6 MB | 3.9 MB | 1.6 s | 2.2 s | ~150 ms |
| 1M | 126 MB | 39 MB | 16 s | 22 s | ~1.5 s |
| 10M | 1.26 GB | 391 MB | 2.6 min | 3.7 min | ~15 s |

Where it breaks, earliest first:

- **About 1,000 dens: silent truncation.** Supabase's API returns at most 1,000 rows per request by default (the project's Max Rows setting), and `den_snapshot` is not paginated. Past 1,000 held dens the map, badge and panel quietly lose dens. Fixed in MS1.
- **About 10k dens: free-tier limits.** Worker CPU passes the free plan's 10 ms allowance. Supabase egress also blows up, because the Worker does not cache, so every client refresh pulls the full RPC result: 100 players × 6 refreshes/h × 10 h × 1.3 MB ≈ 7.5 GB/day, against a free 5 GB/month.
- **About 100k dens: page load.** Several seconds of download and placement on every Hub open, and a Worker response the free plan cannot produce.
- **1M and up: impossible.** Also, Supabase free (500 MB) holds about 1–2M den rows with their guard rows, so 10M is a paid-database world whatever the map does.

---

## 2. Decisions

### 2.1 The world does not grow (rejected: a bigger seed, or districts as a separate system)

- **Growing the seed** until every den has its own lair would need about 8.5 tiles per den. At 1M dens that is 8.5M land tiles, about 870 times today's world. Players would never find anything, landmarks and continents would stop meaning anything, empty early worlds would look dead, the painter and IndexedDB caches would scale with it, and a new seed re-keys every position (ADR-0028). Geography is identity: "my den is in the fens near Inkfen" has to stay true.
- **Districts as a separate system** (borders, names, admin) are what the 4-tile cells already are. We give each crowded cell a settlement and a Village interior instead. That is the district, drawn as a place rather than a line.
- A bigger world comes back only if *gameplay* needs more land per player (travel distance, territory pressure). The map is not a reason.

### 2.2 Which dens are on the shared map (the long tail)

- **The shared map shows only held dens with a live guard**, as now (the 72 h decay prunes the rest). Scouted-but-unheld wild dens, and the millions of one-visitor sites, never reach anyone else's map.
- **Your own footprints stay on the device.** Wild sites you acted on (the `wildweb.wildKeys` cache, ADR-0043) and the curated sites you visit show to you alone, as an unclaimed outline at their spot. Nothing is sent.
- Every held den is counted at every level. Which held dens are *drawn individually* is decided by the ranking (2.4). The rest are drawn as part of their settlement.

### 2.3 Settlements: crowding becomes civilisation

Every 4x4-tile cell (the existing `CELL_TILES` grid, 64x40 cells) gets a **settlement anchor**: a seeded dry spot clear of rivers, roads, the shore band (ADR-0072), landmarks and hamlets. It is computed once from the seed in `features`, like places. A cell with an existing named place uses that place's spot and name, so "a village grows at Mudford". Other cells get a generated name from the biome syllables, never a domain. A cell with no valid anchor (a tiny islet) lends its dens to the nearest anchored cell of the same biome for drawing.

Settlement class comes from the cell's held-den count. A class goes up at the threshold and only comes back down below 80% of it, so the art does not flicker.

| dens in cell | class | drawn at Close |
|---|---|---|
| 1–2 | lone dens | each den at its own `placeDen` spot (today's layout) |
| 3–12 | hamlet | top 3 dens' lairs in hamlet slots around a yard, "+n" badge |
| 13–60 | village | top 5 lairs, palisade or market props per biome |
| 61–400 | town | top 7 lairs, walls, gate, more roofs |
| 400+ | city | top 9 lairs on a terraced burrow hill or warren |

- Settlement slots are fixed positions in the settlement kit, so **drawn lairs never overlap**, however many dens the cell holds.
- **Roads reach doors:** one trail runs from the settlement gate to the nearest road (ADR-0066), instead of one trail per den. That makes trails cheaper too.
- The settlement flies the banner of its leading tribe. A mixed cell flies the top two.
- Positions stay deterministic. A den's *map position* is still `placeDen`, and its cell decides its settlement. Inside a settlement, a den drawn individually stands in a slot. Its Village lot comes from its key (2.5).

### 2.4 Ranking: which dens a player sees at Close

**Server rank (global, the same for everyone).** `dens.map_score` is an integer kept up to date by the action RPCs and the hourly cron. Higher terms win:

1. Titan host or Blight Heart den this week (titans.md, ADR-0037).
2. Contested: a battle within 6 h, plus a bonus if it flipped within 24 h.
3. Clan stronghold: 3 or more dens of one clan in the cell (clans.md phase 2).
4. Tier 0–3 (ADR-0104).
5. Hours held, capped at 72.
6. Tie-break: `map_bits`, a 31-bit number from the den key.

Landmarks and Capitals are not ranked; they are always drawn by their own kit.

**Personal promotion (on the device, nothing sent).** Up to 3 per cell, in this order:

1. Dens you guard, from `GET /me`.
2. Dens you acted on, matched by exact key against the tile's roster (2.5) using the local `wildKeys` cache.
3. Your clan's and warband's dens among the featured ones (MS4 adds a public `GET /clans/:id/dens` page for the rest).

A promoted den takes the slot of the lowest-ranked featured den in that settlement. The settlement's layout and the den's position do not change, so every player sees the same world and you see your own dens in it.

**The den card for a settlement** shows the counts by tribe and clan, then a paged list of all its dens (rank order, with tribe, clan and tier filters), and "Open village" (MS3).

### 2.5 Data: a fixed cell pyramid of versioned, cacheable files

There are three file kinds, all public, unauthenticated JSON served by the Worker. Each version is immutable, so it caches forever.

| file | URL | covers | content | budget (gzip) |
|---|---|---|---|---|
| World | `/map/v1/world` (edge cache 60 s) | the whole world, used by World and Region | for each non-empty cell: total, per-tribe counts, top clan id and count, settlement class, flags (contested, Blight, Titan); the version of every Close tile; the active world block (titans.md moves here instead of riding the snapshot) | ≤ 20 KB (≈ 900 land cells × ~30 B) |
| Close tile | `/map/v1/close/<tx>/<ty>/<ver>` | 16x16 tiles = 4x4 cells (160 tiles world-wide) | for each cell: counts, class, the top **K = 9** dens in rank order (full den key, tribe, tier, clan id, flags), and, for cells with ≤ 200 dens, a roster of every den as a 48-bit key prefix + tribe/tier for on-device matching | ≤ 32 KB |
| Village page | `/map/v1/village/<cell>/<ward>/<ver>` | one ward (≤ 48 lots) of one cell | every den in the ward: full key, tribe, tier, clan id, flags | ≤ 6 KB |

- **No precompute, no storage writes.** A miss runs one SQL function (`map_world`, `map_close_tile`, `map_village`) and stores the result in the Worker's Cache API. Nothing goes to KV or R2, so there are no write quotas and no domain to buy. (R2 public buckets need a custom domain for production use, which costs money.) Versioned URLs make every tile a CDN-style immutable object. The extension keeps them in IndexedDB (LRU, ≤ 20 MB), next to the painted chunks.
- **Delta updates are tile versions.** `map_cells (cell, total, counts, top clan, class, ver)` is kept by increments in the guard, challenge and decay RPCs, so the cell version bumps the moment something changes there. The hourly decay cron also reconciles counts and tiers, because tiers fade with no write. The world file lists every Close tile's version. The client refetches only tiles whose version changed. No full rebuild, no diff protocol.
- **Positions are stored once.** When a den row is created, the Worker computes `placeDen` (0.02 ms) and writes `dens.cell` and `dens.map_bits`. Existing rows are backfilled by the cron in batches of 1,000. SQL only groups and ranks, using index `(cell, map_score desc)` and a `(cell, map_bits)` range for wards.
- **Wards (Village pages)** split a cell by key-hash ranges, extendible-hashing style. A ward that passes 48 dens splits in two by the next hash bit, so a den keeps its ward unless that ward splits. Its lot inside the ward is `hash(key)` with linear probing in key order. `shared/src/map-wards.ts` is one pure function, so every client builds the same streets from the same page.
- **Request budget.** A Close view needs ≤ 12 tiles (typically 6), with at most 4 fetches in flight. An active player makes about 60 map requests a day (world file while the Hub is open, Close tiles, village pages, the badge feeds below). Today's snapshot costs 6 an hour. The free Worker plan (100k requests/day, shared with game actions) carries about 1–2k daily players. Past that, the same URLs work unchanged behind Workers Paid ($5/month) or a domain with R2 and CDN cache. That is Mikey's call when we get there; nothing in the client changes.
- **The old snapshot** stays for old extensions until MS1 is everywhere, explicitly capped to the top 1,000 by `map_score` and no longer silently truncated. Then it is removed.

### 2.6 Privacy (ADR-0043), kept and tightened

- Map files hold only what the snapshot already published (peppered den keys, tribes, tiers) and publish less of it: featured dens plus rosters on demand, instead of every key to every player. Clan ids are public game data (clans.md).
- Requests use `credentials: "omit"` with no auth header, and no key or domain goes in a query. Each request reveals only which part of the map the player is looking at.
- **Two leaks closed:**
  - The Hub opens at the last camera position or the World view. It never auto-centres at Close on the current tab's site: "You are here" fetches only on a click.
  - The badge and side panel **never fetch map data on a tab change.** The badge reads a fixed-URL **curated owners file** (every curated den, about 30 KB) on the existing alarm. For cached wild keys, a timer refreshes the Close tiles or Village pages covering the 50 most recently used keys hourly, all at once and whatever tab is open. Wild badges therefore update hourly instead of every 10 minutes.
- Fog, footprints and personal promotion stay on the device. Tests assert that no map request carries an auth header, a domain or a den key in a query, and that tab events trigger no map fetch.

### 2.7 Readability and performance budgets

| level | what is drawn | sprite budget | labels |
|---|---|---|---|
| World (3 px/tile) | territory from World-file cells (log influence, as now), landmarks, hot-spot glyphs | ≤ 12 glyphs | as today |
| Region (8 px/tile) | settlement icons by class, tinted by leading tribe, **only for the top 80 cells in view** by size plus every contested/Titan/Blight cell; the rest are territory tint only (no more one flag per cell) | ≤ 80 icons | ≤ 24 names, counts on hover |
| Close (40 px/tile) | lone dens and settlements, K ≤ 9 drawn lairs per cell | ≤ 300 lair sprites in view, ≤ 40 count badges | ≤ 8 den names, ≤ 6 settlement names |
| Village (40 px/tile, plot) | one ward: 24x16-tile plot, ≤ 48 lots on seeded streets, every den drawn | ≤ 48 lairs + props | names on hover/selection only |

- Settlements and drawn lairs move to their own **lairs layer**, composed in the paint workers and cached by settlement signature (class, anchor, slot dens). Terrain chunks clear only the settlement footprint, which depends on class and anchor and changes rarely. Den churn no longer repaints terrain, which retires the den signature in today's Close chunk keys.
- Paint budget on a two-core machine: a settlement composite costs ≤ 25 ms, a Close terrain chunk ≤ 40 ms median and ≤ 120 ms p95, and a Village ward ≤ 150 ms the first time (cached after).
- `denLayout` is bounded by K per cell, which removes the O(n²) growth.
- Art standard: settlement lairs keep tree scale and the lair kit's attach-or-drop gates. Settlement props come from the same kit style. No overlap with water. One gate trail per settlement.

---

## 3. Phases

| phase | who | what | ADR / migration |
|---|---|---|---|
| **MS1 map tiles + ranking** | code agent | migration 0041: `dens.cell`, `map_bits`, `map_score`, `map_cells`, cron backfill and reconcile, rank updates in the guard/challenge/decay RPCs. SQL `map_world`, `map_close_tile`, `map_village` (wards stubbed as one page until MS3). Worker routes `/map/v1/*` with Cache API and versioned URLs, plus the curated owners file. Snapshot capped at the top 1,000 by score. Extension: `TileDataSource implements MapDataSource` (ADR-0044 interface, renderer unchanged), IndexedDB tile cache, on-device promotion, badge feeds (2.6), Hub opens without auto-centring, K-per-cell cap with "+n" at Close until MS2 art lands, Region top-80 rule. Tests: payload budgets on synthetic 1M-den cell distributions, PGlite rank parity, privacy tests, determinism. | ADR-0132, migration 0041 |
| **MS2 settlement art** | Hark (graphics) | settlement kit per biome (hamlet, village, town, city composed from lair kit parts with palisades, markets, gates and burrow hills), anchors from seed, gate trails, Region settlement icons, count badges, contested and hot-spot glyphs. Screenshots to Mikey. | graphics ADR given at dispatch |
| **MS3 Village level** | code agent + Hark | code: shared `map-wards.ts` (extendible wards, lot probing), real ward paging in `map_village` (migration 0042 if an index is needed), fourth level on the rail and zoom, settlement den card with paged list, filters and "Open village". Hark: ward plot painter (streets, lots, yards) at Close density. | ADR-0133, migration 0042 |
| **MS4 live signals** | code agent | Titan, Blight and contested flags in `map_score`, public clan den pages for promotion, bustle (bustle.md) animating settlements, a scale report (requests per day, cache hit rate) and the paid-plan trigger noted for Mikey | ADR-0134 |

MS1 is queued in `docs/CODE-AGENT-BRIEF.md` after S3 and before E1. MS2 can start as soon as MS1's Close data shape is merged. MS3 follows MS2.

## 4. Open points for Mikey

- **The upgrade trigger** (about 1–2k daily players): Workers Paid at $5/month, or a domain plus R2. Not needed now.
- **Database ceiling:** Supabase free tops out at about 1–2M held dens, so 10M is a paid world regardless.
- **Badge freshness:** wild badges refresh hourly instead of every 10 minutes. That is the price of never tying a map fetch to the open tab.
