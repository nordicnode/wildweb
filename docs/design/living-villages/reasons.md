# Why websites matter: every site is a village (design, 2027-01-01)

Topic: give each real website more reason to exist in the game and the player loop. Repo read at `origin/main` `c376d2a`. Builds on: cohesion audit (ADR-0125), living-world.md, site-sorting.md (ADR-0130/0135), bustle (ADR-0120, site tier table 0–7 for the top-10k), map scale (MS1 settlements per cell, ADR-0132), materials/forage (ADR-0145), Trader (0151), den yield (0155), Log (0156), biome control (0160), seasons + Renown 60/day cap (0161/0297), herds + Chronicle (0185), event packages (0190), site of the day (0225), titles ledger (0260), Capitals (titans.md, not built). Privacy: ADR-0043. Brand: titans-brand-policy.md rules 1–6.

## 1. Audit: what a website is in the game today

A site today is a **biome + a den + spawn odds**. That is plenty of *system* and very little *place*:

| What a site gives now | Per-site? | Felt by player |
|---|---|---|
| Biome, weather, phase | biome-wide | yes (banner, sky line) |
| Den (holder, guards, tier, yield) | yes | colour + yield, but dens feel the same everywhere |
| Spawns | per site key, but from biome tables | same creatures on every news site |
| Forage (1/site/day, 2 materials per biome) | biome-wide table | no site character |
| Site of the day | 6 curated sites/day | good, but 1 in ~180 curated, 0 wild |
| Bustle | site tier → villagers (PR #99) | cosmetic |
| Chronicle, rumours | curated names only, wild = "deep in the wilds" | rarely about *your* places |
| Map settlements | per 4-tile **cell**, named from cell seed | a village is a group of dens, not a website |

Gaps against the quality bar: no site has a **name, a face, a want, or a memory of you**. Two Swamp sites are interchangeable, so the only reason to care about a *specific* website is its den colour. Nothing rewards being a regular somewhere; nothing makes a new site exciting beyond "another spawn roll".

**Seam to resolve with the map specialist:** MS1 "village" = a crowded map cell. This design makes **the website the village** (identity, residents, requests) and keeps the cell settlement as the **district/town the village sits in** ("Thistlewick, in the Mudford reaches"). Lot placement, art and crowd sim stay with the map/art topics.

## 2. The idea in two sentences (the new-player test)

> **Every website is a village with its own name, patron creature and villagers. Help them while you browse and they remember you, and your tribe wins their favour.**

Everything below must be explainable as a consequence of those two sentences. If a feature needs a third sentence on day one, it is hidden until later (§8).

## 3. Privacy and anti-farming frame (applies to every idea)

- **Identity comes from the den key, never the domain.** The server has the den key (`wilds:<HMAC>` after ADR-0135, or the domain for curated). The device has it cached after the first action (`wildweb.wildKeys`). Other players see it on the map. So `villageSeed = sha256("wildweb:village:v1:" + denKey)` is computable everywhere that may know it, and by nobody who may not. Before the first action the village is **unnamed** ("An unmet hamlet. Scout to meet it."), which turns a privacy limit into the discovery beat.
- **Memory of the player lives on the device** (salted hashes, like the visits ledger). The server never gets a per-player list of villages.
- **Server-trusted rewards only come from actions that already send the domain** (scout, catch, forage, guard, cleanse, and the new request claim). Per-player server rows about a village use the ADR-0043 16-bit bucket (`attemptBucketKey` form) and are pruned after 48 h.
- **Per-village server state is aggregate and public-game** (like den strength): tribe favour totals, help points. Shown only as a leader/total, never by player.
- **Size class for wild villages is capped at two classes** (hamlet / village) so a stored size never narrows a peppered key to a handful of top domains. Town / city / capital only for curated sites (public names).
- **Anti-farming:** new wild villages keep the existing taper (60/day full odds, then `max(0.2, 60/n)`); meeting a village pays **no economy reward** by itself. Economy rewards come from village requests, capped at **5 paid per day, 1 per village per day**, curated or wild. Familiarity grows by **distinct days**, not by visits or sites, so opening many tabs gains nothing. Curated sites and revisits stay uncapped for spawns as today.
- **Brand rule 6:** requests only ever ask for **game acts** (catch, guard, deliver, cleanse, show a creature). Never "visit", "watch", "search", "post", never a count of page loads, never a prompt to come back to the site. Copy says "next time you pass by", not "come back to X".

## 4. Idea catalogue

### 4.1 Village identity (pure, shared)
`shared/src/village.ts`:
```ts
type VillageSize = "hamlet" | "village" | "town" | "city" | "capital";
type Village = {
  id: string;              // first 16 hex of villageSeed
  name: string;            // placeName-style syllables per biome; curated overrides
  biome: BiomeId;
  size: VillageSize;
  patron: SpeciesId;       // weighted pick from the biome's spawn table
  speciality: MaterialId;  // one of the biome's two forage materials (seed bit 0)
  craft: string;           // flavour word from data/village-crafts.json ("reed-weavers", "brass-smiths")
  residents: [Resident, Resident, Resident]; // elder, keeper, child: name + creature companion
  population: number;      // statistical, see below
};
function villageFor(denKey: string, biome: BiomeId, siteTier: number | null, curated: boolean, bustle: number): Village
```
- **Name:** move `placeName` (extension/src/hub/atlas/features.ts:174) to `shared/src/place-names.ts`; village names use a distinct salt so they never collide with map place names. Curated overrides in `data/villages.json` (fictional names only, brand rule 2; domain shown as plain text below).
- **Size:** curated: tier 7 → city, 5–6 → town, 2–4 → village, else hamlet; the 12 titans.md Capitals → capital. Wild: tier ≥ 3 → village, else hamlet.
- **Population (statistical, the "hundreds of thousands"):** `round(SIZE_BASE[size] × (0.4 + 0.6 × bustleSiteValue))`, `SIZE_BASE = {hamlet: 60, village: 900, town: 12_000, city: 150_000, capital: 600_000}`. Pure, no storage; the crowd renderer instances only what is on screen.
- **Patron effect (server-side only, no spawn parity risk):** +10% catch chance on the patron species at its village (`CATCH_CHANCE × 1.1`, applied in `attempt_catch` after the Worker derives the village). Spawns stay untouched, so device and Worker never disagree.
- **Speciality effect:** forage at a village rolls its speciality with weight ×2 (server, in `rollForageMaterial`).

### 4.2 Residents who remember you (on-device)
`extension/src/village-memory.ts`, `chrome.storage.local["wildweb.villages"]`:
```ts
type VillageMemory = { f: number; l: number; d: number; a: number; r: number; k: number };
// key = village id (derived from cached den key); f first day, l last day, d distinct days (credited by
// the 20 s real-visit rule, max 1/day), a actions, r requests done, k flags (hearth, festival seen, ...)
```
- ~20 bytes each, cap 1,000 (LRU by `l`, Friend+ pinned up to 200) ≈ 25 KB. Cleared on sign-out. Never sent.
- **Familiarity tiers** (never fall below the tier reached, like bond): Met (first action) → Visitor (2 days) → Regular (5) → Friend (12 days + 3 requests) → Kin (30 days + 10 requests).
- **Greeting line** from templates (`data/village-lines.json`, ~120 lines) picked by tier, gap since last visit, today's village event, holder tribe vs yours, your last act there ("Your Bognewt kept our gate yesterday."). Pure function of local memory + public den state.
- What tiers unlock: **cosmetic and story only** (resident stories, a village charm sticker in the Hub, the resident's name on first-name terms). Not forgeable into economy, so on-device is fine.

### 4.3 Village requests (the core "reason")
`shared/src/village-requests.ts` + `data/village-requests.json`. One request per village per day: `requestFor(pulse.daySeed, villageSeed, biome, event)`. Families:
- **Trade route delivery:** "Wanted: 2 Coral from the Reef" at a Bazaar village. The wanted material is usually **from another biome** (70% another biome, weighted by continent adjacency), so players carry goods between biomes: Mikey's trade routes, played. Consumes materials; pays Shells below Trader value for a net material sink, plus 1 of the village speciality.
- **Guard our gate:** have a guard posted at this den when you claim (public den state).
- **Show us:** show a creature of the patron species / a night-caught one / a given type (no consumption; reads dex tiers, ADR-0165).
- **Cleanse:** one Cleanse in this den's cell (only when Blight ≥ 2 there).
- **Catch the patron** once here today.

Claim: `POST /village/claim { site, requestId, creatureId?, materials? }`. Worker: verify site (ADR-0043), derive den key → village → today's request, check condition, then RPC `village_claim` in one transaction: refuse if a `village_claims` row exists for `(player, utc_day, bucket16)` or if today's count ≥ 5; spend materials; pay `{shells 20–35, renown 5 (within the 60/day cap), favour +3 for player's tribe}`; insert claim row; add `village_help` event to `activity_events` (no domain, village name only for curated). `village_claims` pruned after 48 h in the existing cleanup cron.
Rewards tuned in `shared/src/sim/economy.ts` (ADR-0230/0296): target net Shells ≤ +60/day at 5 claims for a regular player after material costs.

### 4.4 Village events (pure, zero storage)
`villageEventAt(pulse, villageSeed, biome, t)` returns at most one:
- **Market day** (seed-picked, 1 in 7 villages per day): Trader 10% off when opened there (extends the Bazaar-landmark discount), request reward +50%.
- **Patron's day** (village seed mod 7 = weekday): patron catch bonus doubles to +20%, patron drawn at the gate.
- **Festival** (bustle festival flag for the region, ADR-0120): villages ≥ "village" size: +1 forage roll, lanterns (art).
- **Herd passing** (biome is a migration target, ADR-0185): request becomes "Show us a {herd species}".
- **Blight at the gates** (cell Blight ≥ 4): request becomes Cleanse with ×2 favour.
All server effects re-derived from the pulse at claim time, like site of the day.

### 4.5 Discovery: the Village Atlas
- **Curated villages = a finite collection** (~1,084 landmarks, grouped by biome), Hub "Atlas" tab with pips per village: met, regular, friend, request done, festival seen. Wild villages = "hidden hamlets found: 214", count only.
- Kept on the device. Titles that need server truth come from **request claims**, which the server counts in aggregate on the profile (`profiles.village_helps int`, no village identity): "Good Neighbour" 25, "Caravaneer" 50 deliveries to other biomes, "Friend of Many Villages" 200 (ADR-0260 ledger).
- Rumours/Chronicle gain curated-village lines ("Market day in Lanternwick (wikipedia.org)").

### 4.6 Tribes compete for village favour (social)
- `dens` gains `favour_week smallint, favour smallint[3]` (per tribe). Credited inside RPCs that already touch the den row: request claim +3, cleanse +2, scout +1. Lazy weekly reset (zero when `favour_week` ≠ current week). No new writes per action beyond the RPC already running.
- **Favoured tribe** = leader with ≥ 10 points. Its members get the speciality bonus there and the resident greets them as friends; the village hangs that tribe's ribbon (art). Different from holding the den: holders win by **force**, favour is won by **help**, so a weak tribe can still matter in a village it cannot hold.
- Weekly tally (existing biome-control job): favoured villages per tribe add to season territory score at 0.25 each, capped at 20% of the score.

### 4.7 Hearth (home village)
- Explicit choice: "Make Thistlewick your hearth" (1 village, change once a week). Stores the den key on the profile: a declared, explained game move, like posting a guard. Copy: "Wildweb remembers this one village for you; nothing else."
- Gives: a weekly hearth request chain (3 steps, pays an egg), favour ×2 there, a hearth marker on the map.

### 4.8 Season arcs
- Each season names one curated **village in peril** per biome (seeded by season number, from a vetted list). The Blight's chapter targets it; requests there pay favour ×2; season end: if help points ≥ goal, it gains a permanent **monument** on the map and a Chronicle line; if not, it stays scarred (art) until next season.
- Villages grow a **help ring** per season (aggregate help points on the den row, reset each season): shown as prosperity props, never size-class changes for wild villages.

### 4.9 Category flavour bits (later)
The site table holds only biome + confidence. Adding 3 bits of Radar sub-category (e.g. Bazaar: shops / travel / homes / vehicles / food) costs ~75 KB and lets crafts and requests read "a travel village". Nice, not needed first.

## 5. Ranking by fun per effort

| # | Idea | Fun (1–5) | Effort | Notes |
|---|---|---|---|---|
| 1 | Village identity card + resident greeting (4.1 + 4.2-lite) | 5 | S–M | Changes how every site feels, pure functions, no migration |
| 2 | Village requests with trade-route deliveries (4.3) | 5 | M | The real reason; material + Shells sink; trade routes |
| 3 | Familiarity tiers + Village Atlas (4.2 full + 4.5) | 4 | S–M | Comeback + exploration, all on-device |
| 4 | Village events (4.4) | 4 | S | Zero storage; makes today's villages differ |
| 5 | Tribe favour (4.6) | 4 | M | Social stake; feeds seasons |
| 6 | Hearth (4.7) | 3 | M | Strong for retention, needs careful copy |
| 7 | Season village in peril + monuments (4.8) | 4 | L | Depends on art and seasons |
| 8 | Category flavour bits (4.9) | 2 | M | Later polish |

## 6. Top 5 with a first slice each

**1. Village identity.** Slice: `shared/src/place-names.ts` (moved `placeName`, same output for map names, test pins 50 names) and `shared/src/village.ts` `villageFor()`; panel site card header shows name, size, patron, speciality and one resident line; unmet wild sites show "An unmet hamlet. Scout to meet it." Acceptance: same den key → identical village on device and Worker (shared test vectors); curated override wins; wild size never above "village"; a test greps the module for network/storage calls (none); no domain in any generated string.

**2. Village requests.** Slice: `data/village-requests.json` with 3 families (delivery, show us, catch the patron), `requestFor()`, migration `village_claims` + `village_claim` RPC, `POST /village/claim`, one panel row "Today Thistlewick wants…". Acceptance: second claim same village same day → `409 already_helped`; sixth claim of the day → `409 daily_limit`; materials never go negative; claim row holds only player, day, 16-bit bucket (schema test); pruned by the cron; RPC parity suite covers it (ADR-0460); economy sim band holds.

**3. Familiarity + Atlas.** Slice: `extension/src/village-memory.ts` credited from `visits.ts` (1/day per village, only once the village is met), tiers, 40 greeting lines; Hub Atlas list of met curated villages with tier pips and a hidden-hamlet count. Acceptance: 50 visits in one day = 1 day credited; memory never leaves the device (test asserts no message/fetch carries it); cleared on sign-out; LRU cap honoured.

**4. Village events.** Slice: `villageEventAt()` with Market day + Patron's day + Festival, site card line, Worker applies the Trader discount and patron catch bonus from the pulse. Acceptance: device and Worker agree for 48 stored pulses; about 1/7 of villages on market day in a 10k-key sample; no new table or column.

**5. Tribe favour.** Slice: migration adds `favour_week`, `favour[3]` to `dens`; credit in `village_claim` and cleanse; den card line "Favoured by Mossborn (34)". Acceptance: lazy weekly reset; no extra DB round trip per action (same RPC); favour shown only as leader + total; tally job adds capped territory score.

## 7. Logic/data vs art/UI split

- **Code crews:** `shared/src/place-names.ts`, `village.ts`, `village-requests.ts`, `village-events.ts`; `data/villages.json`, `village-requests.json`, `village-lines.json`, `village-crafts.json`; `server/src/villages.ts` + route in `app.ts`; migration (`village_claims`, den favour columns, `profiles.village_helps`); forage/catch hooks; sim tuning; Log event kinds; view models (`villageCardModel`, `atlasModel`) in the ADR-0168 style.
- **Muse (art/UI):** village card header layout, resident portraits (reusing creature composer for companions, villager sprites from the living layer), patron-at-the-gate sprite, market/festival/patron's-day props, tribe favour ribbons, Atlas tab grid and pips, request row, hearth marker, monuments.

## 8. Presenting it to new players

- **Day 1:** only the village name and one resident line on the site card. After the first scout: "You met Thistlewick, a reed-weaving Swamp hamlet. Its patron is the Bognewt." Nothing else.
- **Day 2 (trail unlock, ADR-0124/0128):** the request row appears: one request, one button.
- **Day 3+ / tribe chosen:** favour line and village events.
- **Week 2:** Atlas tab and Hearth offer.
- Next step bar (ADR-0124) gets one new source: "Thistlewick wants 2 Coral" when the player holds them.
- Copy stays in plain words (ADR-0240 glossary guard): "village", "help", "remember", "favour"; no "seed", "key", "bucket".

## 9. Risks

- **Economy inflation:** five more Shell faucets a day. Mitigation: deliveries are net sinks; cap 5; sim gate in CI.
- **Brand risk:** fictional names, domain as plain text, nothing negative ("village in peril" is the Blight's fault, never the site's); 24 h override via `data/villages.json`.
- **Sensitive sites:** never villages (classifier already refuses them).
- **Name leakage:** a player posting "example.com = Thistlewick" links one den key to a domain; same exposure as today's den card. Accepted; noted in the privacy page.
- **Device memory loss:** familiarity is cosmetic, so a reinstall costs only stories and tiers; server titles survive.
- **Panel weight:** the village card must fit ADR-0440's first-paint budget; greeting lines ~10 KB JSON loaded lazily.

## 10. Phased plan (PR-sized)

1. `place-names` move + `village.ts` identity + test vectors (code, no migration).
2. Village card view model + Muse header (card live, unmet state).
3. `village-memory.ts` + greetings + tiers (extension only).
4. Requests: data, RPC, route, migration, sim tuning.
5. Events: pure module + Worker hooks (no migration).
6. Favour columns + tally + den card line; then Atlas tab, Hearth, season arc as follow-ups.
