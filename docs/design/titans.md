# Wildweb: Capitals & Titans (design doc)

*Lead design, 2026-12-30. For Mikey's review. Design only: no code and no PRs. Grounded in repo `main` @ 93b5e45 (docs/PLAN.md, shared/src/battle.ts, energy.ts, server/src/scheduled.ts, data/domains.json, docs/ART.md) and the policy note `wildweb-titans-policy.md`, whose safe rules this design follows.*

## TL;DR
The biggest sites become **Capitals**: permanent landmark cities, each with its own civic job (hub, market, quest-giver, stage, library, forge). Once a week a **Titan** wakes in one Capital. It is a huge spirit-creature that settled there long ago, and the Blight has stirred it. The week runs in three acts: **Blight Surge** (Mon–Wed, everyone cleanses together), then **Titan Hunt** (Wed–Sat, one shared HP pool, phases, roles, squad bouts), then **Citadel Contest** (Sat–Mon, tribes fight for the freed Capital in timed windows, and the winner gets its civic perk for a week). Titans and Capital names, looks, lore and abilities come from a **deterministic procedural generator** seeded by (site key, season seed). Curated overrides cover the mega-sites, and the world re-rolls every season. Each player earns rewards on their own (GW2 model), so a small group or a newcomer is never shut out. Clan and tribe boards count per head, in size brackets. Everything stays KO-only, server-authoritative and on the free tier.

---

## 1. Concept options

| # | Concept | Fun | Social | Replay | Risk |
|---|---|---|---|---|---|
| A | **Titans**: world bosses on mega-sites, one shared HP pool | High spectacle | Server-wide co-op | Weekly rotation | Gets stale if it's only a damage race |
| B | **Citadels / Wonders**: capture points that tribes and clans contest | High tension | PvP, clans | Ongoing | Zerging, offline sniping |
| C | **Blight Strongholds**: corruption needing a server-wide cleanse | Story stakes | Co-op | Ties into chapters | Low skill expression alone |
| D | **Capitals / hubs**: meeting points, recruiting boards, quest givers, event stage | Low adrenaline, high belonging | Strongest glue | Permanent | Empty-town feel at 100 players |
| E | **Grand Bazaars / markets**: themed vendors with rotating stock bought with in-game Shells only | Collection chase | Light | Weekly stock (Xûr pattern) | Economy inflation |

**Recommended blend: D + E as the permanent layer, with A → C → B as the weekly event layer at one Capital.**
- Capitals give the big sites a reason to matter every day without fighting, and that's what makes the world feel inhabited (D/E).
- The weekly cycle chains the three event concepts into a story. The Blight stirs a Titan (C). Players beat it together (A). Then the tribes fight over who gets to guard the freed Capital (B). This covers co-op, then PvP, then clan wars in one beat, so it's never "just a boss".
- The Capital under attack is the one whose civic service is at stake. If the Titan isn't beaten, that Capital is **Besieged** for the weekend: its market shuts or its quest board dims. That puts real stakes on the hunt without taking anything from anyone.

### Which site gets which role
Roles are data, not code (`capitals.json` plus remote overrides), so any of them can move, be renamed or be removed within 24h (policy rule 9). Names below are curated overrides. Titans are creatures that settled at the place, never the company (policy rule 5).

| Site key (aliases) | Biome | Capital (civic role) | Titan override (example) |
|---|---|---|---|
| google.com | Caverns | **The Wellspring**: daily/weekly quest board, world chronicle | Quillon, the Wellspring Oracle (crystal moth-sphinx) |
| youtube.com | Jungle | **The Canopy Stage**: weekend festivals, replay theatre for top bouts | Thunderhide, Drum of the Canopy (howler-mammoth) |
| wikipedia.org | Highlands | **The Cairn Library**: sanctuary (no PvP), dex lore, mentor matching | Old Ledger, Ibex of the Cairns (*defend* event: players protect it from the Blight) |
| reddit.com | Reef | **The Thousand Burrows**: clan recruiting and LFG boards | Murrowmaw, the Burrow Mother (giant reef-mole) |
| amazon.com (.co.uk, .de, …) | Bazaar | **The Long Caravan**: Grand Bazaar, main rotating market | The Hoard-Wyrm (gilded serpent of crates) |
| walmart.com | Bazaar | **The Provision Hall**: crafting materials and bulk supplies | Larderback, the Patient Tortoise |
| ebay.com | Bazaar | **Hagglers' Ring**: player trading post (once trading ships) | Magpie Regent |
| apple.com | Caverns | **The Glass Orchard**: dye-works and cosmetic boutique | The Gleamstag (crystal-antlered stag) |
| github.com | Caverns | **The Forge-Hive**: crafting hub, gear recipes | Cinderwasp Queen |
| facebook.com | Reef | **The Old Commons**: tribe rally square, squad rally broadcast | Shoalheart, the Gathering Whale |
| x.com (twitter.com) | Reef | **The Murmuration Spire**: town crier, world news ticker | The Murmuration (a titan made of a starling flock) |
| netflix.com | Jungle | **The Lantern Theatre**: night market (opens during server night) | The Dreaming Leviathan |

All twelve Capitals rotate as Titan hosts **evenly**, so no site is ever "the Blight's home". Wikipedia's slot is a role reversal: you defend its guardian. Players should be able to tell the difference between a hub and a target at a glance. Two Titans at once (one per hemisphere schedule) starts at ~1,000 weekly players.

---

## 2. Precedents and lessons

- **Pokémon GO raids / Gigantamax.** Raids last 45 minutes, in groups of up to 20 ([Niantic help](https://niantic.helpshift.com/hc/en/6-pokemon-go/faq/2187-what-are-raid-battles)). Gigantamax splits up to 100 players into groups of four or fewer. "Each group fights in its own battle, but all groups share the boss's HP" ([Bulbapedia](https://bulbapedia.bulbagarden.net/wiki/Max_Battle)). Remote play takes a pass, is capped at 10 a day, and pays slightly less than in-person ([Niantic](https://niantic.helpshift.com/hc/en/6-pokemon-go/faq/2487-joining-battles-remotely)). Entry particles are "only spent upon the successful defeat" of the boss ([Niantic](https://niantic.helpshift.com/hc/en/6-pokemon-go/faq/4797-collecting-max-particles-and-dynamaxing-or-gigantamaxing-pokemon-1729887059/)). Power Spots move around the map. **Lesson:** small async squads feeding one global HP pool is exactly our shape. Don't make location a hard gate. Refund a failed attempt.
- **Guild Wars 2 world bosses.** Bosses run on a fixed public timetable ([GW2 wiki](https://wiki.guildwars2.com/wiki/The_Megaserver_System:_World_Bosses_and_Events)). Loot is given "to each player that participated, as if they were the only participant", and difficulty "scaled dynamically based on the number of active participants" ([GW2 wiki](https://wiki.guildwars2.com/wiki/Dynamic_event)). The bonus chest is once per account per day ([GW2 wiki](https://wiki.guildwars2.com/wiki/World_boss)). **Lesson:** use independent personal loot (no kill-stealing, no tagging fights), scale HP to turnout, and cap loot per day.
- **Destiny raids and Xûr.** Raids are 6-player and phase-based, with jobs and role mechanics, a weekly lockout and no matchmaking ([Destinypedia](https://www.destinypedia.com/Raid)). Guided Games pairs solo players with clans ([Bungie](https://help.bungie.net/hc/en-us/articles/360049198951-Guided-Games)). Xûr's stock rotates from Friday to the Tuesday reset at a fixed bazaar ([destiny.wiki](https://destiny.wiki/wiki/X%C3%BBr)). **Lesson:** phases that need roles beat pure damage races. Give solo players a clean way into clan content. A known weekly vendor rhythm creates appointment play for markets.
- **EVE sovereignty and structures.** Sov structures can only be attacked in a vulnerability window the owner chooses ([EVE support](https://support.eveonline.com/hc/en-us/articles/203728711-Vulnerability-Window)). A beaten layer goes into reinforcement and comes back at a set time ([EVE support](https://support.eveonline.com/hc/en-us/articles/208289385-Upwell-Structures-Vulnerability-States)). Extra entosis links don't speed up a capture, and activity makes holdings harder to take ([EVE Uni](https://wiki.eveuniversity.org/Sovereignty)). **Lesson:** use capture **windows**, not 24/7 contests, so nobody is farmed while asleep. Cap the speed-up from numbers.
- **Foxhole.** Persistent wars run for weeks and are won through victory towns ([Foxhole wiki](https://foxhole.wiki.gg/wiki/World_Conquest)). Logistics roles are as valued as fighting ([Foxhole](https://www.foxholegame.com/faq)). Stalled wars needed a forced end ([AUTOMATON](https://automaton-media.com/articles/newsjp/foxhole-20250130-326896)). **Lesson:** non-combat roles matter. Always have a hard end time.
- **Clash of Clans clan war.** Clans are matched by strength. Each member gets two attacks, and only the best attack per base counts ([Supercell](https://supercell.com/en/games/clashofclans/blog/news/clan-wars-explained-part-2-battle-day), [matchmaking](https://support.supercell.com/clash-of-clans/en/articles/clan-wars-matchmaking.html)). Losers still get 50% of the war bonus. **Lesson:** a fixed number of attempts per person makes every member count and blunts big-clan zergs. Pay losers something.
- **r/place.** One pixel per account every ~5 minutes stopped anyone dominating alone, and coordination through Discord and overlays became the fun. Streamers turned into warlords who drove smaller communities out, and bot farms appeared (sources in `precedents-research.md`: [Reddit recap](https://www.reddit.com/r/reddit/comments/tyjkzg/rplace_the_recap_part_1), [Vice](https://www.vice.com/en/article/twitch-influencers-ruined-rplace-for-everyone), [r/RedditEng](https://www.reddit.com/r/RedditEng/comments/wro64p/how_we_built_rplace_2022_bots_and_safety/)). **Lesson:** a hard per-human rate cap is the fairness primitive. Give communities real coordination tools. Bracket and per-head boards so the biggest group doesn't win everything.

---

## 3. The loop

### 3.1 Weekly calendar (UTC; Mikey's PT in brackets)
| Act | When | What |
|---|---|---|
| **Blight Surge** | Mon 17:00 → Wed 17:00 (09:00 PST) | The chronicle names the week's Capital. A global **Cleanse meter** fills through Cleanse actions from any site in that biome. |
| **Titan Hunt** | Wed 17:00 → Sat 17:00 | The Titan wakes. If Cleanse reached 100%, it's **Calm** (−15% HP, plus a Purified bonus chest). If not, it's **Blighted**: an extra phase, Blight fog on that biome's map, and harder minions. |
| **Citadel Contest** | Sat 17:00 → Mon 17:00 | Only if the Titan fell. The freed Capital becomes a Citadel with four 90-minute capture windows: Sat 19:00, Sun 03:00, Sun 11:00, Sun 19:00, covering EU, US and APAC evenings. |
| **Besieged** | Sat 17:00 → Mon 17:00 | Only if the Titan survived. That Capital's civic service is closed for the weekend. The Titan comes back at −15% HP the next time this Capital is drawn. |

Two daily **Surge Hours** (18:00 and 02:00 UTC) give +25% contribution and faster squad fills. This is GW2's shared clock for coming together, but nobody misses out by skipping it.

### 3.2 Encounter (presence, never prompted)
- The extension already knows the active tab's site on the device (ADR-0024). When the tab is a Capital, the side panel shows its Capital card. During a Hunt, the badge turns into the Titan's sigil and the panel shows the Titan sprite, its HP bar and the phase. This is the "it's *here*" moment.
- **Combat contribution doesn't depend on location.** You can attack from any site in the Titan's biome at full strength, or from anywhere else at 60% ("Far Echo"). Being on the Capital earns only a daily **Witness stamp**, which is cosmetic (5 stamps = a title, and it's capped). This follows policy rule 6: we reward presence with a cap, never clicks or page loads. We never prompt "go to X", and nobody is pushed onto a site they avoid.
- Notifications come from client alarms that diff the cached snapshot, at most 2 a day and opt-out. Example: "Quillon, the Wellspring Oracle has woken in the Caverns. Join from any Caverns site." The location label is plain text.

### 3.3 Contribution
**Strike bout (3 energy).** You pick up to 3 healthy creatures that are at home. The Worker runs `simulateTitanBout`, which is `simulateBattle` with an optional `maxRounds`; dens stay on BATTLE_VERSION 1. The Titan avatar is the defender with effectively unlimited HP for the bout (9,999). The fight is capped at **8 rounds**, or **4 in Cautious stance**. Your contribution is the sum of your hits on the Titan. The `denBiome` is the Capital's biome, so native species get the existing +10% home advantage. The Titan's Bite is tuned so a creature has ~15–25% odds of a KO per full bout and ~5–10% in Cautious. **KO follows rule 1 exactly: 8h recovery at home. Nothing is ever lost.** The seed is `hash(serverSecret, eventId, playerId, attemptNo)`, and the client replays it from the returned hits.

**Squad bout.** Up to 3 players with 2 creatures each share one bout via a 3-emoji squad code, with a 20-minute lobby. Damage splits evenly among them and each gets **+20%**. This is the Gigantamax "own battle, shared HP" model, and clan "Hunt orders" hand out the codes.

**Support roles (2 energy, no KO risk):**
- **Ward.** Post a guard to the Titan's rampart. This fills a global Ward meter that lowers the Titan's Bite for everyone, and it's required in the shield phase.
- **Scout.** Each scout has a chance to reveal the Titan's **weak species** for the phase. Once enough scouts land globally, that species gets +50% Bite.
- **Cleanse.** Fills the Blight Surge meter, and during the Hunt it clears Blight minions.
- **Tend.** Feeding or playing with a clanmate's creature that's at home gives that clanmate +1 Titan attempt that day, once each way. This adds social glue, and recovery stays untouched.

**Attempts:** energy is the limiter (1 per 20 min, cap 12). There's a hard cap of **6 Titan actions a day**, the same number for every account, like r/place's one-per-human rule. A bout that hits a server error is refunded (the Pokémon GO lesson).

### 3.4 Shared HP, phases, scaling
- `hp_max = activePlayers7d × 4 attempts × medianBoutDamage × 0.65`, so the planned kill lands around Friday when turnout is normal. If a Titan dies before Thursday 17:00, the next one gets +15% HP. If it survives, −15%. GW2-style scaling, cheaply.
- **P1 Awakening (100→60%):** plain damage.
- **P2 Bulwark (60→25%):** a shield cuts damage to ×0.25 until the Ward meter is full. The shield comes back every 6h, so coordination keeps mattering.
- **P3 Frenzy (25→0%):** the weak species is revealed through Scout. Minions join the defender side.
- **Blighted bonus phase (before P1):** a Blight Husk must be Cleansed before the Titan takes full damage.
- Attacks in the 10 minutes after the kill still count toward participation, so nobody gets "I missed it by 30 seconds".

### 3.5 Rewards (personal, never taken back)
- **Tiers** count actions, not damage, so newcomers earn what veterans earn: T1 = 1+ actions, T2 = 4+, T3 = 10+ over the Hunt and Surge.
- **On a kill:** a Titanfall chest (Shells, materials, lures). T2 adds a **Titan-touched egg** roll: a cosmetic variant of a species with the same stats. T3 is guaranteed after 3 events without one (pity). One co-op-only species per season is in the T3 pool. Purified weeks add a bonus chest. Accounts under 3 days old get T1 only, which slows multi-accounting.
- **Titles and cosmetics:** "Oracle-Breaker · S1W3", Witness titles, banner pieces. The **Lucky Strike** cosmetic goes to a random contributor, not the last hit, so there's no sniping.
- **On a failed Hunt:** everyone still gets 50% of the T1 chest (the CoC loser bonus).
- **Boards (cosmetic only):** personal top 50, plus clan and tribe boards **per head** in brackets (clans 5–15, 16–30, 31–50). The top clan in each bracket flies its banner on the Capital's map tile for a week.
- **Superseded (ADR-0700, Hark on PR #313):** clan/Titan boards use the shipped clan size brackets (1–30/31–100/101–500/501+), not the 5–15/16–30/31–50 brackets above — one bracket system for wars and Titan boards alike.

### 3.6 Citadel Contest, clans and tribes
- The Citadel is a special den with 9 guard slots. Capture uses the **existing den challenge** (M4 battle and KO) and is only possible inside a window. A tribe scores 1 point per minute held. Like EVE, extra attackers beyond a full team don't speed things up. Tribes under 25% active share score ×1.5, matching the season underdog rule.
- At Mon 17:00 the tribe with the most points **holds the Capital for 7 days** and gets its **civic perk**. Perks are convenience or cosmetic only: Long Caravan 10% off plus one exclusive cosmetic slot; Wellspring +1 quest reroll a day; Canopy Stage picks the next festival theme; Forge-Hive −10% craft cost; Old Commons 2 rally pings a day; Library extra lore pages. Clans that guard during the windows get clan XP.
- **Clan wars (M5):** that week's war score adds per-head Titan contribution and Citadel minutes held, alongside den flips. Truce outside windows means nobody is farmed while offline.
- **Story:** each season is a chapter. The week's outcomes are written to the Wellspring chronicle ("Week 3: the Caverns stood purified; Tidewalkers keep the Wellspring"), and the season finale is a two-Titan Blight convergence.

### 3.7 Capitals every day (hubs and markets)
- **Wellspring quest board:** 3 daily and 1 weekly quest, done anywhere, using the existing actions. The holder tribe gets a reroll.
- **Recruit and LFG boards (Thousand Burrows):** **templated** posts only (clan, tribe, timezone band, tags such as "casual", "titan hunters", "newbie-friendly"), 1 per clan, expiring after 72h. No free text means no moderation load. Solo players browse them like Destiny's Guided Games.
- **Canopy Stage:** a weekend festival (biome theme with +spawn weight) and a replay theatre for the week's best bouts.
- **Markets:** the stock is `hash(week, marketId)`, so the client renders it with no request. Items: cosmetics, dyes, lures, materials, common eggs. Bought with **Shells only**, with weekly per-item limits, and Shells are sunk through crafting so they don't inflate. A **Wandering Peddler** (a Xûr pattern) visits one bazaar Capital from Friday to Tuesday. Real money stays cosmetics-only (rule 5), and nothing on any market is power you can't earn.
- **Hub features are usable from any site** and from the Hub web pages. Being on the site only changes the art and gives the Witness stamp.

---

## 4. Procedural Titan and Capital generator

**Goal:** every Capital, and later every notable den guardian, gets a unique, original, biome-flavoured identity that's the same for everyone, costs no server writes, can be overridden and re-rolls each season.

- **Seed:** `createRng("titan:v1:" + siteKey + ":" + seasonSeed)` from shared/rng.ts. `siteKey` is the canonical curated domain (aliases fold together, e.g. twitter.com → x.com). Long-tail guardians use the hashed den key, so raw domains never enter the generator's output on the server. The same seed gives the same Titan on client and server; `generatorVersion` is part of the seed.
- **Names (grammar):**
  - `Name := [Given ", "] Title` with `Title := "the " Epithet " " Form` or `Form " of the " BiomePlace`. Example: "Quillon, the Wellspring Oracle", "Vesk, the Lantern-Eyed Mammoth".
  - The place label "of amazon.com" is rendered **separately as plain text** (policy rule 1).
  - Banks are per biome × tier: ~60 epithets, ~30 forms, ~40 given-name syllable pairs.
  - **The name is never built from the domain's letters**, so it can't be a parody mark (rule 10).
  - Output is filtered against a blocklist: brand tokens of the top 1,000 domains, slurs, and negative words such as corrupt, greedy, spy, fake, all-seeing.
- **Look (modular pixel art, original only):**
  - 96×96 sprites (2× the 48 px creature grid), built from layered parts per biome: body (6), head (6), limbs (4), crest/horns (6), back feature (4), eye glow (3).
  - Palettes are 5 ramps per biome from the ART.md anchors, plus one rare ramp per tier. That's ~17k combinations per biome.
  - **There are no brand colours anywhere:** palettes come only from the reviewed biome set, and an override can add `avoidRamps` for a site whose brand hue happens to match.
  - Capitals use the same system for buildings: plinth, hall, roof, tower, banner.
  - Assembled on canvas in the side panel, bundled, no remote code. The parts atlas is ~150 KB, within ART.md's 600 KB budget.
- **Lore:** 2 templated sentences from biome slot banks ("Long before the first caravans, {Form} slept beneath {place}. The Blight has troubled its dreams."). Tone is checked to be positive or neutral. The Titan is a guest spirit, never the company.
- **Abilities and stats:**
  - Titan stats come from tier and turnout (`hp_max` from §3.4). Bite, Guard and Wits come from a tier base × an rng spread of ±10%.
  - Each Titan rolls 2 traits from a biome pool that map to sim modifiers, e.g. Swamp "Murk" −2 Wits for attackers; Caverns "Crystal Hide" +Guard in P2; Reef "Undertow" picks targets by lowest HP.
  - It also rolls a weak species (one of the 6) and a shield style (Ward meter or a Cleanse race).
  - All modifiers live in shared/ and are bounded, so bouts stay fair and testable.
- **Overrides:** `data/capitals.json` (bundled) holds role, aliases and optional fixed name, parts, palette and lore per mega-site. A remote JSON block in the den snapshot (`world.overrides`: rename, hide, swap role, avoidRamps) can **rename or remove any site's Titan or Capital within 24h** (rule 9), with no extension release.
- **Seasons:** every 4-week season changes `seasonSeed`. Every generated Titan is re-rolled ("the Oracle sleeps; a new spirit settles"), and the old ones go into a **Hall of Titans** archive, which players collect via titles. Curated mega-sites can keep a hero identity across seasons, or take a per-season variant (`variants[season]`).
- **Review step:** a `pnpm titans:preview <season>` script renders a contact sheet of every Capital and Titan for Mikey to approve before the season goes live.

---

## 5. Scale on $0 (Workers free + Supabase free)

- **One RPC per action.** The Worker validates the session, checks the rate limit (existing Postgres fixed window, ADR-0025), runs the sim in TS (well under the 10 ms CPU cap: ≤8 rounds × ≤9 fighters), then calls `titan_act(...)`. That single transaction:
  - spends energy and checks the daily cap and creature state (home, not KO'd, not guarding);
  - upserts `titan_contrib` for (event, player);
  - runs `UPDATE world_events SET hp = greatest(0, hp − d) ... RETURNING hp, phase` and advances the phase lazily when a threshold is crossed;
  - writes KOs.
  
  Idempotency key: (player, eventId, attemptNo).
- **Reads ride the existing den snapshot:** a `world` block with the active event, HP bucketed to 1%, phase, meters, end time, Citadel owners and overrides, cached 600 s. The action response returns live HP, so the bar feels live after every bout with zero polling.
- **Rollups go on the existing hourly cron** (`0 * * * *`). The free plan allows **5 cron triggers per account** and 4 are already used ([CF limits](https://developers.cloudflare.com/workers/platform/limits/)). `titan_tick()` advances the calendar, decays shields, writes boards (top 50 per scope as jsonb into `titan_boards`), and closes events and issues chests. **No KV writes** (1,000/day cap).
- **Request budget:** ~13 extra requests per active player per day (6 actions, 4 support, 1 claim, ~2 board opens). That's ≈1.3k a day at 100 players and ≈26k at 2,000, inside 100k alongside existing traffic. The snapshot itself is the bigger cost at thousands. **Trigger:** past ~800 daily players, publish the snapshot JSON from the cron to a public static bucket (R2 or Supabase Storage) so badge polls stop hitting the Worker.
- **Contention:** a single hot row is fine for tens of updates a second. If peaks exceed that, use 16 `titan_hp_shards` rows (random shard per hit) summed by the tick and in the RPC's phase check.
- **Storage:** ~120 B per contrib row. 2,000 players × 52 weeks ≈ 12 MB a year. Prune to per-event summaries after 8 weeks.
- **Anti-cheat:** the client sends ids only. The server picks the seed, runs the sim, and owns HP, energy, caps and timers. Other checks:
  - The per-account daily cap is the real limit, so bots gain nothing over a human.
  - Turnstile at signup, plus the 3-day age gate for tiered loot.
  - Anomaly flag on accounts created during an event that max out their actions.
  - Squad codes are single-use and only work within a tribe.
  - Citadel windows are enforced server-side.

## 6. Privacy and brand safety
- The extension sends nothing on tab change. An action sends only `eventId`, plus creature ids. A Strike from a Capital doesn't even tell the server you're there, because Echo attacks are identical. The **Witness stamp** sends the curated Capital key once a day, only when the player taps "Witness" (a player action, curated name, rule 3). We store the date and nothing else.
- No content scripts, no host permissions, no page fetches, **no favicons** (policy rules 7–8).
- Real domains appear only as plain-text place labels. Names and art are fictional and original. There are no logos, brand colours, typefaces or mascots, and no UI that looks like a site's own or like a browser warning.
- A **standing disclaimer** goes in the panel footer, the Hub and the store listing: "Wildweb is not affiliated with, endorsed or sponsored by any website shown. Site names identify locations only."
- No brand names appear in Wildweb's own name, icon, promo art or any sellable cosmetic. We publish a contact address and can rename or remove a site's Titan or Capital in under 24h (snapshot override).

---

## 7. Build plan (5 PR-sized milestones)

Prerequisites: M4 (challenge, KO) for T1 and T4, and M5 clans for T4's clan hooks. T1–T3 can ship before clans.

**T1 · World events + first Titan (hand-spawned)**
- Data: `world_events` (id, kind blight|titan|citadel, capital_key, season, starts_at, ends_at, status, hp_max, hp, phase, meters jsonb, result), `titan_contrib` (event_id, player_id, damage, actions, roles jsonb, last_at; PK both), `titan_claims`.
- Shared: `titan.ts` (`simulateTitanBout`, optional `maxRounds` in `BattleInput`, phase thresholds, caps).
- Endpoints: `POST /titans/:id/strike {creatureIds, stance}`, `POST /titans/:id/claim`, `world` block in `/dens/snapshot`. RPC `titan_act`.
- Extension: Titan card (sprite placeholder, HP bar, bout replay, actions left), disclaimer footer.
- Ops: spawn by SQL. ADR.

**T2 · Procedural generator + Capitals config**
- `shared/procgen/` (names grammar, blocklist, lore, traits, stats), `data/capitals.json` with 12 Capitals and overrides, snapshot `world.overrides` (rename/hide in 24h).
- Parts atlas and canvas assembler in the extension, `titans:preview` contact-sheet script, art-budget test.
- Tests: determinism, blocklist, no-domain-letters naming, palette in allowed ramps.

**T3 · Hunt week**
- Calendar automation in `titan_tick()` on the hourly cron. Phases P1–P3, Ward / Scout / Tend (`POST /titans/:id/support {role}`), squad bouts (`POST /titans/:id/squad` create/join), Surge Hours, HP auto-scaling, refunds, reward tiers and Titan-touched eggs with pity.
- `titan_boards` plus `GET /titans/:id/board?scope=me|clan|tribe`. Alarm-diff notifications. Witness stamp.
- Scale switch: optional HP shards.

**T4 · Blight Surge + Citadel Contest + civic perks**
- Cleanse meter and Calm/Blighted branch, Blight fog flag on biome, Besieged state.
- Citadel as a 9-slot den with window-gated challenge (`POST /citadels/:key/challenge`), `citadel_points`, `capital_control` (key, tribe, held_until), underdog ×1.5.
- Perk application. Clan war score hooks and clan XP. Chronicle entries.

**T5 · Capitals daily: hubs and markets**
- `player_wallet` (Shells), market stock from `hash(week, marketId)` (shared), `POST /markets/:id/buy` with weekly limits, Wandering Peddler.
- Wellspring quests (`quests` derived from day seed, `quest_progress`).
- Templated recruit board (`hub_posts`, `GET/POST /hubs/burrows/board`), Canopy Stage replays.
- Hub web pages for the boards, the chronicle and the Hall of Titans. Snapshot-to-static-bucket switch when needed.

## Open questions for Mikey
1. KO risk in Titan bouts follows the 8h rule as-is, softened with Cautious stance and Ward. Is that OK, or do you want a separate shorter "Dazed" state? That would be a rule change.
2. Is the Witness stamp (cosmetic, capped, tap-to-claim) enough of a "be there" hook? The policy rules out paying more for being on the site.
3. Should the currency be called Shells?
