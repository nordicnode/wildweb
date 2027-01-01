# Whole-game cohesion audit: depth, content, features, polish, integration, fun

Status: design (no feature code). ADR-0125. Author: Hark (lead developer; owns the design calls). 2026-12-31.

Mikey, 2026-12-31: *"As extensive as our plan is, there are still a lot of areas lacking in depth, content, features or polish. Every system must be cohesive, everything must integrate nicely, and the player flow must be intuitive and fun. These are high standards we hold across the whole project."*

This doc is the honest state of every system on `main` (`b67de6a`) plus the open PRs, judged against that bar, and the plan that ties the systems into one game. It sits next to `onboarding-v2.md` (#122, ADR-0123), which already owns the first-session flow, navigation and copy; this doc does not repeat that plan, it builds on it.

---

## 1. Quality bar (the standard)

A system is done when a player would miss it if it were removed. Concretely, every system and every PR must meet all six:

1. **Depth.** It offers a real choice (what to spend, where to go, which creature, when), and a player who understands it plays better than one who does not.
2. **Content.** There is enough variety that the tenth time feels different from the first (species, templates, events, outcomes).
3. **Features.** The loop is closed: it has a way in, a way out, a reward, and a reason to come back. No half-loops (a currency with nothing to buy, an item with no way to get it, a stat nothing raises).
4. **Polish.** Every action has feedback (sound-free, but visual: a burst, a number, a line of copy in plain words), every empty state says what to do next, and it is checked in the real built extension (AGENTS.md playtest standard).
5. **Integration.** It takes at least one input from another system and feeds at least one other system. An island is a bug.
6. **Fun today, this week, this season.** We can say in one sentence why a player cares about it in a 10-minute session, over a week, and over a 4-week season.

The short form of this bar is added to `AGENTS.md` as "Quality bar: cohesion, depth, fun (Mikey, 2026-12-31)".

---

## 2. How this audit was done

- Fresh clone of `main` at `b67de6a` (MS1 map tiles, #120). Read README, AGENTS.md, HANDOFF, PLAN, CODE-AGENT-BRIEF (queue: E1 → B5 → B6 → Tasks 11–15), the DECISIONS index, every file in `docs/design/` and `onboarding-v2.md` on `design/onboarding-v2` (#122).
- Read the code behind each system: `shared/src/` (constants, encounter, creature-stats, quests, clans, tend, world/*, battle/v2/*), `server/src/` (every route in `app.ts`, `challenge.ts`, `encounters.ts`, `blight.ts`, `quests.ts`, `clans.ts`, `breeding.ts`, `eggs.ts`, `scheduled.ts`, `config.ts`), `extension/src/` (`sidepanel.ts`, `panel-state.ts`, `notify.ts`, `hub/main.ts`, `hub.html`), `data/*.json` and `supabase/migrations/` (0001–0041).
- Skimmed the bodies of open PRs #99, #101, #110, #111, #113, #114, #115, #117, #118, #121, #122.
- The player-experience column draws on the real-build screenshots and first-run walk in `onboarding-v2.md` §2–3 (taken on `b67de6a`). This audit did not run a new playtest; where a claim is about what is on screen it cites that doc or the code that draws it.

---

## 3. The systems map

Each system: what exists in code, what the player actually experiences, inputs and outputs, and its loop. "→" means "feeds".

### 3.1 Browsing → biomes and site sorting
- **Code.** Curated ~1,000 sites (`data/domains.json`), category table of 78,926 sites (`data/site-table.bin`, ADR-0130), opt-in page signals (ADR-0131), stable wild dens with the biome fixed at first claim (ADR-0135), 20 s real-visit rule and soft daily cap (ADR-0043, `extension/src/visits.ts`), error pages excluded (#121).
- **Player sees.** A biome banner and sky line on the site card, the toolbar badge (tribe colour of the holder, never explained), fog lifting on the Hub map.
- **In / out.** In: the tabs the player visits. Out → spawns, dens, quests (biome conditions), the map (placement, fog), Blight (per-biome spread rate), bustle.
- **Loop.** Browse → a site becomes a place. It is the spine of the game and is well built.

### 3.2 Wild encounters, catching and the dex
- **Code.** One spawn roll per site per player per hour at 30% (`ENCOUNTER.spawnChance`), one catch try per spawn at 1 energy, catch 80/55/30% by rarity (`CATCH_CHANCE`), wilds tilt rarer (`TIER_WEIGHTS`), live genomes from 50 bases with variants (ADR-0038), Blighted spawns, abundance weights (ADR-0109), `/me/dex` with seen/caught/owned counts.
- **Player sees.** Often nothing in the first minutes (20 s + 30% roll; onboarding-v2 §4.1). When a spawn appears: one Catch button and a coin flip. The dex is a collapsed line at the bottom of a ~4,000 px panel; the Hub Dex tab says "Coming soon" (`hub.html:73`).
- **In / out.** In: biome, phase, weather, abundance, Blight. Out → roster, dex, partner XP (25), quests (11 of 26 daily templates are catch/dex), abundance (over-catching thins a species).
- **Loop.** See → catch → dex +1. There is no decision in the catch itself, and nothing to do with the tenth copy of a species.

### 3.3 Creatures, genomes, breeding and eggs
- **Code.** Procedural creatures from 50 bases, families, variants (Shiny, Frost, Gilded, Spectral, Titanborn…), quality gate. Genes 0–15 per stat, temperaments, size. Breeding `POST /breed` (72 h parent rest, 2 eggs/day, gene inheritance + 2% mutation, ADR-0103). Eggs hatch in 24 h (ADR-0102) from scouting, quests, Hearts, clan goals and breeding. A "Care" number (ADR-0017 bonus) that no action raises (`CARE` in `constants.ts`; no care route exists).
- **Player sees.** Lovely one-of-a-kind creatures (the strongest asset in the game), a card per creature with stats, text editors and a "Care 1" line. Breeding and eggs are text cards.
- **In / out.** In: catches, eggs. Out → battle (stats, types), guards, the reason to collect. Traits (`data/traits.json`, 24 + 12 Adept) and bond exist only in battle data: no creature stores a trait, and bond is hard-coded 0 (`server/src/challenge.ts:170`, `app.ts:341`).
- **Loop.** Catch or breed → a better or rarer creature. Breeding has real depth (genes) but the player cannot see why a child is better, and there is no long-term creature goal (evolution is B6).

### 3.4 Stats, XP and training
- **Code.** Seven stats, level 1–50 (`xpToNext = 6·L^1.5`, doubled from 40: L10 = 666 XP, L20 = 4,028, L30 = 11,341, L50 = 59,206), training points 40/stat, 120 total. XP sources (`XP_AWARDS`): scout 10 and catch 25 go **only to the partner**; guard 15/5 to the guard; battle 40/24 to fighters; quests to the partner. **TP comes only from battles, 1 per battle** (`battleWin.tp = 1`, `battleLoss.tp = 1`).
- **Player sees.** The partner levels; everyone else barely moves. The "+" training buttons are mostly greyed out: filling 120 TP takes 120 fights, about 360 energy of challenges.
- **In / out.** In: almost every action. Out → battle power, order slots (level-gated, `maxOrderSlots`).
- **Loop.** Act → partner grows. Battle v2 wants a squad of three (B4) while XP feeds one creature: **the two systems pull against each other.**

### 3.5 Battles: engine v2, challenge, KO and Tend
- **Code.** Engine v2 is large and good (`shared/src/battle/v2/engine.ts`, 4,148 lines): 12 types, 80 techniques on stamina, 21 statuses, weather and terrain from the live pulse, 31 held items, orders (gambits) with 4 presets, doubles with a reserve, synergy, soft level sync and a newcomer floor (`den.ts`). **It is live by default** (`battleV2Enabled` returns true when `BATTLE_RULES` is unset, `server/src/config.ts:38`), while the README still lists it under "Coming". Sparring runs locally against scouted ghosts. KO 8 h, Tend takes 30 min off per tend (up to 2 h).
- **Player sees.** Presses Challenge, reads a result and a text log (the animated replay is PR #101, draft). Loadout, held item and orders are plain-text boxes and a JSON textarea on every creature card (onboarding-v2 §3.14). **Any creature can hold any of the 31 items for free** (`POST /creatures/item` only checks `isItemId`): items are a setting, not a reward.
- **In / out.** In: stats, types, loadout, items, orders, weather, den biome. Out → den flips, KO, XP/TP, quests (battle-win, battle-flip).
- **Loop.** Prepare → challenge → win or KO → tend. The depth is in the engine, not in the player's hands: the single biggest "built but not felt" gap.

### 3.6 Dens: scout, guard, den battles
- **Code.** A den on any site, up to 3 guards per player and 3 defenders per fight (B4 lineup), 72 h strength decay (faster in the Blight, ADR-0110), tiers 0–3 (ADR-0104) that size the lair, 10-minute flip cooldown, last battle on the den card (ADR-0105), scout eggs, MS1 ranking and tiles.
- **Player sees.** Scout, a row of "Guard with X" buttons and Challenge on the site card; a lair on the map; the badge colour; a notification "Your den was taken".
- **In / out.** In: energy, creatures. Out → map colour, tribe share in the legend, quests, guard XP. **Holding a den yields nothing over time**: no Shells, no materials, no buff. Winning a den pays the same 40 XP as any win.
- **Loop.** Scout → guard or challenge → colour on the map. The stake is cosmetic, so defence is optional and loss is shrugged off.

### 3.7 Tribes
- **Code.** Three tribes, identical rules. Smallest-tribe bonus = **+1 starter Care**, a stat with no effect (`SMALLEST_TRIBE_BONUS`). Tribe shares in the Hub legend (`hub/main.ts:267`). No biome control, no tribe buffs (PLAN M4 "biome control and buffs" was never built), no tribe goal except the shared Heart HP pool.
- **Player sees.** A permanent choice with no flavour (onboarding-v2 §3.4), then a colour.
- **In / out.** In: the pick. Out → who can guard/challenge which den, map colour. Nothing else.
- **Loop.** None. The tribe is a team colour, not a system.

### 3.8 Clans and warbands
- **Code.** Clans v0 (ADR-0119): clans inside a tribe, warbands of 12, ranks, curated names, weekly clan goal (6 kinds, 3 Shell tiers, egg at the top), Blight Heart clan credit that names a region (`landmark_names`), paginated rosters, anti-abuse delays.
- **Player sees.** A big text card in the panel from minute one; the Hub Clan tab points back at the panel (`hub.html:75`). No banner, no pings, no presence on the map yet.
- **In / out.** In: members' scout/catch/guard/tend/cleanse/heart counts. Out → Shells, eggs, a region name.
- **Loop.** Do normal things → a shared bar fills → Shells. Sound scaffolding, thin play.

### 3.9 World Pulse, weather, day cycle, abundance, bustle
- **Code.** Hourly `world_tick()` seed (ADR-0034), 6-hour web day staggered per biome, 3-hour weather with signature weathers, abundance per species per biome (ADR-0109, Scarce halves catch XP), bustle from public traffic (ADR-0120) on `GET /world`. Weather feeds v2 battles; phase and weather feed spawns and quests (catch-night, catch-weather).
- **Player sees.** A sky line and a weather word; Scarce/Abundant tags. The animated world (weather, lights, villagers) is PR #99, draft. There is no forecast, so the player cannot plan around weather.
- **In / out.** Well integrated: → spawns, battles, quests, Blight (night ×1.5), map.
- **Loop.** The world changes hourly; the player mostly does not notice or act on it.

### 3.10 The Blight, Hearts and Cleanse
- **Code.** A 64×40 spreading grid in the pulse, biome and night rates (`BLIGHT` in `world/blight.ts`), weekly Hearts with shared HP scaled to active players, `POST /cleanse` (2 energy), Blighted spawns, seven-day tend to purify a Blighted creature (ADR-0108), faster den decay under the Blight, clan credit and region naming, egg rewards on a broken Heart.
- **Player sees.** A Blight row on some site cards, Cleanse and Strike buttons, a Hub Blight tab; the Heart art is PR #114 (draft). Striking a Heart is a button press, not a fight.
- **In / out.** The best-integrated system: ← pulse, biomes, night; → spawns, dens, creatures, quests, clans, map.
- **Loop.** Blight spreads → players cleanse and strike → it recedes → a region is named. Missing: a story, a fight, and a material that only the Blight gives.

### 3.11 Quests
- **Code.** 26 daily and 14 weekly templates (`data/quests.json`), server-trusted counters, Shells + energy + XP (+ egg on weeklies), streak bonus, reroll (ADR-0100/0101).
- **Player sees.** A text card; day-one quests can ask for systems the player has not met (onboarding-v2 §3.13).
- **In / out.** ← nearly every action; → Shells, energy, partner XP, eggs.
- **Loop.** Good daily habit engine. But **Shells, its main reward, have no sink anywhere in the code** (no route or SQL function spends them), so the headline reward is a number that only goes up.

### 3.12 Map, Hub and atlas
- **Code.** A painted atlas (ADR-0044) with World/Region/Close, rivers, roads, lairs by tier, landmarks, fog of war, search, "you are here", den card with last battle, MS1 tiles and ranking (ADR-0132). In flight: your visited sites as places (#110), landmarks v2 (#111), fog (#113), Heart art (#114), seams (#117), cache (#118), living layer (#99), replay (#101).
- **Player sees.** The most impressive surface in the game, but **read-only**: nothing can be done from the map (no scout, no quest markers, no "go strike this Heart", no event pins). Hub tabs: Dex and Clan are placeholders.
- **In / out.** ← dens, tribes, Blight, weather, fog. → nothing (only looking).
- **Loop.** Look → admire. It should be where the player plans the day.

### 3.13 Notifications
- **Code.** Two kinds (`extension/src/notify.ts`): den taken, creature rested.
- **Player sees.** Two kinds of pop-up with no button and no attacker named.
- **Missing.** Egg ready, quest claimable, streak at risk, Heart broken, clan goal tier, event starting, den held (defence won).

### 3.14 Economy and items
- **Code.** Energy (cap 12, +1 per 20 min). Shells: sources are quests and clan goals; **no sinks**. Eggs: five sources, spent by hatching. Held items: 31 defined, **free to equip, no source**. Materials: 12 ids and icons (`data/materials.json`, ADR-0068), **no gameplay** (Task 15 not built). XP and TP as above.
- **Player sees.** A Shells number, energy pips.
- **Loop.** None closes. There is nothing to save for and nothing to buy.

### 3.15 Seasons
- **Code.** `SEASON_MS` (4 weeks) and a daily `season` cron that only runs the Supabase keep-alive and bustle fetch (`server/src/scheduled.ts:253`). No reset, no rank, no reward, no season number.
- **Player sees.** "You stay in a tribe for the whole season" at the tribe pick, about a season that does not exist.

### 3.16 Real-world events
- **Code.** None yet. E1 (sky calendar, Starfall, Aurora from NOAA Kp, curated festivals) is queued next for the code agent (`docs/design/world-events.md`). Strong design; it will only matter if each event touches spawns, weather, a quest, a material and a cosmetic at once.

### 3.17 Onboarding and navigation (cross-cutting)
Covered in full by `onboarding-v2.md` (#122): no guaranteed first catch, one 4,000 px scroll, no next step, developer controls on day one, Hub/panel contradictions. Its Next step model (O2) is the natural consumer of every loop in this doc.

---

## 4. Scores

1 = missing or broken, 2 = thin, 3 = works but plain, 4 = good, 5 = at the bar. Scores are for **what a player gets today on `main`**, not the design.

| System | Depth | Content | Features | Polish | Integration | Fun | Avg |
|---|---|---|---|---|---|---|---|
| Browsing → biomes, site sorting | 2 | 4 | 4 | 3 | 5 | 3 | 3.5 |
| Wild encounters, catch, dex | 2 | 3 | 3 | 2 | 4 | 3 | 2.8 |
| Creatures, genomes, breeding, eggs | 3 | 4 | 2 | 3 | 3 | 3 | 3.0 |
| Stats, XP, training | 3 | 2 | 2 | 2 | 3 | 2 | 2.3 |
| Battle v2, challenge, KO, Tend | 4 | 4 | 3 | 2 | 3 | 3 | 3.2 |
| Dens, scout, guard | 2 | 3 | 3 | 3 | 3 | 2 | 2.7 |
| Tribes | 1 | 1 | 1 | 2 | 2 | 1 | 1.3 |
| Clans, warbands | 2 | 2 | 2 | 1 | 3 | 2 | 2.0 |
| World Pulse, weather, day, abundance, bustle | 3 | 3 | 3 | 2 | 4 | 3 | 3.0 |
| Blight, Hearts, Cleanse | 2 | 3 | 4 | 2 | 5 | 3 | 3.2 |
| Quests | 2 | 3 | 3 | 2 | 4 | 3 | 2.8 |
| Map, Hub, atlas | 2 | 4 | 3 | 3 | 3 | 3 | 3.0 |
| Notifications | 1 | 1 | 2 | 2 | 2 | 2 | 1.7 |
| Economy, items, materials | 1 | 1 | 1 | 1 | 1 | 1 | 1.0 |
| Seasons | 1 | 1 | 1 | 1 | 1 | 1 | 1.0 |
| Real-world events | 1 | 1 | 1 | 1 | 1 | 1 | 1.0 (design 4) |
| Onboarding, navigation | 1 | 2 | 2 | 2 | 2 | 2 | 1.8 (plan in #122) |

Reading the table: the **world layer** (browsing, pulse, Blight, map, creature art) is strong and well connected. The **progression and reward layer** (economy, items, XP distribution, tribes, seasons, notifications) is where the game is hollow. We have built many ways to act and very few reasons to care about the result.

---

## 5. Cohesion gaps

### 5.1 Islands (a system that feeds nothing, or draws on nothing)
- **Seasons**: a constant and a sentence in the tribe pick.
- **Materials**: data and icons, no way to get or use them.
- **Held items**: 31 items with effects in battle, but no source and no cost.
- **Traits and bond**: in the battle data and order-slot rules, never stored on a creature.
- **Tribes**: a colour; no buff, no goal, no identity.
- **The map**: everything flows into it and nothing flows out of it.
- **Care**: a number on every card that nothing raises and nothing reads.

### 5.2 Dead ends (a reward or outcome that leads nowhere)
- **Shells** pile up: quests and clan goals pay them, nothing spends them.
- **Duplicate catches**: the tenth Bognewt has no use (no release, gift, trade, material or dex tier).
- **Holding a den**: no yield; losing one costs nothing but colour.
- **Winning a den fight**: same 40 XP as any win; no trophy, no chronicle line, no story.
- **Named regions**: a label only; no perk or pride surface beyond the map text.
- **The smallest-tribe bonus**: +1 to the dead Care stat.
- **Den taken**: the notification has no "retake" path and does not say who took it.

### 5.3 Duplicate or overlapping mechanics
- Two dex views (panel bottom vs Hub "Coming soon"), two creature lists (panel cards vs Hub Creatures), two clan surfaces (panel card vs Hub pointer). Onboarding-v2 §8 fixes the naming and homes.
- "Care", "Tend" and "care days" mean three things (Tend heals KO, Tend also purifies Blighted creatures over 7 days, Care is a dead stat). Keep **Tend** for both uses of the action, retire **Care** in favour of **Bond**.
- Spar vs Challenge: fine as practice vs real, but "Spar scouted den (free, local)" is developer copy (onboarding-v2 glossary).
- Three separate Shell faucets (daily quests, weekly quests, clan goal) with no sink: three progress bars toward the same nothing.

### 5.4 Currencies and resources: sources and sinks

| Resource | Sources today | Sinks today | Verdict |
|---|---|---|---|
| Energy | regen (cap 12, 1/20 min), quest rewards | scout 1, catch 1, guard 2, cleanse or Heart strike 2, challenge 3 | Healthy; the main rate limit |
| Shells | daily/weekly quests, streak, clan goal tiers | **none** | Broken: reward with no value |
| XP | scout, catch (partner only), guard, battle, quests (partner) | level ups (automatic) | Works, but starves non-partners |
| TP | battles only, 1 each | training (+ buttons) | Too scarce: 120 fights to fill |
| Eggs | scout, weekly quests, Hearts, clan goal, breeding | hatching | Works |
| Held items | **none** (free equip) | none | Not a resource |
| Materials | **none** | none | Not built (Task 15) |
| Bond | **none** (hard-coded 0) | order slots at Bond 60 | Not built |
| Creatures | catch, hatch, breed | **none** (by rule 1, never consumed) | Storage grows forever; needs a non-destructive outlet (release to the wild, gift) |

### 5.5 Systems that fight each other
- **Partner-only XP vs 3-creature squads.** v2 den fights field three defenders and a 2+1 attack; XP and TP flow to one creature. Players will field one strong creature and two weak ones, and lose.
- **8 h team KO vs daily battle quests.** A first challenge can knock out the whole team, then "Win a battle" sits unclaimable until tomorrow. Tend only cuts 2 h.
- **Abundance vs catch quests.** "Catch 3 in the Swamp" pushes everyone onto the common species that abundance then marks Scarce (halving XP). Quests should read abundance and point at what is Abundant.
- **Blight den decay vs guarding.** Good tension, but the player has no counter-play except leaving; a den fixture or Cleanse-around-den action would complete it.
- **README vs code.** Battle v2 is live by default but documented as "Coming"; players and testers get the wrong picture.
- **Tribe lock "for the season" vs no seasons.**

### 5.6 Pacing holes
- **First hour.** No guaranteed catch; every system visible at once. (Fixed by onboarding-v2 O3, O6, O9.)
- **First day.** Once energy is spent there is nothing to look forward to except an egg in 24 h. No "tomorrow" promise beyond the streak.
- **First week.** No progression target: no evolution, no dex milestones or titles, no den yield, no tribe stake. The partner reaches ~L15–20 and the rest of the team stays near L1–5.
- **Season.** No season exists, so there is no arc, no climax (the planned final 72 h underdog boost), no reset and no reward.

### 5.7 Missing social loops
Wildweb is an MMO whose players never see each other except as a lair colour. Missing: player names or cards on dens, "your guards held" and "who took it" moments, revenge and rivalry, gifting (eggs, materials), clan pings, a shared record of what happened (Chronicle), a ladder. Everything social today is a shared counter.

---

## 6. The loops that tie it together

### 6.1 Core loop (every session, minutes)

```
        ┌──────────────────────────── the world changes ◄────────────────────────────┐
        │   (map colour, Blight recedes, abundance shifts, named regions, Chronicle)  │
        ▼                                                                              │
   BROWSE as usual ──► a site is a PLACE (biome, weather, phase, Blight, den, wildlife) │
                                  │                                                    │
                                  ▼                                                    │
                       ACT (spend energy: catch · scout · guard · challenge · cleanse) │
                                  │                                                    │
                  ┌───────────────┼──────────────────┐                                 │
                  ▼               ▼                  ▼                                 │
               GROW            EARN              CONTRIBUTE ───────────────────────────┘
   (team XP/TP, bond, dex,  (Shells, materials,  (den strength, tribe territory,
    eggs, evolution)         items via crafting   clan goal, Heart HP, season score)
                  │          and the Trader)
                  └──────► spend: better team, lures, fixtures ──► ACT better next time
```

In three lines: **browse and a site becomes a place; spend energy there to catch, claim or cleanse; what you earn makes your team stronger, and what you do moves your tribe's map.** Every system must sit on one of these arrows.

### 6.2 Daily loop (one or two check-ins)
1. Open the panel: the Next step bar (onboarding-v2 §7) shows the one best action, and the Log (improvement 9) shows what happened overnight (den held or taken, egg ready, Heart damage).
2. Browse: catch, forage, scout. Quests point at the biome and weather that matter today (they read abundance and the forecast).
3. Collect den yield, tend, hatch, claim quests; spend Shells or materials on one upgrade.
4. Leave with a reason to return: an egg timer, a den to hold through the night, a quest streak, tomorrow's forecast.

### 6.3 Weekly loop
- Mon–Wed: the Blight surges; cleanse and forage Blightshards.
- Wed–Sat: the week's Hearts are struck (as fights, improvement 14); clan goal tiers fill; a migration passes through one biome.
- Sat–Sun: biome control is tallied; the controlling tribe's perk for next week is announced; weekly quests pay eggs; the Chronicle records the week's big flips and Hearts.
(This aligns with the titans.md weekly calendar, so titans can replace the Heart slot later without a new rhythm.)

### 6.4 Seasonal loop (4 weeks)
- Week 1 land rush (dens reset, everyone starts equal), weeks 2–3 regional wars and the season's story beat, final 72 h with the underdog boost for any tribe under 25%.
- Throughout: the season track (Renown from every action), dex goals for the season's featured species, the season's real-world events.
- End: titles, a banner, prestige star, a map snapshot with the Chronicle overlaid; creatures, dex, bond and cosmetics are permanent; returning species every third season (living-world §3.6).

---

## 7. The 15 highest-impact improvements, ranked

Sizes: S ≈ one PR (≤ 1 day), M ≈ 2–3 PRs, L ≈ 4+ PRs. "Code" and "graphics" follow the split in `CODE-AGENT-BRIEF.md` §1.

| # | Improvement | Why (what it fixes) | Ties together | Size | Work |
|---|---|---|---|---|---|
| 1 | **Shells that matter: the Trader and item acquisition.** A Trader at curated Bazaar landmarks (and in the panel) sells held items, lures, training tonics (+TP), incubator warmth (−6 h hatch), a rename and cosmetics for Shells. Held items become owned (inventory), no longer free to equip; every player keeps one starter item. | Shells have no sink; 31 items are a setting, not a reward. This single change gives every quest, clan goal and Heart a value. | quests, clans, battle, eggs, stats, Bazaar biome | M | code (inventory, prices, `POST /trade`), small graphics (Trader card; item icons exist, ADR-0070) |
| 2 | **Seasons v1.** Season number, land-rush reset of dens, a season track (Renown from every action, capped daily), tribe territory score, final-72 h underdog boost, end rewards (titles, banner, prestige star), season archive. | No arc, no climax, no reason to care this month; the tribe lock refers to nothing. | dens, tribes, Blight, quests, clans, map, events | L | code (cron, tables, rewards), M graphics (season banner, track, title plates) |
| 3 | **Whole-team progression.** Partner keeps 100% of scout/catch XP; every healthy team member gets 40% "camp XP"; TP also from level-ups (2 per level) and weekly quests; a "Train" spot on each creature that shows where points went. | Squads of three meet XP for one; TP takes 120 fights. | stats, battle v2 doubles, quests, dens (guards) | S | code only |
| 4 | **Dens that pay and tell stories.** Guards earn a daily den yield by tier (Shells + the biome's material); a "held" event when a challenge fails (guards' owners get XP, Shells and a Log line naming the challenger's tribe); the den-taken notice offers "Scout and retake"; the winner of a flip gets a trophy line on the den card. | Holding is cosmetic; defence and loss have no weight. | dens, economy, notifications, battle, map, clans | M | code (yield in `world_tick`, events), S graphics (yield burst, trophy pip) |
| 5 | **Materials, forage and crafting v0** (Task 15 plus `recipes.json`). Forage once per site per day; Blightshards only from cleansing; recipes for lures (boost a rarity band at this site for 30 min), den fixtures (+guard, fade with the den), purifier (−2 Blight care days), incubator. | 12 materials and icons exist with no play; catching has no decision; Blight has no unique reward. | browsing, catch, dens, Blight, eggs, economy, clans (gifting later) | M | code; graphics already done (ADR-0068), S for the crafting card |
| 6 | **Tribes with a stake: weekly biome control.** The tribe with the most den strength in a biome at the weekly tally controls it for a week: +10% catch chance and home advantage there for its members, shown on the map, the badge tooltip and the site card. Replace the +1 Care bonus with a real underdog boost (Renown ×1.25 and +1 energy cap while under 25% share). Give each tribe flavour copy, crest and a tribe hall landmark. | Tribes are a colour; the smallest-tribe nudge is meaningless; the map has no stakes. | tribes, dens, map, seasons, catch, battle | M | code (tally, perk flags), M graphics (crest, control borders, hall) |
| 7 | **Battle depth in the player's hands.** A real Battle prep screen (presets first, technique picker with type icons, item slot from inventory, orders builder behind Advanced), a den card that shows the defenders' types and "bring Crystal", the animated replay (#101) with a three-line "why you won or lost", and a "one creature stays home" rule so a first loss never KOs the whole roster. | The best system in code is a text box in play; the 8 h team KO ends day one. | battle, types, items, dens, onboarding, Tend | M | code (rules, copy) + M graphics (prep screen, matchup chips, replay polish) |
| 8 | **Dex with depth.** Tiers per species (seen, caught, a variant, every weather, night, bred), biome completion titles, "where to find" hints from spawn tables + today's weather and phase, the dex as a real Hub tab (O11), and a non-destructive outlet for duplicates: **Release to the wild** (Shells + raises that species' abundance in that biome; allowed by rule 1 only as a player choice, never a loss) or gift to a clanmate. | Catching has no goal after the first of each kind; duplicates pile up. | catch, pulse, abundance, economy, titles, clans | M | code (tiers, release), M graphics (dex grid, tier pips) |
| 9 | **The Log and actionable notifications.** One feed in the panel (and Hub header) of what happened: den held or taken (with tribe), egg ready, quest claimable, streak at risk, Heart broken, control changed, event starting; each with one button. System notifications only for the top three, capped per day, honouring Settings. | Players never learn what the world did while they were away; two silent pop-ups today. | every system; Next step bar (O2/O9) | S–M | code (feed model, `notify.ts`), S graphics (feed row icons) |
| 10 | **Bond and evolution** (B6 plus bond storage). Bond rises with guarding time, fights together, tends and catches as partner; never decays below its last tier; unlocks order slots (already coded at Bond 60), a nickname and evolution at level + bond with world-conditioned branches. Retire "Care". | No long-term creature goal; weather and biomes stop mattering after the dex. | creatures, stats, battle, pulse, events, Tend | L | code (B6, bond) + L graphics (evolved forms: the largest art dependency) |
| 11 | **The living world talks: rumours, Chronicle, migrations** (Tasks 11–13) surfaced in the Log, as map pins and in quests ("A herd of Glowmoths is crossing into the Highlands"). | The world changes hourly but the player never hears about it; nothing remembers great moments. | pulse, abundance, Blight, dens, clans, map, quests | M | code, S graphics (pins, ticker) |
| 12 | **A map you can act from.** Den card actions (scout a remembered den, queue a guard), quest and event markers, "strike this Heart", forecast ribbon per biome (next two weather blocks), and "go here" links that open a curated landmark site. Privacy unchanged: only curated landmarks are ever linked. | The best-looking surface is read-only and a dead end. | map, quests, Blight, pulse, dens, events | M | code (actions, forecast from the seed) + M graphics (markers, ribbon) |
| 13 | **Clans v1 that play.** Clan banners on dens mostly guarded by clanmates, strongholds (+10% for 3+ nearby), preset pings to landmarks or own dens ("Hold", "Help", "Strike"), gifting eggs and materials (1/day, age gates), a real Hub Clan view (goal, top contributors, named regions, banner). | Clans are a counter; the Hub tab is a pointer. | clans, dens, Blight, economy, map, Log | M | code (clans.md phase 2) + M graphics (banner generator, emotes, lair pole) |
| 14 | **Hearts as fights and a Blight story.** A Heart has a defender squad on the v2 engine; a strike is a short battle whose damage feeds the shared HP; phases by HP; Blightshards and a season story beat when it breaks; the region naming ceremony in the Log. | Striking is a button; the co-op centrepiece has no skill or drama. | Blight, battle, materials, clans, seasons, map | M–L | code + M graphics (Heart phases, strike replay) |
| 15 | **Events as packages, starting with E1.** Every real-world event ships as one bundle: a weather or spawn override, a quest chain, a material (Starshard), a cosmetic, a banner with a countdown, and a Log line, all from the pulse so the server re-checks. E1 is the first test of this contract. | An event that only changes a weather word is noise; as a package it is a reason to log in this week. | events, pulse, quests, materials, economy, map, seasons | M | code (E1 as queued, plus the package contract), M graphics (aurora, falling stars, lanterns, banner) |

### 7.1 Order of work and what it changes in the queue
The DeepSeek queue is MS1 (done) → **E1 → B5 → B6**, then Tasks 11–15. Recommendation (a lead call to apply in the brief in a follow-up PR once Mikey has seen this doc):

1. **Now, small and unblocking:** #3 whole-team progression (S) and the KO rule in #7 (S). They fix the fight between squads and XP before more battle content lands.
2. **Close the economy before adding content:** #5 materials (Task 15 moves up, before B5, since B5 scrolls need materials) and #1 Trader and item ownership.
3. **E1 as #15**, with the package contract, so events pay into the economy from day one.
4. **#4 den yield and #9 the Log**, which make every existing action feel consequential.
5. **#6 biome control → #2 seasons v1**, the arc.
6. Then B5/B6 with bond (#10), Tasks 11–13 (#11), #8 dex, #12 map actions, #13 clans v1, #14 Hearts as fights.

Onboarding-v2 (O2–O13) runs alongside: its Next step model should read the new sources (den yield, Log, biome control, Trader) as they land, so the guide always points at a loop that pays.

---

## 8. What "done" looks like for this audit
- Every row in §4 at 3 or above before the season-one launch, and no row with Integration below 3.
- Every resource in §5.4 has at least one source and one sink.
- Each of §6.2–6.4 can be played end to end in the real built extension by a fresh profile and a veteran profile, with screenshots in the PRs that complete them.
- Re-score this table after each of improvements #1–#6 lands, in this file.
