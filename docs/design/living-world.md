# Wildweb: Living World and Endless Depth (systems and live-ops design)

Hark, 2026-12-30. Design only: no code, no PRs. Repo read at main `f7ae8a7` (Hub map #19). Builds on `docs/PLAN.md`, ADRs 0001-0029, `shared/src/*` and `work/wildweb-depth-proposal.md`. Mega-site titans, hubs and stores are covered separately in `work/wildweb-titans-design.md`. This doc only leaves hooks for them (marked **[titans hook]**).

Mikey's goal: *"a lot of depth and almost infinite playtime. The internet needs to feel alive and dynamic."*

---

## 0. The one idea: a World Pulse plus pure functions

Every "alive" system here runs the same way:

1. **Server state, small and hourly.** One hourly tick (the existing `0 * * * *` cron, which already runs den decay) calls a single Postgres RPC, `world_tick()`. It reads the hour's aggregate counts and writes one row, the **World Pulse** (about 6-10 KB JSON, about 3-4 KB gzipped). The pulse carries a fresh random 128-bit `hourSeed` and the slow-moving world variables: abundance, Blight grid, migrations, tribe momentum, active events, rumours.
2. **Everything else is a pure function in `shared/`.** The functions are `weatherAt(pulse, biome, t)`, `phaseAt(biome, t)`, `spawnsAt(pulse, denKey, slot)`, `questsFor(playerId, daySeed)` and so on. The client runs them locally on every tab change, at no cost and with no upload. The server runs the same function only when a player claims something: it loads the pulse for that hour (it keeps 48 hours of them) and re-derives the result. The pattern is the same as the battle sim (ADR-0005) and `placeDen` (ADR-0028).
3. **Future seeds stay unknown.** `hourSeed` is drawn at tick time, so nobody can compute tomorrow's legendary today. Past pulses are public, so any claim can be checked.

The work happens in SQL inside `world_tick()`. Waiting on I/O does not count toward the Workers free plan's 10 ms CPU limit, and no new cron trigger is needed. Four of the five free-plan slots are already used: energy, decay, KO, season.

Pulse sketch (`shared/src/world/pulse.ts`):
```ts
type WorldPulse = {
  v: 1; hour: number; hourSeed: string; daySeed: string; weekSeed: string;
  tide: "bloom"|"swelter"|"harvest"|"frost";          // weekly sky, see 1.2
  abundance: Record<BiomeId, Record<SpeciesId, number>>; // 0.1..2.0, see 1.3
  migrations: { species: SpeciesId; from: BiomeId; to: BiomeId; until: number }[];
  blight: string;                // base64, 64x40 cells x 3 bits (= fog grid, ADR-0028)
  hearts: { cell: number; hp: number; maxHp: number }[];
  momentum: Record<BiomeId, Record<TribeId, number>>;   // 0..1 share EMA
  events: ActiveEvent[];         // ids into data/events/*.json + params
  roamer?: { species: SpeciesId; denKey: string; until: number; hp: number };
  spotlight: Record<BiomeId, string>;  // curated site of the day per biome
  rumours: Rumour[]; mission: { id: string; progress: number; goal: number };
  titans?: unknown;              // [titans hook] reserved slot
};
```

---

## 1. Living world simulation

### 1.1 Clock: day and night per biome
A shared clock with no server state. Each biome cycles on a **6-hour web day**: dawn 1 h, day 2 h, dusk 1 h, night 2 h. Each biome is offset by `biomeIndex x 1 h`, so at any moment two biomes are in night and one is at dusk. A player who only browses on lunch breaks still sees every phase within a week. Night favours nocturnal species and makes Blight spread 1.5x faster. Dawn and dusk hold the "twilight" rares. The Hub map shades each continent by its phase.

This departs deliberately from Animal Crossing's real local clock (see lessons). People browse at fixed times of day, so a 24-hour cycle would lock each player into a single phase.

### 1.2 Weather and tides
- **Weather** comes in 3-hour blocks per biome. It is a seeded 1-D value noise over time, so it has persistence and storms build and fade, with no stored state. A site can shift one step from its biome's weather (`hash(denKey, block)`), so two news sites can differ.
- **Tide** is the weekly "season inside the season". The 4-week game season runs Bloom, then Swelter, then Harvest, then Frost. Each tide swaps one seasonal species per biome into the tables, so the dex can be completed in 4 weeks and the cycle repeats.

| Biome | Weathers (common to rare) | Signature effect |
|---|---|---|
| Swamp (news) | Mist, Drizzle, Clear, **Thunderhead** | Thunderhead: natives +10% Bite; "Stormnewt" spawns |
| Bazaar (shopping) | Bustle, Haze, Clear, **Gold Rain** | Gold Rain: +50% material drops, trade tax halved |
| Caverns (dev) | Still, Echo, Damp, **Glowfall** | Glowfall: glowing variants x3; Wits +10% |
| Reef (social) | Calm, Swell, Bloom, **Riptide** | Riptide: attackers -10% Guard (it favours defence) |
| Jungle (video) | Humid, Downpour, Clear, **Canopy Storm** | Canopy Storm: Howlers +10% Vigor; loud rares |
| Highlands (reference) | Clear, Gale, Snow, **Aurora** | Aurora (about 2%): highland rares x5 |

Battle effect: `BattleInput` gains `weather` and `phase`, and the bonus is capped at ±10% on one stat. That is a `BATTLE_VERSION` 2 change. The sim stays pure.

### 1.3 Ecosystems: abundance, predators and overhunting
Each species s in biome b has an abundance `A[b][s]`. The base is 1.0, the range is clamped to 0.1-2.0, and it lives in the pulse. The hourly update is:

```
A' = A + r·(A0 − A) − h·C/E + Σ links
r = 0.04/h (half-life ≈ 17 h)     C = catches of s in b this hour (count from the catch log)
E = max(5, 0.5 × players active in b)   h = 0.15
predator p of prey q:  A_p += 0.02·(A_q − 1);  A_q −= 0.02·(A_p − 1)   (discrete Lotka-Volterra)
```

Spawn weight is the base weight times A. What players see:
- **Overhunting:** when players farm a species, it thins out within hours and recovers over a day. Below 0.3 it is flagged as *Scarce*: catches give half rewards and a "watch, don't catch" Observation quest appears (see 2.1).
- **Food webs:** too many Bognewts means Heron-types get fat and common, and so on. This needs only a `preys` list per species in JSON. Six species per biome gives about 36 numbers per biome, about 216 in total.
- **Blight pressure:** natives in cells at intensity 4 or higher get `A −= 0.01·I` per hour, so the Blight visibly empties a region.

### 1.4 Migrations
Continent adjacency comes from `CONTINENTS`, a 3x2 grid: swamp-bazaar-caverns over reef-jungle-highlands, with vertical neighbours.
- **Scheduled:** a species marked `migratory` in JSON follows a route, one biome per week, seeded by `weekSeed`.
- **Pressure-driven:** if `A_home < 0.4` and a neighbour has more prey and less Blight, a herd moves. The species spawns in the neighbour at weight 0.3 for 48 h.
- The Hub draws the herds as animated sprite trails between continents. This is the cheapest "the world is moving" signal in the game.

### 1.5 The Blight: a spreading simulation players push back
- **Grid:** 64x40 cells of 4x4 tiles, the same grid as fog of war, at 3 bits per cell (intensity 0-7). That is 960 bytes. Any den's cell comes from `denKeyPosition`.
- **Spread (hourly):** for a cell with I of 4 or more, each 4-neighbour land cell gains +1 with probability `0.06 × (1 + I/8) × nightFactor × tideFactor`. The roll is `hash(hourSeed, cell)`.
- **Hearts:** each week's event seed places 1-3 Blight Hearts. A heart's cell stays at 7 until clans wear down its HP counter (about 2,000 HP at 100 players, scaling with weekly active players).
- **Push-back:** a new **Cleanse** action (2 energy, at the current site) adds cleanse points to the den's cell. In the tick, `I −= floor(points / (2 + I))`, so deep Blight takes coordinated effort.
- **Effects:** in cells at 4 or higher, guards decay 1.5x faster and *Blighted* variants spawn. A Blighted creature is caught normally. Seven days of care purifies it and leaves a permanent **Cleansed** trait, a story mark. Cells at 7 cannot be guarded. Cleansing is the main faucet for Blightshards, a crafting material.
- **Guard rails:** an adaptive spread rate keeps the Blight between 3% and 25% of land cells. It never wins and never disappears. It is the season's story antagonist: chapter text reacts to whether it is above or below 15%.

### 1.6 Tribe territory momentum
Each hour, compute every tribe's share of guarded den strength per biome (an SQL aggregate over `dens`). Then `momentum = EMA(share, 72 h)`. The leader per biome gets the planned biome-control buff. Tribes under 25% get a 1.25x war and cleanse multiplier, extending the season's underdog rule. The Hub draws **front lines** where neighbouring 4-tile blocks have different leaders, and the existing `territoryGrid` already does the drawing.

---

## 2. Emergent and procedural content

### 2.1 Quests and bounties, made on the device
- **Candidates:** `questsFor(playerId, daySeed)` deals 12 candidates from `data/quests/templates.json` with a seeded RNG.
- **Personal pick:** the extension chooses 3 daily quests and 1 weekly bounty. It weights the choice with a local biome-visit histogram: six decaying counters in `chrome.storage.local`, alongside fog, never uploaded. About 2/3 of the weight goes to "where you already roam" and 1/3 to "explore somewhere new". The player can reroll once a day.
- **Server check:** the server learns only which 3 of the 12 candidates the player took. That reveals no more than the biome every scout already sends. When the player claims, the server checks the template's condition against that player's own action log for the day: catches, scouts, cleanses, guards and care, all of which it already receives. A quest is therefore never "visit N sites", which would need browsing data. It is always about an act the player chose to take.
- **Template examples:** "Catch 2 {species} during {weather}". "Cleanse {n} times in {biome} at night". "Scout 3 dens held by {rivalTribe}". "Feed {yourCreature} at dawn". "Find {material} in the {biome} wilds" (a wild den). "Observe a Scarce {species}" (a scout while it is Scarce).
- **Rewards:** Seeds, materials and Bond XP. The weekly bounty also gives a rare lure. Quest rewards are about 40% of a daily player's soft-currency income.

### 2.2 Rumours: a story sifter
`world_tick()` runs about 15 SQL "sifters" over the hour's aggregates and emits up to 5 rumours. They follow the RimWorld and Dwarf Fortress approach of overgenerating, then surfacing the interesting part.
- **Forward-looking:** "A Glowmoth swarm stirs in the Caverns at dusk" when abundance is above 1.6 and dusk is due. "Thunderheads gather over the Swamp".
- **Backward-looking:** "Forkdeep changed hands 5 times today". "Emberclaw broke the Blight Heart of the Reef". "The 1,000th Highland Ibex was caught".

Rumours name curated landmarks only. A wild den appears as "deep in the {biome} wilds", never by its key (rule 3). Rumours also feed the Chronicle (see 4.3).

### 2.3 Shared and personal encounters
Each site has a 20-minute slot, aligned with energy regen. `spawnsAt` gives:
- **1 shared encounter**, seeded by `hourSeed, denKey, slot`. Everyone at github.com sees the same thing, which makes "it's at GitHub right now!" moments.
- **1 personal encounter**, also seeded by `playerId`.

Rarity bands are common 60%, uncommon 28%, rare 10% and epic 2%. Legendaries come only from roamers and events.

- **Anti-scan:** the functions are public, so a bot could scan all curated keys for epics. Caps make that pointless. Epics are limited to 1 per day per player. A shared rare has a **stock** of 10 catches per slot, counted in Postgres, then it "flees". The current slot's seed only exists after the hour starts.

### 2.4 Roaming legendaries, spotlights, community goals
- **Roamer:** one per week, picked by `weekSeed`. It hops between landmarks every 2 hours along a seeded path, and the Hub shows a "last seen" trail. Subduing it is a raid. Each player at that site in the window fights it with the sim, and the damage goes to a shared HP counter. When HP reaches 0, every contributor rolls to catch it (25%, guaranteed on the 3rd success that season). Nobody's creature is taken from anyone.
- **Site of the day:** one curated site per biome per day, chosen by `daySeed`, with 2x materials, boosted spawns and a banner on the map. **[titans hook]** On titan days, the spotlight defers to the titan.
- **Community goal:** the weekly world mission from the proposal (for example, purge 1M Blight points). It is one counter row with tiered rewards for every contributor.

---

## 3. Long-term depth

### 3.1 Genetics and breeding
- **Genome:** stored as jsonb on `creatures`, about 120 bytes:
  - potentials 0-15 for each of the four stats
  - two trait loci, each with two alleles from `data/traits.json` (for example *Nocturnal*, *Stormborn*, *Stubborn*, *Gentle*)
  - a variant gene: palette swap, with "shiny" at 1/256
  - size
- **Breeding:** two of your own creatures, or a clanmate's loaned with consent, at one of your dens. The egg takes one allele per locus from each parent. There is a 2% mutation chance per egg: a new trait, or a variant step.
- **Hybrids:** cross-biome pairs make hybrids listed in `data/hybrids.json`. A Glowmoth crossed with a Reef Puffer makes a Lanternfish.
- **Limits:** each parent has a 72 h cooldown, incubation takes 24 h, and you can breed at most 2 eggs a day. Parents are never consumed (rule 1).

### 3.2 Evolution branches, specialisation, bond
- **Evolution:** at Bond 40 and 80, a creature can evolve along branches with conditions taken from the living world. Glowmoth becomes Lanternmoth if it evolves at night in the Caverns, or Arcmoth if it evolves during Glowfall. That makes the weather and the clock matter years in.
- **Specialisation trees:** five roles (Guard, Striker, Scout, Carer, Forager), each with 3 tiers and 9 nodes. Points come from creature XP. A respec costs Seeds, which is a sink. Nodes give small capped bonuses: for example, Forager raises material yield, and Carer speeds KO recovery from 8 h down to 6 h at most.
- **Bond (0-100):** rises with care, fights together and time on guard. It unlocks a nickname, auras and the evolution gates. Bond never decays below its last 20-point tier, which respects the player's time.

### 3.3 Collections
The dex has tiers per species:
- Seen
- Caught
- All 4 tides
- All weathers
- Every evolution branch
- A variant

Biome completion gives titles. "Living dex" mode tracks one of each in your storage. The dex counts 36 species at launch of the depth phase, 6 per biome, plus about 20 hybrids and variants, which is already hundreds of dex cells.

### 3.4 Crafting and dens
- **Materials:** a new **Forage** action, 1 per site per day, rolls the site's node, seeded by `daySeed` and the den key. Each biome has two materials: swamp peat and reed, bazaar brass and silk, caverns crystal and wire, reef coral and pearl, jungle vine and amber, highlands slate and wool. Blightshards come only from cleansing.
- **Recipes** (`data/recipes.json`):
  - **Lures:** 30 minutes, boost one rarity band at the site you are on. Verified as a modifier in `spawnsAt`.
  - **Den fixtures:** up to 3 slots per den, at most +15% guard. They fade with the den.
  - **Incubators**
  - **Purifiers**
  - **Decorations**
- **Home Burrow:** a personal 8x6-tile den not tied to any site, so it raises no privacy issue. You decorate it, clanmates can visit, and its layout is about 1 KB of jsonb. Decoration is cosmetic, and it is where cosmetic purchases will live later (rule 5).

### 3.5 Economy
Currencies:
- **Seeds:** soft currency.
- **Materials**
- **Creatures:** tradeable under rules.
- **Laurels:** season prestige, not tradeable.

Faucets and sinks:
- **Faucets:** quests, cleanses, events, the daily login.
- **Sinks:**
  - crafting fees
  - respec
  - storage expansion (300 slots by default)
  - renames and dyes
  - a **5% trade tax**
  - a 1% listing fee
  - pure-status sinks like Neopets' Lever of Doom: a "Wishing Stone" with a 1/500 chance at an avatar

**Target coverage** (Seeds destroyed / created) is 0.8-1.0, read daily by an SQL report. Publish a monthly "Wildweb Economic Report", as EVE does.

Market rules:
- **Auction house:** accounts must be at least 7 days old. Buy limits are per item per 4 h, as on RuneScape's Grand Exchange.
- **Price bands:** listings outside 0.25x-4x of the 7-day median wait 24 h. This is not a hard band like RuneScape's 2007 one.
- **Creatures:** a 7-day trade lock after each trade, and 72 h after hatching.
- **Escrow:** trades go through escrow. There is no unbalanced gifting to accounts under 3 days old, matching existing gift rules. Every trade needs both parties' consent, so nothing is ever stolen.

### 3.6 Titles, prestige, seasons
- **Titles:** granted for dex tiers, Chronicle entries and mentoring.
- **Each 4-week season:**
  - Dens reset, as already planned.
  - Season rank (Laurels) and the season track reset.
  - Creatures, genomes, bonds, dex progress, titles, cosmetics and the Burrow are permanent.
- **No FOMO:** season-exclusive species **return every 3rd season** as a "returning migration", and the dex shows when. Destiny's director admitted their seasons had "too much FOMO".
- **Prestige stars:** each season's top tier adds a permanent star to the player card.

---

## 4. Social depth

### 4.1 Clans and diplomacy
Clans come from the proposal: 5-50 members inside a tribe. Each pair of clans has a diplomacy state:
- **Neutral**
- **Alliance:** within the tribe. Shared rally, shared raid credit, at most 3 alliances.
- **Rivalry:** declared, 7 days. Double war score between the two clans, and a public rivalry banner.
- **Truce:** after a war, 48 h with no challenges.
- **Blight Accord:** the only cross-tribe pact. It is co-op on a named Heart only, and fighting each other stays allowed elsewhere.

State changes need the clan leader plus one officer, with a 24 h cooldown.

### 4.2 Rivalries, mentoring
- **Nemesis:** if player B KOs player A's creatures in 3 separate fights within 7 days, a *Nemesis* tag appears. Avenging gives a 1.5x title-XP bonus. Hitting the same target again gives diminishing returns (from the proposal).
- **Mentoring:** veterans (30+ days old) adopt up to 3 newcomers (under 14 days old). Both earn Mentor tokens when the newcomer hits their first catch, their first den, Bond 40 and dex 25. That leads to a "Grove-Keeper" title line.

### 4.3 Shared world memory
- **Chronicle:** an append-only `chronicle` table of sifted events: great battles (a den flip with 8 or more participants), Hearts broken, firsts, records. It is shown as a scrollable history in the Hub and pinned to map positions. It is about 50 rows a week, so it stays tiny.
- **Named landmarks:** when a Blight Heart is broken, the top clan names the cleansed region. Names are built from curated word lists ("{Adjective} {Feature} of {ClanTag}"), so there is no free-text moderation burden. The name becomes a permanent label on the map, like EVE's B-R5RB "Titanomachy" monument.
- **Season map archive:** the planned season snapshot, now with the Chronicle overlaid.

---

## 5. Content cadence a solo developer can sustain

**Systemic content, which generates itself with zero authoring:**
- clock
- weather
- tides
- abundance and food webs
- migrations
- Blight spread
- momentum
- shared and personal spawns
- daily and weekly quests (from templates)
- rumours and the Chronicle
- roamer paths
- spotlights
- wars and diplomacy
- the economy

**Authored content, as data files:**

| File | Contents | Per-season authoring budget |
|---|---|---|
| `data/species/<id>.json` | stats, biome, rarity, phase/weather/tide affinities, preys, migratory route, evolutions | **+3-6 species** (art via the ADR-0029 pipeline) |
| `data/events/<id>.json` | trigger window, spawn and weather modifiers, mission, Heart count, chapter text | **1 event plus 1 story beat** |
| `data/quests/templates.json` | condition DSL (`{action, biome?, species?, weather?, phase?, count}`) | **+10 templates** |
| `data/recipes.json`, `traits.json`, `hybrids.json` | crafting, genetics | +5 recipes, +2 traits, +4 hybrids |
| `data/world.json` | weather tables, adjacency, rarity bands, tuning constants | tune only |

All of this is JSON validated by schema tests in `shared/` (rule 4: logic ships in the extension, content can be JSON). Art must ship in a release (ADR-0029 makes no network requests for art), so new species go out in a monthly release. Tuning and events can be remote JSON fetched with the pulse.

**Rhythm:**
- **Hourly:** pulse, weather, rumours.
- **Daily:** quests, spotlight, forage, care.
- **Weekly:** tide, migration, roamer, Hearts, world mission, clan war.
- **4-weekly:** season chapter, new species, an event, the economic report.
- **Every 3 seasons:** returning migrations.

At about 2 days of authoring per season, the systems carry the rest.

---

## 6. Research: 10 lessons applied to Wildweb

1. **Short shared windows recreate launch magic.** Pokémon GO's monthly 3-hour Community Day, where one species spawns "like crazy" with better shiny odds, is credited above everything else with reviving the game ([Forbes](https://www.forbes.com/sites/insertcoin/2018/08/14/what-saved-pokemon-go-community-days-deserve-a-lot-of-the-credit/)). **Wildweb:** a monthly 3-hour "Swarm Hour" event JSON, plus shared encounters per site.
2. **Endgame co-op gives catching a purpose.** Raids came second only to Community Days in that revival ([Forbes](https://www.forbes.com/sites/insertcoin/2018/08/14/what-saved-pokemon-go-community-days-deserve-a-lot-of-the-credit/)). **Wildweb:** roaming-legendary raids and Blight Hearts.
3. **Simple systems plus labels beat deep simulation.** RimWorld's stories come from apophenia: named characters, small casts, a few relationship labels. In the developer's words, "Nothing is hidden, because if players don't know a detail, it doesn't have story value" ([RPS](https://www.rockpapershotgun.com/how-rimworld-generates-great-stories)). **Wildweb:** a light Lotka-Volterra model and a cellular automaton rather than real ecology. Show every cause (Scarce, Blighted, Nemesis, Cleansed) in the UI, and keep traits to 2 loci.
4. **A storyteller paces events.** RimWorld's storytellers cycle threat and rest by colony strength ([RPS](https://www.rockpapershotgun.com/how-rimworld-generates-great-stories)). **Wildweb:** the Blight's adaptive spread, held between 3% and 25%, and Heart HP that scales with active players.
5. **Monuments to player history.** After B-R5RB, 7,548 players in a 21-hour battle, CCP placed the permanent "Titanomachy" wreck site where it happened, because players "had left an indelible mark on the universe" ([EVE](https://www.eveonline.com/news/view/the-bloodbath-of-b-r5rb)). **Wildweb:** the Chronicle and named landmarks.
6. **Taxes beat fixed prices as sinks.** EVE publishes its books; in May 2026, 208T ISK was created and 125T destroyed (coverage 0.60), with transaction tax the biggest sink. A share-of-wealth sink caps hoarding where fixed costs only delay it ([Teemo Game Design Lab](https://teemo.dev/game-design/concepts/currency-design/systems/faucets-and-sinks)). Neopets had no trade tax and has fought inflation for a decade. Its rescue tools were status sinks like the Lever of Doom and a 12.4B NP donation drive ([Alex Irpan](https://www.alexirpan.com/2018/11/10/neopets-economy.html)). **Wildweb:** 5% trade tax, status sinks, coverage tracked from day one.
7. **Rate limits beat price controls.** Old School RuneScape's Grand Exchange has no price limits, but per-item buy limits every 4 hours "to discourage players… monopolising critical items" ([Jagex](https://secure.runescape.com/m=news/the-grand-exchange?oldschool=1)). **Wildweb:** 4-hour buy limits, soft median bands, creature trade locks.
8. **Never invalidate the grind.** OSRS: "If you spend 100 hours trying to get a sword, that sword will be useful next month… We respect their time, and in turn they stick around". It also polls content, and an addition needs 70% yes ([Eurogamer](https://www.eurogamer.net/old-school-runescape-interview-why-people-still-playing-25-years-later)). **Wildweb:** soft resets never touch creatures, bond, dex or titles, and power creep stays capped (±10% weather, +15% fixtures). Later, let players vote on new species.
9. **Real time and "inconvenience" make daily return feel natural.** Animal Crossing's producer: "Animal Crossing is an inconvenient world": things change daily, and some bugs and fish appear only at certain times or seasons. Shared time gives players "common time, common place, unique reaction" to talk about ([Game Developer, GDC 2006](https://www.gamedeveloper.com/design/gdc-is-that-a-franchise-in-your-pocket-an-i-animal-crossing-wild-world-i-case-study)). **Wildweb:** tides, phases, daily forage and spotlights. The web day is 6 hours so that fixed-schedule browsers still see every phase.
10. **Seasons must change the world, not offer private content that vanishes.** Bungie: "This year's version of Seasons has too much FOMO… we are delivering the feeling of ephemeral private activities and rewards that go away" instead of an evolving world ([Bungie](https://www.bungie.net/7/en/News/article/48758)). **Wildweb:** season themes live in the shared world (Blight, hearts, migrations), and exclusives return every third season. Neopets' pets "get hungry but never die" and the game kept a 15-25-year core ([Alex Irpan](https://www.alexirpan.com/2018/11/10/neopets-economy.html)), which supports Wildweb's no-perma-death rule.

---

## 7. Scale and cost (free tiers)

| Item | ~100 players | ~2,000 players | Note |
|---|---|---|---|
| Pulse storage | 48 hourly rows plus 1 per day archived, about 0.5 MB a year | same | one row per hour, whatever the player count |
| Pulse delivery | inside the den-snapshot response (ETag) | **move to a static object** | see below |
| Worker requests a day | snapshot at 30 min = 4,800, actions about 6,000 → about 11k | 96k + 120k → **over 100k** | the free plan fits about 800-1,000 daily players |
| KV writes | 0 | 0 | no per-action KV (rule 6, ADR-0025) |
| `world_tick()` | about 20-60 ms of SQL per hour | about 200 ms | runs in Postgres, so it does not count against the Worker's CPU limit |
| Postgres size | about 30 MB a year | about 300 MB a year | raw action log kept **14 days**, then rolled up into `player_day_stats` and `biome_hour_stats` |
| Creatures | 100 × 200 × 300 B = 6 MB | 120 MB | storage cap of 300, archived "Sanctuary" rows compressed |

**Rules that keep it cheap:**
- **Computed, not stored:** no spawn, weather, quest or day/night state is ever stored. It is all derived.
- **Hourly rollups:** catches, cleanses and flips are counted once per hour, never per action, to feed the world.
- **One world write per hour:** about 720 a month.
- **The pulse rides the snapshot**, so there are no extra calls at alpha scale.
- **At about 800 daily players:** publish the pulse and snapshot hourly as a static JSON object, so reads stop costing Worker invocations. Options: R2 (10M free reads a month; needs a payment method on file, so ask Mikey) or Workers Static Assets. The other option is the $5 Workers plan after March 2027.
- **Claim verification is O(1):** re-derive one spawn and check one stock counter.

---

## 8. Prioritised roadmap (after the alpha: encounters, catching and dex in M3; challenge and KO in M4)

Ordered by how alive the world feels per unit of work. Each milestone is about one PR of 300-900 lines, with an ADR.

| # | Milestone | Data model | Endpoints / server | UI |
|---|---|---|---|---|
| **L1** | **World Pulse and clock** | `world_pulses(hour pk, pulse jsonb)`; `shared/src/world/{clock,pulse}.ts` | `world_tick()` RPC on the hourly cron; pulse embedded in `GET /dens/snapshot` | Hub continents shaded by phase; side panel shows "Dusk in the Caverns" |
| **L2** | **Weather, tides and living spawn tables** | `data/world.json`, species affinities; `weatherAt`, `spawnsAt` | catch-claim verification against the stored pulse; shared-stock counter; `BATTLE_VERSION` 2 weather modifier | weather badge and icon on the site card; map weather overlay |
| **L3** | **Blight simulation and Cleanse** | blight grid in the pulse; `blight_hour_points`; hearts | `POST /cleanse`; CA step plus hearts in `world_tick` | animated Blight fog on the Hub; Blighted variants; heart HP bars |
| **L4** | **Daily quests, rumours and spotlight** | `quests/templates.json`; `quest_claims`; local biome histogram | `POST /quests/accept`, `/quests/claim` (condition checked against the action log); sifter SQL | Quests tab in the Hub; rumour ticker in the side panel |
| **L5** | **Ecosystem abundance and migrations** | `biome_hour_stats`; abundance and migrations in the pulse | tick update and food-web links | Scarce/Abundant tags; herd trails on the map |
| L6 | Chronicle and named landmarks | `chronicle` | sifters write entries | Hub history, map pins |
| L7 | Forage, materials and crafting (lures, fixtures, Burrow v0) | `inventory`, `recipes.json` | `/forage`, `/craft` | inventory and Burrow |
| L8 | Genome, breeding and evolution branches | `creatures.genome`, `eggs.parents` | `/breed`, `/evolve` | breeding UI, branch preview |
| L9 | Roamer raids, world mission, Hearts as clan raids | `raid_hp` counters | `/raid/attack` | raid card |
| L10 | Market and auction, economy report | `listings`, `trades`, `ledger` | escrow, buy limits, tax | market tab |
| L11 | Seasons v2: Laurels, titles, prestige, returning migrations | `titles`, `season_ranks` | season cron | player card |
| L12 | Diplomacy, nemesis, mentoring | `clan_relations`, `mentorships` | — | clan tab |

**Top 5 first:** L1, then L2, L3, L4, L5. After L1-L3 (about 3 PRs), every tab change already shows phase, weather and Blight, and the map moves on its own hour by hour. L4 gives a reason to come back every day, and L5 makes player behaviour change the world.

**Open questions for Mikey:**
1. Is a 6-hour web day right, or should time follow the player's real clock?
2. Is a payment method on file for R2 acceptable at about 800+ players, or is the $5 plan the preferred path?
3. Should cross-tribe Blight Accords be allowed?
4. Should species votes be added later, the OSRS-style poll?
