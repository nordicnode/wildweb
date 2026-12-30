# Wildweb: Creature and Battle Depth (types, stats, techniques, traits, buffs, battle v2)

Hark, 2026-12-30. Design only: no code, no PRs. Repo read at `main` `f7ae8a7` (`shared/src/battle.ts` ADR-0022, `shared/src/species.ts`, `shared/src/types.ts`, `docs/DECISIONS.md` ADR-0001 to 0029) plus the open challenge branch `m4-1-challenge` (ADR-0031: server-seeded battles, 8h KO, den flips). Builds on `work/wildweb-living-world-design.md` (genome, breeding, evolution branches, weather, day phases) and `work/wildweb-titans-design.md` (squad bouts). The procedural creature system (modular parts + genome + breeding, ADR-0033) is being designed separately; section 2 defines the contract this layer needs from it.

Companion data file: `work/wildweb-creature-depth-data-draft.json` (type chart and all 80 launch techniques as JSON, ready to become `data/types.json` and `data/techniques.json`).

Mikey: *"I want the creatures to have some real depth. Think Pokemon and Temtem. Like skills, stats, traits, buffs, whatever."*

---

## 0. The design in one page

- **Readable on the surface, deep underneath.** A casual player sees: two type badges, one Trait, four techniques, a stamina bar, and a battle that plays itself in under 30 seconds. A dedicated player sees: genes, training points, temperaments, synergy pairs, held items, weather and terrain, stat stages and a gambit list that decides every turn.
- **12 types, two per biome**, a perfectly even chart (every type hits 3 types hard, is resisted by 3, is weak to 3 and resists 3). Every type owns one **signature status**, so "what does Frost do?" has a one-word answer: it Chills.
- **7 stats** (Vigor, Stamina, Bite, Guard, Spark, Ward, Wits). Final stats come from **base** (archetype or species) + **genes** (inherited, 2% mutation) + **training points** (earned by play, assigned freely) + **temperament** (±10%) + **level** (1-50, soft cap after 40).
- **Stamina instead of PP** (Temtem): every technique costs stamina, stamina regenerates a little each turn, and spending more than you have is allowed but hurts (overexertion).
- **80 launch techniques**, 6 per type plus 8 typeless, with power, stamina, priority tier, targeting, cooldown, effects and Temtem-style **synergy** with the partner's type.
- **Battle format: 3-creature squads, 2 on the field (doubles), 1 in reserve.** Dens are defended by **orders**: a short priority list of IF-condition-THEN-technique rules per creature (FF12 gambits). Attackers set orders too and the fight resolves instantly; live turn-by-turn play is for duels when both players are online and for real-time co-op titan squads.
- **Rules kept:** KO only, nothing killed, deleted or stolen, 8h KO recovery, server-authoritative seeded sim, deterministic replays.
- **Engine v2** is one pure function in `shared/`, integer maths, seeded RNG, compact replay log, all content in JSON under `data/`.

---

## 1. Research: what makes these games deep but readable

| Game | Mechanic (source opened) | What Wildweb takes |
|---|---|---|
| Pokémon | STAB: a move matching one of the user's types does ×1.5 ([Bulbapedia STAB](https://bulbapedia.bulbagarden.net/wiki/Same-type_attack_bonus)). Stats = base + IVs + EVs + Nature; Gen III+ formula `floor((2·Base+IV+floor(EV/4))·L/100)+5`, ×1.1/×0.9 Nature; 4 EVs = 1 stat point at L100, max 252 EVs per stat ([Bulbapedia Stat](https://bulbapedia.bulbagarden.net/wiki/Stat)). | STAB ×1.5; the Gen III stat formula shape, rescaled to level 50; temperaments as natures |
| Pokémon | Stat stages ±6, Gen III+ multipliers 2/8 to 8/2; stages reset when the Pokémon leaves the field; some effects (Tailwind ×2 Speed, Choice Band ×1.5) are separate multipliers that stack with stages ([Bulbapedia Stat modifier](https://bulbapedia.bulbagarden.net/wiki/Stat_modifier)). | Two buff layers: **stages** (reset on swap) and **timed buffs** (separate multiplier), with caps |
| Pokémon | One Ability per Pokémon; species have up to two normal Abilities and one Hidden; the slot is kept through evolution ([Bulbapedia Ability](https://bulbapedia.bulbagarden.net/wiki/Ability)). One held item; type-enhancing items +20%, Gems +30% single use ([Bulbapedia Held item](https://bulbapedia.bulbagarden.net/wiki/Held_item)). | One Trait with slot carried through evolution; one held item, capped near +15-20% |
| Pokémon | Weather: harsh sun / rain ±50% Fire/Water, sandstorm and hail chip 1/16, one weather at a time, the newest replaces the last ([Bulbapedia Weather](https://bulbapedia.bulbagarden.net/wiki/Weather)). Evolution by level, friendship, time, location, held item, stone, trade ([Bulbapedia Methods of Evolution](https://bulbapedia.bulbagarden.net/wiki/Methods_of_evolution)). | One weather at a time; ambient world weather is mild, technique weather strong; evolution by level + bond + weather/phase/biome/item |
| Temtem | 12 types, up to two per creature, ×2 / ×0.5 per type so ×4 and ×0.25 are possible; type-linked status immunities (Fire can't be Burned, Mental can't Sleep, Toxic can't be Poisoned) ([Temtem wiki Types](https://temtem.wiki.gg/wiki/Types)). | 12 types; dual typing; each type immune to its own signature status |
| Temtem | Stamina replaces PP; overexertion costs HP per missing point (2-5 by level) and a turn of forced Rest; regen 5%+1 per turn, Rest gives 20%+1 ([Temtem wiki Stats](https://temtem.wiki.gg/wiki/Stats)). Techniques have priority tiers that multiply Speed (Low ×0.5, High ×1.5, Very High ×1.75, Ultra), **hold** (turns before reuse), seven targeting modes, and **synergy**: a bonus when the partner is a given type ([Temtem wiki Techniques](https://temtem.wiki.gg/wiki/Synergy)). | Stamina, overexertion, Rest; priority tiers as Wits multipliers; cooldowns; synergy |
| Temtem | SVs 1-50 random per creature, inheritable via breeding; TVs earned by play, max 1,000 total and 500 per stat; stat stages ±8 at 25% per stage, persisting through swaps ([Temtem wiki Stats](https://temtem.wiki.gg/wiki/Stats)). Two possible Traits per species; the slot maps through evolution ([Temtem wiki Traits](https://temtem.wiki.gg/wiki/Traits)). Max two status conditions, oldest replaced, fixed durations, swapping does not clear them ([Temtem wiki Status Conditions](https://temtem.wiki.gg/wiki/Status_Conditions)). | Genes ≈ SVs, training points ≈ TVs, 25% stages, two Trait slots, fixed-duration statuses with a cap |
| Temtem (balance) | Ranked first auto-scaled every Temtem to the level cap with max SVs, TVs intact ([Crema](https://crema.gg/temtem/ranked-update)); later replaced by **Showdown** builds (pick SVs, TVs, moves, Traits without training) with balance patches only at season start ([Crema 1.2](https://crema.gg/temtem/throw-down-with-showdown-the-1-2-update-is-here/)); "community balance helpers" shaped a 100+ change patch, freeze capped at 2 turns ([Crema 1.3](https://crema.gg/temtem/nuzlocke-this-speedrun-that-patch-1-3-and-season-3-are-now-live)); a later pass targeted "too many 0 hold techniques have unconditional high priority" ([Crema 1.7](https://crema.gg/temtem/welcome-to-the-neon-reverie-patch-1-7-is-out-now)). | Ranked normalises level and genes and lets TP be set freely; patches only at season start; hard rules: crowd control ≤2 turns, priority damage stays weak |
| Cassette Beasts | Type hits cause **chemistry**: the defender gets a buff, debuff or type change; STAB +20%, advantage +30% and +1 AP, disadvantage −23% ([CB wiki Types](https://wiki.cassettebeasts.com/wiki/Types)). AP: +2 per round, +1 on an advantaged hit ([CB wiki AP](https://wiki.cassettebeasts.com/wiki/AP)). Fusion merges two monsters' moves and stats into one actor for a battle ([CB wiki Fusion](https://wiki.cassettebeasts.com/wiki/Fusion)). | Signature statuses per type (lighter chemistry); "advantaged hit refunds 2 stamina"; fusion idea reserved for titan co-op later |
| Monster Hunter Stories | Power beats Technical, Speed beats Power, Technical beats Speed; when two foes target each other it is a Head-to-Head; monsters have learnable attack patterns ([Capcom manual](https://game.capcom.com/manual/MHST_Multi/en/switch/page/6/2)). | Titans **telegraph** their next move so co-op squads can read and counter it |
| Nexomon: Extinction | Single types only; ×1.25 / ×0.65 effectiveness ([Nexomon wiki Types](https://nexomon.fandom.com/wiki/Types)). | Shows the floor: mild multipliers read easily but make types matter little. Wildweb keeps ×2 / ×0.5 and caps dual stacking instead |
| Final Fantasy XII | Gambits: target + condition + action, checked top-down each turn, first valid line runs; slots grow from 2 to 12; no redundant actions (won't re-buff a buffed ally) ([FF wiki Gambits](https://finalfantasy.fandom.com/wiki/Gambits)). | The **orders** system for offline den defence |
| Super Auto Pets | Teams fight automatically against saved teams other players built on the same turn; asynchronous by design ([SAP wiki](https://superautopets.wiki.gg/wiki/The_Basics)). | Dens are exactly this: a saved lineup fought while its owner is away. Free **sparring** against ghost copies |
| Teamfight Tactics | Combat is fully automatic; units build mana from attacking and taking damage and cast when full ([LoL wiki TFT Mana](https://wiki.leagueoflegends.com/en-us/TFT:Mana)). | Decisions happen before the fight (squad, loadout, orders, item); the fight itself is a short readable show |

**Five lessons:**
1. **Depth lives in combinations, not in rules count.** Types × two slots × traits × items × partner synergy produce thousands of distinct creatures from a few readable tables.
2. **Every mechanic needs a visible icon and a short sentence.** Temtem added a Battle Log and the Evading status because hidden effects frustrated players ([Crema](https://crema.gg/temtem/ranked-update)).
3. **Asynchronous fights need pre-commitment tools.** SAP and TFT put all player skill into preparation; FF12 shows that a short rule list is expressive enough to feel like control.
4. **Balance by rules, not whack-a-mole.** Temtem's later patches wrote general checks (priority, hold, overlapping effects) instead of nerfing single creatures.
5. **Let competitive players skip the grind.** Showdown builds kept ranked healthy while trained creatures still mattered everywhere else.

---

## 2. Creature model: where depth attaches to generated creatures

A creature's battle identity is built in layers. Each layer has one owner, so the procedural system (ADR-0033) and this layer never fight over the same field.

| Layer | What it gives | Owner | Changes when |
|---|---|---|---|
| **Archetype** (body plan: newt, moth, puffer, howler, ibex, magpie...; ADR-0033's ~50 base creatures map one-to-one onto archetypes) | base stat spread, core learnset, Trait slots A/B, evolution line | this layer (`data/archetypes.json`) | never for a creature, except evolution |
| **Parts** (head, body, limbs, back, tail, eyes...) | type tags, ±stat modifiers, part techniques, trait candidates | ADR-0033 (`data/parts.json`); this layer reads tags | evolution may grow parts |
| **Genome** | 7 stat genes (0-15), trait loci (quirks), temperament, variant | ADR-0033 / living world §3.1 | breeding only (2% mutation) |
| **Training** | level, XP, training points, bond, known techniques | this layer | play |
| **Loadout** | 4 equipped techniques, held item, orders | player | any time outside battle |
| **Species** | a name, dex entry and art preset | curated data | a generated creature is classed into the nearest species |

**Contract with ADR-0033 (what this layer needs per part):**
```ts
type PartBattleTags = {
  partId: string;            // e.g. "horns.crystal-spire"
  typeTag?: TypeId;          // contributes to typing (see 3.3)
  typeWeight?: 1 | 2 | 3;    // dominant parts weigh more (body/core 3, head/back 2, others 1)
  stat?: Partial<Record<StatKey, -10 | -5 | 5 | 10>>; // zero-sum per creature after normalisation
  techniques?: TechniqueId[]; // unlocked while this part is present ("part techniques")
  traitCandidates?: TraitId[]; // may fill Trait slot B
};
```
- **Base stats of a generated creature** = archetype base + sum of part modifiers, then rescaled so the total (BST) stays in the archetype's band for its stage and rarity (for example stage 1 common: 420-445). Parts change the *shape* of a creature, never its total. This is the main anti-power-creep rule for procedural content.
- **Species identity:** each of today's six species becomes a curated preset (archetype + named parts). Generated creatures whose archetype and primary type match a species get its name and dex slot; others get a generated name from ADR-0033 and an archetype dex line ("Newt-kind, Storm"). Evolution, learnsets and the Trait list key off the archetype, so every generated creature has a full kit on day one.

---

## 3. Types

### 3.1 The twelve types, two per biome

| Biome (site category) | Type | Flavour | Signature status (type is immune to it) |
|---|---|---|---|
| Swamp (news) | **Mire** | mud, rot, toxins | Poisoned |
| Swamp | **Storm** | lightning, thunderheads | Shocked |
| Bazaar (shopping) | **Gilt** | metal, coin, armour | Tarnished |
| Bazaar | **Ember** | forges, spice, fire | Scorched |
| Caverns (dev) | **Crystal** | gems, stone, light | Fractured |
| Caverns | **Circuit** | wires, logic, constructs | Glitched |
| Reef (social) | **Tide** | water, currents | Soaked |
| Reef | **Mind** | chorus, empathy, dreams | Asleep |
| Jungle (video) | **Verdant** | vines, canopy, spores | Snared |
| Jungle | **Feral** | claws, roars, packs | Rattled |
| Highlands (reference) | **Gale** | wind, wings | Buffeted |
| Highlands | **Frost** | snow, ice, glaciers | Chilled / Frozen |

Plus **Plain** techniques (typeless: ×1 against everything, never STAB) and **Blight**, an event-only type for Blighted variants and Titans' corrupted phases: it deals ×1.25 to everything and takes ×1.25 from everything, so it is dangerous and fragile at once. No player creature is Blight-typed; a purified creature keeps its normal types.

### 3.2 Effectiveness chart

Rows attack, columns defend. **2** = ×2, ½ = ×0.5, · = ×1. No immunities (a creature that cannot be hurt at all is miserable in an auto-battle).

| Atk \ Def | MIR | STO | GIL | EMB | CRY | CIR | TID | MND | VER | FER | GAL | FRO |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Mire** | ½ | **2** | ½ | · | · | · | · | **2** | **2** | · | · | ½ |
| **Storm** | ½ | ½ | **2** | · | ½ | · | **2** | · | · | · | **2** | · |
| **Gilt** | · | · | ½ | ½ | · | ½ | · | **2** | · | **2** | · | **2** |
| **Ember** | · | · | **2** | ½ | ½ | · | ½ | · | **2** | · | · | **2** |
| **Crystal** | · | **2** | · | **2** | ½ | · | ½ | · | · | ½ | **2** | · |
| **Circuit** | · | **2** | **2** | · | · | ½ | · | **2** | ½ | ½ | · | · |
| **Tide** | · | · | · | **2** | **2** | **2** | ½ | ½ | ½ | · | · | · |
| **Mind** | **2** | ½ | ½ | · | · | **2** | · | ½ | · | **2** | · | · |
| **Verdant** | **2** | · | · | · | **2** | ½ | **2** | · | ½ | · | ½ | · |
| **Feral** | · | · | · | · | **2** | **2** | · | ½ | · | ½ | ½ | **2** |
| **Gale** | **2** | ½ | · | **2** | · | · | · | · | · | **2** | ½ | ½ |
| **Frost** | ½ | · | · | ½ | · | · | **2** | · | **2** | · | **2** | ½ |

Every type: 3 targets it hits ×2, 3 that resist it, 3 it is weak to, 3 it resists (itself included). Flavour anchors: Tide douses Ember, erodes Crystal, shorts Circuit; Storm conducts through Gilt and Tide and tears Gale; Gale blows out Ember and scatters Mire fumes; Mind out-thinks Feral and confuses Circuit; Feral smashes Circuit and Crystal; Gilt cages Feral, dazzles Mind, cracks Frost.

**Dual typing:** multiply both. ×2·×2 is capped at **×3** and ×0.5·×0.5 floored at **×0.33**, so a double weakness is dangerous but not an instant KO in a fight nobody is steering live. Strong + resisted cancels to ×1.

**Chemistry bonus (from Cassette Beasts, small):** a ×2 or better hit refunds **2 stamina** to the attacker. It rewards good type picks in orders without adding a new resource.

### 3.3 How generated creatures get types

1. Every part with a `typeTag` votes with its `typeWeight` (body/core 3, head/back 2, limbs/tail/eyes 1).
2. **Primary type** = the archetype's biome type the creature hatched in, unless a single foreign tag outweighs it by 3+ (a Storm-maned newt from the swamp is Mire primary; a newt covered in crystal plates may become Crystal primary).
3. **Secondary type** = the highest other vote if it reaches **4** (so one stray part never makes a dual type). Otherwise mono-type.
4. Ties break on the genome's variant seed, so breeding results are deterministic and server-checkable.
5. Example part tags: slime skin → Mire; static mane → Storm; gold plumage → Gilt; ember tail → Ember; crystal spires → Crystal; circuit eyes → Circuit; fins and gills → Tide; third eye or antennae → Mind; leaf frills, vines → Verdant; fangs and claws → Feral; wings → Gale; frost fur → Frost.

Launch species typings (curated presets): Bognewt **Mire**; Gilded Magpie **Gilt/Gale**; Glowmoth **Crystal**; Reef Puffer **Tide**; Canopy Howler **Feral/Verdant**; Highland Ibex **Frost**. Evolutions may add a second type (section 9).

---

## 4. Stats

### 4.1 The seven stats

| Stat | Does | Replaces (v1) |
|---|---|---|
| **Vigor** | HP | Vigor |
| **Stamina** | stamina pool for techniques | (new) |
| **Bite** | physical damage | Bite |
| **Guard** | resists physical damage | Guard |
| **Spark** | special (elemental) damage | Bite |
| **Ward** | resists special damage | Guard |
| **Wits** | turn order | Wits |

The physical/special split is what lets a bulky Guard creature still fall to Spark, so team-building has real choices. The UI groups them into three pairs (Bite/Guard, Spark/Ward, Wits/Stamina) under the HP bar.

### 4.2 Base stats (launch species, stage 1)

| Species | Types | Vigor | Stamina | Bite | Guard | Spark | Ward | Wits | Total |
|---|---|---|---|---|---|---|---|---|---|
| Bognewt | Mire | 85 | 60 | 60 | 60 | 55 | 65 | 50 | 435 |
| Gilded Magpie | Gilt/Gale | 60 | 55 | 70 | 45 | 60 | 50 | 90 | 430 |
| Glowmoth | Crystal | 60 | 65 | 50 | 65 | 75 | 65 | 60 | 440 |
| Reef Puffer | Tide | 75 | 60 | 45 | 85 | 55 | 80 | 40 | 440 |
| Canopy Howler | Feral/Verdant | 85 | 55 | 90 | 45 | 45 | 45 | 65 | 430 |
| Highland Ibex | Frost | 90 | 55 | 65 | 85 | 40 | 70 | 30 | 435 |

These keep each v1 creature's shape (Howler hits hard, Puffer walls, Magpie is fast). Bands: stage 1 totals 420-445, stage 2 500-530, stage 3 560-590, legendaries and roamers 600 cap. Generated creatures are normalised into the same bands (section 2).

### 4.3 Genes (inherited, 2% mutation)

- Seven genes, one per stat, **0-15** (4 bits each, 28 bits; fits the living-world genome's "potentials" field, extended from 4 stats to 7).
- Wild and scouted eggs: each gene rolled uniformly. Rare spawns roll twice and keep the higher value per gene.
- **Breeding:** each gene comes from a random parent. Per egg, a **2% mutation** re-rolls one random gene uniformly (it can go up or down) or advances the variant, as living world §3.1 sets. A breeding item ("Heirloom Thread") lets a player choose which parent passes one named gene; it is crafted, never sold.
- Effect at level 50: a 15 gene is worth +15 on a stat versus a 0 gene, about +12%. Visible as a 0-15 bar with grades (Dull 0-3, Fair 4-7, Good 8-11, Bright 12-14, Perfect 15).

### 4.4 Training points (earned by play)

- Earned, not grinded per stat: **1 TP** per battle fought (win or lose), 1 per day of care, 2 per titan bout, 3 per weekly bounty. The player **assigns them freely**, like Pokémon: Let's Go's Go Power rather than per-species EV yields.
- Cap **40 per stat, 120 total**. Each 2 TP = +1 to the stat formula term (about +10 at level 50 for a maxed stat).
- **Reset Tonic** (crafted, costs Seeds, a sink) refunds all TP.

### 4.5 Temperaments (natures)

±10% on two non-Vigor stats. Inherited from a random parent 50% of the time, else rolled. **Mood Tea** (crafted) changes it.

| Temperament | +10% | −10% | | Temperament | +10% | −10% |
|---|---|---|---|---|---|---|
| Fierce | Bite | Spark | | Reckless | Bite | Guard |
| Cunning | Spark | Bite | | Curious | Spark | Ward |
| Stalwart | Guard | Wits | | Bold | Guard | Bite |
| Serene | Ward | Bite | | Patient | Ward | Wits |
| Restless | Wits | Guard | | Nimble | Wits | Stamina |
| Hardy | Stamina | Wits | | Tireless | Stamina | Spark |
| **Steady** | — | — | | | | |

### 4.6 Levels and the soft cap

> Built in D2 (ADR-0040) with a gentler curve, `round(6 · L^1.5)` doubled from 40, sized to energy-limited play; daily freshness and rested XP are follow-ups. Genes are stored in their own `creatures.genes` column (not the genome), and the genome's size gene leans Vigor/Wits by ±3 base per step.

- Levels **1-50**. Stats scale with level, so level matters, but brackets and normalisation (section 11) keep PvP fair.
- XP to next level: `round(12 · L^1.6)` up to 40, then ×2.5 from 41 to 50 (the **soft cap**: 40 to 50 takes about as long as 1 to 40).
- **Daily freshness:** each creature's first 5 battles a day give full XP, the next 5 give 50%, then 20%. Creatures resting at home or posted on a den bank **rested XP** (up to one day's worth) that doubles the next battles' XP. A player who opens the extension once a day keeps pace with one who grinds.
- XP also from care (small), guarding (per hour, capped) and titan bouts. Losing still pays 60% XP, so KO is never a total waste.

### 4.7 Formula sheet

All integer maths (`floor` at each step, in this order), so client and server agree exactly.

```
G = gene (0-15)   TP = training points in that stat (0-40)   L = level (1-50)   T = temperament (1.1 / 1.0 / 0.9)

Vigor (HP)  = floor((2·B + 2·G + floor(TP/2)) · L / 100) + L + 10
Stamina     = 10 + floor((B + 2·G + floor(TP/2)) · L / 200)
Other stats = floor( (floor((2·B + 2·G + floor(TP/2)) · L / 100) + 5) · T )

Stamina regen per turn = 2 + ceil(maxStamina / 10)       Rest: + 35% of max, no technique that turn

Damage = floor( (floor( floor((2·L/5 + 2) · Power · A / D) / 50 ) + 2) · M )
  A/D  = Bite/Guard (physical) or Spark/Ward (special), after stat stages
  M    = STAB 1.5 · type (0.33-3) · spread 0.75 (if it hits 2 targets) · crit 1.5 (1/16; "high crit" 1/4)
         · weather · terrain · trait · item · timed buffs · roll (seeded, 0.90-1.00)
  minimum 1 on a hit
```

**Worked examples (genes 8, no TP, Steady, level 50):**

| | Vigor | Stamina | Bite | Guard | Spark | Ward | Wits |
|---|---|---|---|---|---|---|---|
| Canopy Howler L10 | 38 | 13 | 24 | 15 | 15 | 15 | 19 |
| Canopy Howler L25 | 81 | 18 | 54 | 31 | 31 | 31 | 41 |
| Canopy Howler L50 | 153 | 27 | 103 | 58 | 58 | 58 | 78 |
| Bognewt L50 | 153 | 29 | 73 | 73 | 68 | 78 | 63 |

- A perfect-gene, 40-TP, Fierce Howler has **132 Bite** at L50 instead of 103 (+28%). Investment matters, but an average creature is never hopeless.
- **Howler uses Maul** (Feral, physical, 90) on Bognewt: 103 Bite vs 73 Guard, STAB, neutral → **76-85 damage of 153 HP** (about half). It costs 22 of Howler's 27 stamina.
- **Bognewt uses Bog Surge** (Mire, special, 80, hits both foes) on Howler: 68 Spark vs 58 Ward, STAB, ×2 against Verdant, ×0.75 spread → **87-96 of 153**.
- So a typical even fight lasts 3-5 turns per creature: long enough for orders, statuses and synergy to matter, short enough for a 30-second replay.

---

## 5. Techniques (skills)

### 5.1 Stamina instead of PP

- Each technique has a **stamina cost**. There are no per-move use counts. The stamina bar (cyan, under HP) is the whole budget.
- **Regen:** every turn end, `2 + ceil(max/10)` (about 5 at level 50). Swapped-out reserve creatures regen too.
- **Rest** is always available as a fifth action: +35% of max stamina, no technique.
- **Overexertion:** a creature may use a technique it cannot afford. It pays the missing stamina as HP, at `1 + ceil(L/25)` HP per point (2 at L1-25, 3 at L26-50), and is **Winded** next turn (Rest only). Overexertion can never KO the user by itself: the engine stops at 1 HP and the creature Rests instead. Orders can forbid it ("never overexert") or allow it ("overexert if it would KO a foe").
- **Second Wind** (typeless) restores 40% stamina on a long cooldown; the Invigorated status halves costs; Glitched raises them by half.
- **Budget rule for designers:** for a single-target, normal-priority, effect-free damaging technique, `Power ≈ 3 × Stamina + 25` (±5). Spread techniques count their stamina at ÷1.25; Quick costs −10 power, Swift −15; any rider (status chance, stat drop, high crit, heal) costs −5; Slow priority or a self-drawback earns +5 to +10; a cooldown of 2+ turns earns +15. Every launch technique sits within about ±5 of this line, and a new one that beats it does not ship. This one sheet is the brake on power creep in skills.

### 5.2 Priority, targets, cooldowns

| Priority tier | Effect on turn order | Typical use |
|---|---|---|
| **Swift** | always before Quick and below, ties by Wits | Brace, Cover, Ping, Feint Strike |
| **Quick** | Wits ×1.5 | weak openers, Updraft, Taunt |
| **Normal** | Wits ×1.0 | most techniques |
| **Slow** | Wits ×0.5 | big hits (Golden Ram, Crystal Lance, Canopy Crash, Avalanche) |

Swift damaging techniques stay at 25 power (Temtem's lesson about cheap unconditional priority).

Targets: **1F** one foe, **2F** both foes (×0.75 each), **SELF**, **ALLY** (self or partner), **SIDE** (own side's field), **FSIDE** (foe side's field), **FLD** (whole field: weather, terrain, resets). **Cooldown (CD)** = turns before reuse (Temtem's hold), shown as pips on the button.

### 5.3 Synergy

A synergy technique gains its bonus when the **partner on the field** has the named type (Temtem's mechanic). Examples: *Chain Lightning* gets +20 power beside a Tide partner (water conducts); *Leech Mire* heals more beside Verdant; *Pack Hunt* hits +50% when a Feral partner struck the same target this turn; *Forge Strike* ignores Guard stages beside Gilt. Synergy is the main reason doubles beats 1v1: two creatures are worth more than the sum, and the orders system can line them up. The Glitched status turns synergy off.

### 5.4 Learnsets, loadouts and scrolls

- A creature **knows** many techniques and **equips 4** (its loadout), changeable any time outside battle.
- **Learnset** per archetype, by level: L1 (two: one Plain, one primary type), then L5, 9, 13, 17, 22, 27, 33, 40. The archetype's list draws from its primary type, its secondary type, Plain, and 2-3 "archetype signatures" (Howler line: Howl, Pack Hunt, Maul).
- **Part techniques:** a part with `techniques` unlocks them while present (crystal spires → Shard Shot, Crystal Lance; wings → Gust, Updraft; fins → Splash Jet). This is how a generated creature's look and its moveset agree.
- **Technique scrolls** teach any technique whose type matches one of the creature's types, or any Plain technique. Scrolls are **reusable** (like Temtem's technique courses) and come from crafting (living world §3.4 materials: a Storm scroll needs reed + wire + a Thunderhead-only drop), quest and bounty rewards, and titan chests (rare scrolls). Never sold for money.
- **Evolution signature:** each evolution teaches one signature technique (section 9).

### 5.5 The 80 launch techniques

Pow = power; STA = stamina cost; CD = cooldown in turns; "t" = turns. Full data in `work/wildweb-creature-depth-data-draft.json`.

| # | Technique | Type | Class | Pow | STA | Prio | Target | CD | Effect | Synergy (ally type: bonus) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Sludge Spit | Mire | Spec | 40 | 6 | Normal | 1F | — | 20% Poisoned | — |
| 2 | Mudslap | Mire | Phys | 35 | 5 | Normal | 1F | — | Target Wits -1 | — |
| 3 | Bog Surge | Mire | Spec | 80 | 18 | Normal | 2F | 2 | 30% Poisoned | — |
| 4 | Miasma | Mire | Stat | — | 10 | Normal | 2F | — | Poisoned 3t | — |
| 5 | Mirefield | Mire | Stat | — | 12 | Normal | FLD | 3 | Terrain: Mirefield 5t | — |
| 6 | Leech Mire | Mire | Spec | 60 | 12 | Normal | 1F | — | Heal 50% of damage | Verdant: heal 75% |
| 7 | Zap | Storm | Spec | 30 | 5 | Quick | 1F | — | — | — |
| 8 | Static Claw | Storm | Phys | 45 | 8 | Normal | 1F | — | 20% Shocked | — |
| 9 | Thunderclap | Storm | Spec | 100 | 22 | Normal | 1F | 2 | — | — |
| 10 | Charge Up | Storm | Stat | — | 8 | Normal | SELF | — | Spark +1; next Storm tech x1.5 | — |
| 11 | Chain Lightning | Storm | Spec | 55 | 14 | Normal | 2F | — | Always Shocks a Soaked target | Tide: power 75 |
| 12 | Storm Call | Storm | Stat | — | 12 | Normal | FLD | 3 | Weather: Thunderhead 5t | — |
| 13 | Coin Toss | Gilt | Phys | 40 | 6 | Normal | 1F | — | 30% Tarnished | — |
| 14 | Gilded Edge | Gilt | Phys | 50 | 10 | Normal | 1F | — | High crit (1/4) | — |
| 15 | Golden Ram | Gilt | Phys | 95 | 20 | Slow | 1F | — | User takes 1/8 of damage dealt | — |
| 16 | Haggle | Gilt | Stat | — | 8 | Normal | 1F | — | Steal target's highest positive stage | — |
| 17 | Gilded Guard | Gilt | Stat | — | 10 | Normal | SELF | — | Guard +1, Ward +1 | — |
| 18 | Ransom | Gilt | Stat | — | 10 | Normal | 1F | — | Tarnished 3t | Circuit: also Glitched 2t |
| 19 | Ember Flick | Ember | Spec | 40 | 6 | Normal | 1F | — | 20% Scorched | — |
| 20 | Flame Rush | Ember | Phys | 40 | 8 | Quick | 1F | — | — | — |
| 21 | Blaze Wave | Ember | Spec | 80 | 18 | Normal | 2F | 2 | 20% Scorched | — |
| 22 | Kindle | Ember | Stat | — | 8 | Normal | SELF | — | Spark +2 | — |
| 23 | Heatwave | Ember | Stat | — | 12 | Normal | FLD | 3 | Weather: Swelter 5t | — |
| 24 | Forge Strike | Ember | Phys | 65 | 14 | Normal | 1F | — | — | Gilt: ignores Guard stages, +20% |
| 25 | Shard Shot | Crystal | Phys | 40 | 6 | Normal | 1F | — | — | — |
| 26 | Prism Beam | Crystal | Spec | 55 | 12 | Normal | 1F | — | 20% Fractured | — |
| 27 | Crystal Lance | Crystal | Phys | 110 | 22 | Slow | 1F | 2 | — | — |
| 28 | Facet Wall | Crystal | Stat | — | 12 | Normal | SIDE | 3 | Veil: -30% Physical to your side 4t | — |
| 29 | Shardfield | Crystal | Stat | — | 10 | Normal | FSIDE | — | Hazard: foes entering take 1/8 HP | — |
| 30 | Resonance | Crystal | Spec | 55 | 12 | Normal | 2F | — | — | Storm: power 75, 30% Shocked |
| 31 | Ping | Circuit | Spec | 25 | 5 | Swift | 1F | — | — | — |
| 32 | Overclock | Circuit | Stat | — | 10 | Normal | SELF | — | Wits +2, Spark +1, then Glitched 1t | — |
| 33 | Data Burst | Circuit | Spec | 80 | 18 | Normal | 1F | — | — | — |
| 34 | Firewall | Circuit | Stat | — | 10 | Normal | SIDE | 3 | Allies Warded 3t (no new negative status) | — |
| 35 | Bug Out | Circuit | Stat | — | 8 | Normal | 1F | — | Glitched 3t | — |
| 36 | Patch | Circuit | Stat | — | 10 | Normal | ALLY | — | Heal 30%, remove 1 negative status | Mind: remove all |
| 37 | Splash Jet | Tide | Spec | 40 | 6 | Normal | 1F | — | 30% Soaked | — |
| 38 | Undertow | Tide | Phys | 50 | 10 | Normal | 1F | — | Target Wits -1 | — |
| 39 | Tsunami | Tide | Spec | 90 | 20 | Normal | 2F | 2 | — | — |
| 40 | Drizzle Call | Tide | Stat | — | 12 | Normal | FLD | 3 | Weather: Drizzle 5t | — |
| 41 | Tidal Mend | Tide | Stat | — | 12 | Normal | ALLY | — | Heal 35% + Regenerating 2t | — |
| 42 | Brine Spray | Tide | Spec | 45 | 10 | Normal | 2F | — | 50% Soaked | Frost: Chilled instead |
| 43 | Mind Prod | Mind | Spec | 40 | 6 | Normal | 1F | — | — | — |
| 44 | Lull | Mind | Stat | — | 10 | Normal | 1F | 2 | Asleep (max 2t; wakes on damage) | — |
| 45 | Psyche Crush | Mind | Spec | 75 | 18 | Normal | 1F | — | +30% if target has a negative status | — |
| 46 | Insight | Mind | Stat | — | 6 | Normal | SELF | — | Focused: next technique crits | — |
| 47 | Meditate | Mind | Stat | — | 10 | Normal | SELF | — | Spark +1, Ward +1 | — |
| 48 | Chorus | Mind | Spec | 55 | 12 | Normal | 2F | — | — | Tide: allies Regenerating 2t |
| 49 | Vine Lash | Verdant | Phys | 40 | 6 | Normal | 1F | — | — | — |
| 50 | Thorn Barrage | Verdant | Phys | 15 | 10 | Normal | 1F | — | Hits 3 times (15 each) | — |
| 51 | Canopy Crash | Verdant | Phys | 95 | 20 | Slow | 1F | — | — | — |
| 52 | Overgrowth | Verdant | Stat | — | 12 | Normal | FLD | 3 | Terrain: Overgrowth 5t | — |
| 53 | Snare Roots | Verdant | Stat | — | 8 | Normal | 1F | — | Snared 3t | — |
| 54 | Spore Cloud | Verdant | Stat | — | 12 | Normal | 2F | 2 | Foes Bite -1, Spark -1 | Mire: also Poisoned 2t |
| 55 | Swipe | Feral | Phys | 40 | 5 | Normal | 1F | — | — | — |
| 56 | Pounce | Feral | Phys | 40 | 8 | Quick | 1F | — | — | — |
| 57 | Maul | Feral | Phys | 90 | 22 | Normal | 1F | — | User Guard -1 | — |
| 58 | Howl | Feral | Stat | — | 10 | Normal | SIDE | 2 | Allies Bite +1 | — |
| 59 | Menace | Feral | Stat | — | 8 | Normal | 2F | — | Foes Bite -1; 30% Rattled | — |
| 60 | Pack Hunt | Feral | Phys | 60 | 12 | Normal | 1F | — | — | Feral: +50% if ally hit same target this turn |
| 61 | Gust | Gale | Spec | 35 | 6 | Quick | 1F | — | — | — |
| 62 | Wing Slice | Gale | Phys | 50 | 9 | Normal | 1F | — | High crit (1/4) | — |
| 63 | Cyclone | Gale | Spec | 80 | 18 | Normal | 2F | 2 | 30% Buffeted | — |
| 64 | Tailwind | Gale | Stat | — | 12 | Normal | SIDE | 3 | Allies Wits x1.5 3t | — |
| 65 | Updraft | Gale | Stat | — | 8 | Quick | SELF | 2 | Evading 1t | — |
| 66 | Gale Shear | Gale | Phys | 70 | 14 | Normal | 1F | — | — | Ember: +30%, 30% Scorched |
| 67 | Frost Nip | Frost | Spec | 40 | 6 | Normal | 1F | — | 30% Chilled | — |
| 68 | Ice Fang | Frost | Phys | 50 | 9 | Normal | 1F | — | 20% Chilled | — |
| 69 | Avalanche | Frost | Phys | 90 | 20 | Slow | 1F | — | x2 power if user was hit this turn | — |
| 70 | Snowfall | Frost | Stat | — | 12 | Normal | FLD | 3 | Weather: Snow 5t | — |
| 71 | Hoarfrost Armor | Frost | Stat | — | 10 | Normal | SELF | — | Guard +2 | — |
| 72 | Glacier Breath | Frost | Spec | 75 | 16 | Normal | 2F | 2 | — | Gale: always Chilled |
| 73 | Tackle | Plain | Phys | 35 | 4 | Normal | 1F | — | No STAB for anyone | — |
| 74 | Feint Strike | Plain | Phys | 25 | 6 | Swift | 1F | — | Breaks Brace and Evading | — |
| 75 | Brace | Plain | Stat | — | 10 | Swift | SELF | 2 | Blocks all attacks this turn | — |
| 76 | Cover | Plain | Stat | — | 8 | Swift | ALLY | 2 | Redirects single-target attacks to user this turn | — |
| 77 | Taunt | Plain | Stat | — | 6 | Quick | 1F | 2 | Target must use damaging techniques 2t | — |
| 78 | Purify | Plain | Stat | — | 10 | Normal | ALLY | — | Remove all negative statuses from self or ally | — |
| 79 | Still Air | Plain | Stat | — | 12 | Normal | FLD | 3 | Reset all stat stages; end weather, terrain, veils | — |
| 80 | Second Wind | Plain | Stat | — | 0 | Normal | SELF | 4 | Restore 40% max Stamina | — |

Coverage: 45 damaging and 35 status techniques; every type has at least one cheap opener, one big hit, one set-up or debuff, and exactly one synergy technique (12 in all); 6 set weather or terrain, 12 hit both foes, 7 heal, restore or cleanse.

---

## 6. Traits and quirks (passives)

A creature has **one Trait** (major passive) and **one Quirk** (minor passive from its genes).

- **Trait:** each archetype lists two Trait slots, A and B (Temtem). Slot A is the archetype's; slot B can be replaced by a part's `traitCandidates` (so a generated creature with spiked hide may roll Spiked Hide in slot B). The slot is kept through evolution and breeding passes the slot index. **Trait Swap** (rare crafted item) flips A/B.
- **Quirk:** the expressed allele of the living-world trait loci (§3.1: Nocturnal, Stormborn, Stubborn, Gentle...). Quirks are small, around ±5-10%, so genetics adds flavour without deciding fights. A purified Blighted creature gains the **Cleansed** quirk permanently (living world §1.5).

**Launch Traits (24 named + 12 Adepts):**

| Trait | Effect | Typical source |
|---|---|---|
| Warden | When defending a den: Guard +1 and Ward +1 at battle start | Ibex, Puffer lines |
| Raider | When attacking a den: Bite +1 or Spark +1 (higher stat) at battle start | Magpie, Howler lines |
| Pack Leader | Aura: partner's Feral techniques +10% | Howler line |
| Spiked Hide | Physical attackers take 1/16 max HP | spike parts |
| Thick Shell | Physical damage taken −20% | shell parts |
| Arcane Bark | Special damage taken −20% | bark or crystal plate parts |
| Static Coat | Physical attackers 30% Shocked | static mane parts |
| Gills | Immune to Soaked; Wits +1 in Drizzle | fin parts |
| Hot Blooded | Immune to Chilled/Frozen; Bite +1 when hit by Ember | ember tail parts |
| Antifreeze | Immune to Chilled/Frozen; Frost damage taken −25% | frost fur parts |
| Lightweight | Quick techniques act as Swift (still ordered below real Swift) | wing parts |
| Opportunist | +25% damage to targets with a negative status | Magpie line |
| Avenger | Partner KO'd: Bite +1, Spark +1, Wits +1 | many |
| Benefactor | Partner hit by a technique: heal partner 6% max HP | Puffer line |
| Resilient | Negative status durations −1 (minimum 1) | many |
| Receptive | Positive status durations +1 | Glowmoth line |
| Adaptive | Once per battle, before a hit, gain the incoming technique's type as secondary type | rare |
| Scavenger | Heal 1/8 max HP when any foe is KO'd | Bognewt line |
| Second Skin | First negative status each battle is ignored | rare |
| Conserver | Techniques costing 6 or less cost 0 | Glowmoth line |
| Sturdy Frame | From full HP, survive a KO hit at 1 HP once | Ibex line |
| Tactician | Its orders may use 1 extra rule slot | rare (bred) |
| Hoarder | Held item effects +50%; cannot be Tarnished | Magpie line |
| Glowing Core | At battle start, Evading 1 turn (once per battle) | glow organ parts |
| *Type* Adept (12) | That type's techniques +15% | any part with that type tag |

**Launch Quirks (genetic):** Nocturnal (Wits +1 stage in the night phase), Diurnal (Wits +1 by day), Stormborn (Storm techniques +5%, Thunderhead Wits +1), Stubborn (first stat drop each battle ignored), Gentle (healing done +10%), Hardy Gut (Poisoned deals half), Keen Eye (crit chance 1/12), Light Sleeper (Asleep lasts 1 turn), Thrifty (first technique each battle costs 0), Cleansed (immune to Blighted; story mark).

---

## 7. Buffs, debuffs and the field

Five layers, each with one visible marker in the battle UI and one line in the battle log.

### 7.1 Stat stages

- Bite, Guard, Spark, Ward, Wits have stages **−4 to +4**, 25% per stage (Temtem's step, narrower range): +1 ×1.25, +2 ×1.5, +3 ×1.75, +4 ×2.0; −1 ×0.8, −2 ×0.67, −3 ×0.57, −4 ×0.5.
- Stages **reset on withdraw** (Pokémon's rule): retreating to the reserve is the counterplay to set-up.
- Crits ignore the attacker's negative and the defender's positive stages (Pokémon).

### 7.2 Timed buffs

Separate multipliers with a duration, from techniques, items and traits ("Tailwind: Wits ×1.5 for 3 turns", "Charge Up: next Storm technique ×1.5"). A buff of the same name refreshes its duration instead of stacking; different buffs multiply. **Cap:** all timed buffs on one stat together stay within **×0.5 to ×2.0**.

### 7.3 Auras

Passive effects a creature radiates to its side (from Traits like Pack Leader, or from held items like a War Banner later). One aura of each name per side; the strongest copy wins. At most 2 aura sources per side. Auras end when the source is KO'd or withdrawn.

### 7.4 Side effects: veils and hazards

- **Veils** sit on a side for a few turns: Facet Wall (−30% physical, 4t), Firewall (allies Warded, 3t), Tailwind (Wits ×1.5, 3t). Max 2 veils per side.
- **Hazards** sit on the foe's side until cleared: Shardfield (creatures entering take 1/8 max HP). One hazard per side at launch.
- **Still Air** clears all veils, hazards, weather, terrain and stages.

### 7.5 Weather

One battle weather at a time. **Ambient weather** comes from the living world: `weatherAt(pulse, biome, t)` at the den's site when the battle starts, and it is mild (the living-world cap of ±10%). **Technique weather** (Storm Call, Heatwave, Drizzle Call, Snowfall) is strong, lasts 5 turns, then the ambient weather returns.

| Battle weather | World weathers that map to it (ambient, ±10%) | Technique version (5 turns, ±30%) | Status interaction |
|---|---|---|---|
| **Drizzle** | Drizzle, Downpour, Swell, Damp | Tide +30%, Ember −30% | Scorched cannot apply and is cured; Soaked lasts +1 |
| **Thunderhead** | Thunderhead, Canopy Storm | Storm +30%; Storm techniques never miss | Shocked chance on Storm techniques ×2 |
| **Swelter** | Humid, Bustle | Ember +30%, Frost −30% | Chilled/Frozen cannot apply; Scorched lasts +1 |
| **Snow** | Snow | Frost +30%; Frost-types Guard ×1.2 | Chilled → Frozen needs one Chill, not two |
| **Gusts** | Gale, Riptide | Gale +30%; all Quick become Swift for Gale-types | Evading lasts +1 |
| **Haze** | Mist, Haze, Echo | Mind +30%; non-Mind accuracy −10% | Asleep lasts +1 |
| **Shimmer** | Glowfall, Aurora, Gold Rain | Crystal +30% (Gold Rain: Gilt) | Fractured lasts +1 |
| Clear | Clear, Calm, Still, Bloom | — | — |

Dens therefore change character with the weather: a Storm squad wants to attack the swamp during Thunderhead, and defenders can post a Drizzle-setter. All of it reads from the existing pulse, so it costs nothing extra.

### 7.6 Terrain

One terrain at a time, 5 turns. Den battles start with the den biome's **homeground** in its mild form: creatures of either biome type get +10% on that type's techniques. This replaces v1's flat `homeAdvantage` with something visible and typed.

| Terrain | Biome (homeground) | Technique version (5 turns) |
|---|---|---|
| Mirefield | swamp | Mire +30%; non-Mire grounded creatures Wits −1 on entry |
| Gilded Floor | bazaar | Gilt +30%; held items cannot be Tarnished |
| Glowcave | caverns | Crystal and Circuit +20%; accuracy +10% |
| Tidepool | reef | Tide +30%; all heal 1/16 per turn if Soaked |
| Overgrowth | jungle | Verdant +30%; all creatures heal 1/16 per turn |
| Windswept | highlands | Gale +30%; Frost-types immune to Buffeted |

Launch techniques set Mirefield and Overgrowth; the rest are homeground-only until later content.

### 7.7 Status conditions

Up to **2 negative and 2 positive** at once; a third of the same kind replaces the oldest. Re-applying a status the target already has does nothing. Durations are fixed in turns and survive withdrawal (Temtem). Crowd control that stops actions lasts at most 2 turns (Temtem's freeze cap).

| Status | Kind | Effect | Duration | Source type | Immune |
|---|---|---|---|---|---|
| Poisoned | − | lose 1/10 max HP per turn | 3t | Mire | Mire |
| Shocked | − | acts last in its priority tier; Wits ×0.75 | 2t | Storm | Storm |
| Tarnished | − | held item disabled | 3t | Gilt | Gilt |
| Scorched | − | lose 1/16 per turn; Bite ×0.7 | 3t | Ember | Ember |
| Fractured | − | Guard/Ward cannot rise; physical damage taken +15% | 3t | Crystal | Crystal |
| Glitched | − | stamina costs ×1.5; synergy off | 2-3t | Circuit | Circuit |
| Soaked | − | Storm damage taken ×1.3; makes Chill freeze faster; cures Scorched | 3t | Tide | Tide |
| Asleep | − | cannot act; wakes when damaged, then Alert | max 2t | Mind | Mind |
| Snared | − | cannot withdraw; Wits −1 per turn | 3t | Verdant | Verdant |
| Rattled | − | cannot use Quick or Swift techniques; Guard ×0.85 | 2t | Feral | Feral |
| Buffeted | − | Wits −1 stage per turn; cannot be Evading | 2t | Gale | Gale |
| Chilled → Frozen | − | Chilled: no effect alone; a second Chill = Frozen (cannot act, can Rest) | 3t / max 2t | Frost | Frost |
| Winded | − | Rest only (after overexertion) | 1t | any | — |
| Blighted | − | healing halved; a random stat −1 each turn | 3t | Blight (event) | Cleansed quirk |
| Regenerating | + | heal 1/10 per turn | 2-3t | Tide, Verdant | — |
| Invigorated | + | stamina costs ×0.5 (cancels Glitched) | 2t | items, traits | — |
| Evading | + | dodges the next offensive technique | 1t | Gale | — |
| Warded | + | no new negative status | 3t | Circuit | — |
| Focused | + | next technique crits | until used | Mind | — |
| Alert | + | cannot fall Asleep | 1t | after waking | — |

### 7.8 Cleanses

| Cleanse | Removes | From |
|---|---|---|
| Purify | all negative statuses on self or ally | Plain technique |
| Patch | 1 negative status (all with a Mind partner) + heal 30% | Circuit technique |
| Still Air | all stages, veils, hazards, weather, terrain | Plain technique |
| Withdraw | the withdrawing creature's stages (not statuses) | order |
| Drizzle / Swelter | Scorched / Chilled-Frozen | weather |
| Cleansing Charm | first negative status, once per battle | held item |
| Resilient, Second Skin | shorter or ignored statuses | Traits |

### 7.9 Stacking order (one rule for everything)

`effective stat = base stat × stage multiplier × timed-buff product (capped 0.5-2.0) × aura (one per stat) × status (Scorched, Shocked, Rattled)`.
`damage modifier M = STAB × type × spread × crit × weather × terrain × trait × item × roll`, applied in that order with a floor after each step. The battle log shows every multiplier that fired, so a player can always answer "why did that hit so hard?".

---

## 8. Held items

One per creature. Crafted from living-world materials (§3.4) or won from titans and bounties; never sold for money (rule 5). Effects stay at or under about +20% so no item decides a fight alone.

| Item | Effect | Notes |
|---|---|---|
| *Type* Totem (12) | that type's techniques +15% | e.g. Storm Totem from reed + wire + Thunderhead drop |
| Stamina Gourd | max stamina +20% | |
| Swift Feather | Wits +10% | |
| Iron Bark | physical damage taken −15% | |
| Silk Veil | special damage taken −15% | |
| Cleansing Charm | cures the first negative status, once | |
| Last Leaf | from full HP, survive one KO hit at 1 HP, once | consumed for the battle only, never destroyed |
| Shell Bell | heal 1/8 of damage dealt | |
| Weather Stone (4) | weather set by the holder lasts 8 turns | Storm, Heat, Rain, Snow |
| Mirror Shard | reflects the first stat drop | |
| Warden's Banner | den defence only: Guard +1, Ward +1 at start | does not stack with Warden Trait (strongest wins) |
| Siege Horn | den attack only: Bite +1, Spark +1 at start | mirror of the Banner |
| Berry Pouch | at <50% HP heal 25%, once | |
| Training Weights | TP gain ×2, Wits −10% in battle | progression item |
| Lucky Clover | XP +25% | progression item |
| Stillstone | prevents evolution while held | |
| Bond Ribbon | bond gain +50% | |

"Once" items reset after every battle; nothing is ever used up permanently in a fight.

---

## 9. Evolution

- **Gate:** level **and** bond, matching living world §3.2: stage 2 at **Level 16+ and Bond 40**, stage 3 at **Level 32+ and Bond 80**.
- **Branch condition** chosen at the moment of evolving, from the living world: the current site's **biome**, **weather** and **day phase** (`phaseAt`, 6-hour web day), an **item** (crafted evolution stones), or a **bond** extra (Bond 100 for a hidden branch). Evolving "here" sends only what a scout already sends (curated domain or peppered wild key) on a player action, so rule 3 holds; the server re-derives weather and phase from the stored pulse.
- **Effect:** base stat total rises into the next band (about +20%); may add a secondary type; Trait slot index kept; teaches a signature technique; ADR-0033 grows or swaps parts to match (a new body tier, horns on a ram).
- **Never forced:** the player taps Evolve; Stillstone blocks it; nothing is lost.

| Line | Stage 2 branches | Stage 3 branches |
|---|---|---|
| Bognewt (Mire) | **Mirelurk** (Mire, default) · **Stormnewt** (Mire/Storm, during Thunderhead) | Mirelurk → **Bogwarden** (Mire/Crystal, Glowcave stone) · Stormnewt → **Tempest Axolord** (Storm/Mire, night) |
| Gilded Magpie (Gilt/Gale) | **Coinwing** (Gilt/Gale) · **Hoardcrow** (Gilt/Mind, at night) | **Treasurer Rook** (Gilt/Gale, Gold Rain) · **Midnight Broker** (Gilt/Mind, Bond 100) |
| Glowmoth (Crystal) | **Lanternmoth** (Crystal/Ember, night in Caverns) · **Arcmoth** (Crystal/Storm, during Glowfall) — the living-world example | **Beaconmoth** · **Arclight Empress** |
| Reef Puffer (Tide) | **Spinefish** (Tide/Feral, with Spiked Hide) · **Chorus Puffer** (Tide/Mind, by day) | **Reef Bastion** (Tide/Crystal) · **Siren Puffer** (Tide/Mind, Haze) |
| Canopy Howler (Feral/Verdant) | **Canopy Alpha** (Feral/Verdant) · **Storm Howler** (Feral/Storm, Canopy Storm) | **Jungle Sovereign** · **Thunder Sovereign** |
| Highland Ibex (Frost) | **Crag Ibex** (Frost/Crystal) · **Gale Ibex** (Frost/Gale, in Gusts) | **Glacier Ram** · **Aurora Ram** (Aurora, about 2% weather) |

Branch counts double the dex without new base art per branch: the art pipeline (ADR-0029) recolours and adds parts.

---

## 10. Battle format and orders

### 10.1 Recommendation: 3-creature squads, 2 on the field, 1 in reserve

| Format | For | Against | Verdict |
|---|---|---|---|
| 1v1 | simplest to read; fastest | no synergy, no swaps, type matchups decide everything; one bad pick and the fight is over before it starts | use for **sparring tutorials** only |
| **2v2 doubles + 1 reserve** (Temtem) | synergy, targeting, partner protection (Cover), withdraw-to-reserve counterplay; fits ADR-0031's 1-3 attackers exactly | slightly more to read | **recommended for dens, duels, ranked** |
| 3v3 all on field | spectacle | 6 actors per turn makes a 30-second replay too busy; targeting orders get complicated | no |

A side with fewer creatures fights with what it has (one creature fights alone; two fill both slots with no reserve).

**Dens:** the defending lineup is the owning tribe's active guards in **warden order** (post freshness × level, strongest first); the first two take the field and the third is the reserve. Each guard fights with its owner's orders, so clanmates' creatures can synergise on a shared den. **Change from ADR-0031:** today every guard fights at once. With v2, at most 3 guards fight per challenge; a win KOs or routs those 3, and the den flips only when no active guard is left. A big den therefore takes several attacks (EVE's "numbers don't speed it up" lesson, already in the titans design) and a lone defender is not mobbed by every attacker at once. This is flagged for Mikey (section 14).

**Battle length:** at most **12 turns**. From turn 9 "Dusk falls": all damage ×1.25 per turn, so stalls end. If both sides still stand after turn 12, the defender holds (as in v1). Replays run at about 0.35 s per action with a skip button; a typical den fight is 6-9 turns and **15-25 seconds**.

### 10.2 Orders (gambits) for every creature

Each creature carries **orders**: an ordered list of rules, checked top-down each turn; the first rule whose condition is true and whose technique is usable runs. If none fire, the **default AI** acts. FF12's "no redundant actions" applies: the engine skips a rule that would re-apply a status the target already has, re-set active weather, or heal a full-HP ally.

**Slots:** 2 rules at the start, +1 at levels 10, 20, 30 and Bond 60 (max 6; the Tactician Trait adds 1).

**Conditions (launch set):**

| Group | Conditions |
|---|---|
| Self | HP below 25/50/75% · stamina below X · has a negative status · has no positive status · first turn on field · partner KO'd |
| Partner | HP below 25/50% · has a negative status · is a given type · is Asleep/Frozen |
| Foe | weak to this technique · resists my types · HP below 25/50% · has status X / no status · is setting up (gained a stage last turn) · is Evading |
| Field | weather is X · terrain is X · turn ≥ N · Dusk has fallen · I am defending / attacking |

**Targets:** foe lowest HP · foe weakest to this technique · foe with highest Bite or Spark · the foe that hit me last · partner · self.

**Special actions** usable in rules: **Rest**; **Withdraw** (swap with the reserve; the withdrawn creature leaves the fight without being KO'd); **Overexert if it KOs**.

**Example (a Puffer guarding a den):**
```json
{ "rules": [
  { "if": [{ "self.hp.below": 25 }], "do": "withdraw" },
  { "if": [{ "partner.status.negative": true }], "do": "purify", "target": "partner" },
  { "if": [{ "field.weather.not": "drizzle" }, { "self.firstTurn": true }], "do": "drizzle-call" },
  { "if": [{ "foe.weakTo": "tsunami" }], "do": "tsunami" },
  { "do": "splash-jet", "target": "foe.lowestHp" }
]}
```

**Presets** for casual players: *Brawler* (strongest affordable hit on the weakest foe), *Guardian* (buff, Cover, heal partner), *Trickster* (status first, then damage), *Cautious* (withdraw at 25% HP, Rest when low). Each creature gets one by role automatically, so a player who never opens the editor still fights sensibly. A "Suggest orders" button writes rules from the loadout.

**Default AI** (also the wild AI): score each usable technique-target pair as expected damage % of the target's HP × type multiplier, plus a value for status and buffs the target lacks, minus a stamina penalty, then pick the best with a seeded tie-break. Never overexerts unless it secures a KO.

### 10.3 Who chooses what, by mode

| Mode | Attacker | Defender | Resolves |
|---|---|---|---|
| **Den challenge** (existing `POST /challenge`) | squad of 1-3 + its orders | warden-order guards + their owners' orders | instantly on the server; replay shown |
| **Spar** (new, free) | squad + orders | ghost of a scouted den's lineup with default AI (orders are private) | on the client only; no KO, no rewards, 10/day; no server cost |
| **Duel** (friend or rival, both online) | live turns: pick each creature's action within 20 s, orders auto-fill on timeout | live turns | per turn, server-resolved |
| **Ranked** | live turns, or "Auto" (orders only) if both agree | same | per turn |
| **Titan squad** | 1-3 players, 2 creatures each, live turns with a 20 s window | the Titan (scripted, telegraphed) | per turn |

Attackers never play live turns against an offline defender's orders: a human reacting each turn would beat a static list every time, which would make defence pointless. Live play is reserved for when both sides are human (or the side is a scripted Titan).

### 10.4 Live turns on the free tier

No Durable Objects (ADR-0003). A live battle is one `battle_sessions` row: seed, snapshot, the turn number, and each side's submitted actions for the current turn. `POST /battle/:id/turn {turn, actions}` stores the actions; whichever request arrives after both sides submitted, or after the 20 s deadline, resolves the turn by re-running the deterministic sim from the seed and all stored actions (idempotent: same input, same state). Clients learn the result by polling every 3 s during a live battle (roughly 40-60 requests per player per duel) or, better, through a Supabase Realtime broadcast channel per session, which the free plan includes, so polling disappears. At 100 players this is far inside 100k requests a day; past about 800 daily players switch fully to Realtime.

### 10.5 Titans on the v2 engine

- Squads follow the titans design: up to 3 players × 2 creatures share one bout; damage feeds the global Titan HP pool.
- The Titan is a scripted combatant with 2 actions per turn, phase changes at HP thresholds, and a **telegraph**: the move it will use next turn is shown with its type and target (Monster Hunter Stories' readable patterns). Players counter by withdrawing the targeted creature, Bracing, Covering, raising a Veil, or setting a weather that weakens the telegraphed type. Reading the Titan is the skill.
- Squads that cannot be online together fight the same Titan with orders, at the titans design's "Cautious" rules.
- KO follows rule 1 unchanged (8h). The Cautious withdraw rule and Brace/Cover give players real tools to keep creatures standing.

### 10.6 KO rules in v2

- A creature reduced to 0 HP is KO'd for 8h, exactly as ADR-0031: never killed, deleted or stolen.
- A creature that **withdraws** or is still standing when the battle ends is not KO'd.
- Overexertion and Dusk cannot KO by themselves (minimum 1 HP), so no creature is ever lost to its own orders.

---

## 11. Balance and anti-power-creep

### 11.1 Level fairness by mode

| Mode | Levels | Genes | TP | Why |
|---|---|---|---|---|
| Den challenge | **soft sync**: effective level = 25 + level/2 (L10 fights as 30, L50 as 50) | as owned | as owned | your investment counts, but a level gap shrinks by half |
| Spar | as owned | as owned | as owned | practice |
| Duel (bracketed) | brackets ≤15, ≤30, ≤50; creatures above a bracket are scaled down to its cap | as owned | as owned | friendly fairness |
| **Ranked** | **all normalised to L50** | **all 15** | freely re-spread for ranked (Showdown model) | skill and team, not grind |

Ranked still requires owning the archetype or species (collection matters), and the creature's Trait slot, parts and known techniques. This follows Temtem's path from auto-scaling to Showdown builds ([Crema](https://crema.gg/temtem/throw-down-with-showdown-the-1-2-update-is-here/)).

### 11.2 Newcomer protection

- Accounts under 7 days: their creatures fight den challenges at least at effective level 35, and the first 3 KOs each day recover in 4h instead of 8h. *(That second point changes the 8h rule, so it is listed for Mikey; without it, newcomers still get the level floor.)*
- Free sparring and preset orders mean a newcomer can test a squad against a real den before spending energy.
- Ranked unlocks after 10 den battles, with placement matches.

### 11.3 Power-creep brakes

1. **Stat-total bands** per stage and rarity; parts reshape stats, never add total (section 2).
2. **Technique budget line** (`Power ≈ 3 × STA + 25`, section 5.1). Anything above needs a cooldown or drawback.
3. **Caps:** items ≤ about +20%, timed buffs ×0.5-2.0, stages ±4, dual weakness ×3, crowd control ≤2 turns, 2 veils, 2 auras, 2 negative statuses.
4. **No new mechanic without an icon and a log line.**
5. **Season patches only:** balance changes ship at season start (every 4 weeks here), never mid-season (Temtem).
6. **Telemetry from what we already store:** `battles` rows (28 days) give pick rate, win rate and KO rate per archetype, technique and Trait via one SQL view. Flag anything over 55% win rate with 5%+ pick rate for the next season.
7. **Rules, not nerfs:** write general checks (Temtem 1.7): no Swift technique above 30 power; no creature with two 0-cooldown STAB hits of both its types *and* priority; healing over 35% needs a cooldown.
8. **Community balance helpers** from the alpha's most active players, as Temtem did, once there is a scene.

### 11.4 Keeping it fun for casual browsing

- Every battle under 30 seconds, with skip.
- "Quick result" toggle: just the outcome card (who fell, den held or flipped).
- Presets and "Suggest orders" so the editor is optional.
- Rested XP and daily freshness instead of grind.
- Losing pays XP and TP; KO is a timer, not a loss of anything.
- One battle UI everywhere: two creatures a side, HP and stamina bars, status icons, a one-line log ticker.

---

## 12. Data model, engine v2 and migration

### 12.1 Content files (JSON under `data/`, schema-tested in `shared/`)

| File | Contents | Size at launch |
|---|---|---|
| `data/types.json` | 12 types, biome map, `strong`/`resisted` lists, multipliers, signature status | 2 KB |
| `data/techniques.json` | 80 techniques: id, type, class, power, stamina, priority, target, cooldown, accuracy, effects[], synergy | 25 KB |
| `data/statuses.json` | 20 statuses: kind, duration, tick, modifiers, immunities, weather interactions | 4 KB |
| `data/traits.json` | 36 Traits + 10 Quirks as effect descriptors | 8 KB |
| `data/items.json` | ~30 held items | 5 KB |
| `data/temperaments.json` | 13 temperaments | 1 KB |
| `data/archetypes.json` | body plans: base stats, Trait slots, learnset by level, evolution lines and branch conditions | 10 KB |
| `data/species/<id>.json` | curated presets: archetype, parts, name, dex text, typing override | 1 KB each |
| `data/parts.json` | **ADR-0033 owns**; this layer reads `PartBattleTags` | — |
| `data/battle-rules.json` | constants: turn cap, Dusk, caps, XP curve, brackets | 1 KB |
| `data/orders.json` | condition and target catalogue, slot unlocks, presets | 3 KB |

Effects are **descriptors, not code** (rule 4): `{ "kind": "status", "status": "poisoned", "chance": 20, "target": "target" }`, `{ "kind": "stage", "stat": "wits", "delta": -1 }`, `{ "kind": "heal", "pct": 35 }`, `{ "kind": "weather", "set": "thunderhead", "turns": 5 }`. The engine has a fixed vocabulary of about 25 effect kinds; new content combines them. Balance numbers can later come as remote JSON with the pulse (ADR-0008 allows remote JSON content, not code).

### 12.2 Creature row additions (Postgres)

`level int`, `xp int`, `tp jsonb` (7 small ints), `temperament text`, `trait_slot smallint`, `known_techniques text[]`, `loadout text[4]`, `held_item text`, `orders jsonb` (≤1 KB, validated), `bond` (from living world). Genes, quirks and parts live in the ADR-0033 genome column. Stats are **derived on read** by `computeStats(creature, data)` in `shared/`, never stored, so a balance patch never needs a data migration.

### 12.3 Engine v2 (`shared/src/battle/v2/`)

```ts
type BattleInputV2 = {
  version: 2; dataVersion: string;              // hash of the content bundle used
  mode: "den" | "spar" | "duel" | "ranked" | "titan";
  seed: string;                                 // 128-bit server seed (ADR-0031)
  field: { biome: BiomeId; weather: WeatherId; phase: PhaseId; homeground?: BiomeId };
  sides: [SideInput, SideInput];                // [attacker, defender]
  liveActions?: Record<number, TurnActions>;    // duels, ranked, titans: actions per turn
};
type SideInput = { creatures: CombatantV2[]; active: [string, string?]; reserve?: string; defending: boolean };
type CombatantV2 = {
  id: string; ownerId: string; archetypeId: string; speciesId?: string;
  types: [TypeId, TypeId?]; level: number; stats: Stats7;        // already computed + synced for the mode
  techniques: TechniqueId[]; trait: TraitId; quirk?: QuirkId; item?: ItemId;
  orders: Orders; postStrength?: number; bond: number;
};
function simulateBattleV2(input: BattleInputV2, data: ContentBundle): BattleResultV2;
```

**Turn loop:** start of battle (traits, items, homeground, ambient weather) → each turn: choose actions (live actions, else orders, else default AI) → order by priority tier, then effective Wits, then a seeded tie-break → resolve each action (accuracy, crit, damage, effects, triggers) → end of turn (status ticks, durations, weather and terrain countdown, stamina regen, Dusk) → fill empty slots from the reserve → stop when one side has no creature able to act or turn 12 ends.

**Determinism:** integer maths only; multipliers are basis points (×10,000) applied in the fixed order of 7.9 with a floor after each; one RNG stream `createRng("battle:v2:" + seed)` drawn in a fixed order (tie-breaks, then per action: accuracy, crit, roll, effect chance). The same input gives the same result on the server, in the extension and in tests. A purity test (already in `shared/test/purity.test.ts`) keeps it free of I/O and clocks. Cost: a 12-turn doubles battle is a few thousand operations, well inside the Worker's CPU limit.

**Replay log:** compact tuples, one per event, for example `[turn, "hit", actor, target, techIdx, dmg, hpAfter, flags]`, plus `"status"`, `"stage"`, `"heal"`, `"sta"`, `"weather"`, `"terrain"`, `"veil"`, `"trait"`, `"item"`, `"withdraw"`, `"enter"`, `"ko"`, `"telegraph"`, `"end"`. Like ADR-0031, the stored battle keeps seed + snapshot, not the log; the log is regenerated for replays. To replay battles fought before a season patch, the extension bundles the **current and previous** `dataVersion` content (about 60 KB each); the 28-day retention means two versions always suffice.

### 12.4 Migration from `battle.ts` and the challenge flow

1. **Freeze v1.** Move `simulateBattle` to `battle/v1.ts` unchanged. Stored v1 battles (28-day retention) keep replaying with it; delete it 28 days after v2 ships.
2. **Map existing creatures** once, in a migration: v1 species stats become the section 4.2 base stats; each creature gets level 10, genes from its genome if ADR-0033 has given it one, otherwise rolled from `hash(creatureId)` so the result is fair and reproducible; temperament rolled the same way; Trait slot A; the learnset's loadout at level 10; the role preset as orders.
3. **Challenge (ADR-0031) upgrade.** `POST /challenge` keeps its contract (`denKey`, 1-3 `creatureIds`, `requestId`) and gains an optional `active` pair. `challenge_prepare` returns v2 combatants (with orders, item, techniques); the Worker builds `BattleInputV2` with the den's ambient weather from the stored pulse and the den biome as homeground; `challenge_apply`'s checks stay (stale-den detection, idempotency, KO list sanity) with one change: the defender set is the warden-order top 3, and a flip needs every active owner-tribe guard gone. `battles` gains `version` and `data_version`; `toBattleLog` gets a v2 variant; the extension's replay renderer (450 ms per round today) moves to per-action steps.
4. **Living world weather** (`BATTLE_VERSION 2` in its L2 milestone) folds into this engine: whichever lands first takes version 2, and weather is just the `field.weather` input. The two specialists should agree one version number.
5. **Titans** keep `simulateTitanBout` on v1 until the titan milestone (D11) moves them to v2 with telegraphs.

---

## 13. Milestone plan (PR-sized)

Each step is one PR of roughly 300-900 lines with tests and an ADR (coordinator assigns numbers; 0033 is creature generation and 0034 the World Pulse, so these start at 0035).

| # | Milestone | Shared / data | Server | Extension |
|---|---|---|---|---|
| **D1** | **Types and chart** | `types.json`, schema tests, `typeMultiplier()`; species get types; v1 sim unchanged | none | type badges on creature cards and dex |
| **D2** | **Stats, genes, temperaments, levels** | `computeStats`, XP curve, `temperaments.json`, archetype base stats; v1 sim reads a v2→v1 bridge until D3 | migration: level, xp, tp, temperament; TP assign endpoint; XP on battles/care/guard | stat card with gene bars, TP allocation |
| **D3** | **Engine v2 core: techniques and stamina** | `battle/v2` with damage, STAB, type, stamina, Rest, overexertion, priority, cooldowns, first 40 techniques, default AI, log; v1 frozen | `/challenge` on v2 (warden order top 3), `battles.version` | loadout editor, v2 replay |
| **D4** | **Traits, items, statuses, buffs, field** | all 80 techniques, `statuses.json`, `traits.json`, `items.json`, stages, timed buffs, auras, veils, hazards, weather and terrain, cleanses | ambient weather from the pulse; held item equip | status icons, log ticker, item slot |
| **D5** | **Orders (gambits)** | `orders.json`, evaluator, presets, "Suggest orders" | orders validation and storage | orders editor; free client-side sparring vs den ghosts |
| **D6** | **Doubles and synergy** | 2 active + reserve, targeting, Cover, Withdraw, synergy, spread ×0.75, Dusk | den lineup rules; formation in `/challenge` | two-slot battle view |
| **D7** | **Learnsets, scrolls, part techniques** | archetype learnsets, scroll teaching, ADR-0033 part tags read | craft scrolls (living world L7 hook) | technique list, scroll use |
| **D8** | **Evolution with branches** | branch conditions (weather, phase, biome, item, bond), signature techniques | `POST /evolve` re-deriving weather and phase from the pulse | evolve flow with branch preview |
| **D9** | **Duels (live turns) and brackets** | `liveActions` input, bracket scaling | `battle_sessions`, turn endpoint, Realtime channel | duel invite and live battle UI |
| **D10** | **Ranked** | L50 normalisation, ranked TP spreads, telemetry view | ladder, seasons, placement | ranked tab |
| **D11** | **Titans on v2** | scripted titan combatant, telegraphs, phases | titan squad sessions | telegraph UI |

D1-D4 already make every den fight feel like Pokémon/Temtem; D5 gives defenders real control; D6 is where synergy appears.

---

## 14. Decisions only Mikey should make

1. **Type names and flavour.** The 12 names (Mire, Storm, Gilt, Ember, Crystal, Circuit, Tide, Mind, Verdant, Feral, Gale, Frost) set the game's tone and the art direction for 12 icons and colours. Keep, rename, or swap any?
2. **Den fights cap at 3 defenders per challenge** (a big den needs several wins to flip) instead of every guard fighting at once as ADR-0031 does now. It changes how dens feel to hold and to take.
3. **Newcomer KO softening:** should a new account's first 3 KOs a day recover in 4h instead of 8h? It changes the 8h rule, so it is yours to call; the design works without it.

Everything else (formulas, the chart, caps, format, the orders system) is recommended above and can be tuned in playtests.

---

## Sources opened

Pokémon: [STAB](https://bulbapedia.bulbagarden.net/wiki/Same-type_attack_bonus) · [Stats, IVs, EVs, Natures](https://bulbapedia.bulbagarden.net/wiki/Stat) · [Stat stages](https://bulbapedia.bulbagarden.net/wiki/Stat_modifier) · [Abilities](https://bulbapedia.bulbagarden.net/wiki/Ability) · [Held items](https://bulbapedia.bulbagarden.net/wiki/Held_item) · [Weather](https://bulbapedia.bulbagarden.net/wiki/Weather) · [Methods of evolution](https://bulbapedia.bulbagarden.net/wiki/Methods_of_evolution).
Temtem: [Types](https://temtem.wiki.gg/wiki/Types) · [Stats, stamina, SVs, TVs, stages](https://temtem.wiki.gg/wiki/Stats) · [Techniques, priority, hold, synergy, targeting](https://temtem.wiki.gg/wiki/Synergy) · [Traits](https://temtem.wiki.gg/wiki/Traits) · [Status conditions](https://temtem.wiki.gg/wiki/Status_Conditions) · Crema: [Ranked update](https://crema.gg/temtem/ranked-update), [1.2 Showdown](https://crema.gg/temtem/throw-down-with-showdown-the-1-2-update-is-here/), [1.3 balance](https://crema.gg/temtem/nuzlocke-this-speedrun-that-patch-1-3-and-season-3-are-now-live), [1.7 balance](https://crema.gg/temtem/welcome-to-the-neon-reverie-patch-1-7-is-out-now).
Cassette Beasts: [Types and chemistry](https://wiki.cassettebeasts.com/wiki/Types) · [AP](https://wiki.cassettebeasts.com/wiki/AP) · [Fusion](https://wiki.cassettebeasts.com/wiki/Fusion).
Monster Hunter Stories: [Capcom manual, battle rules](https://game.capcom.com/manual/MHST_Multi/en/switch/page/6/2).
Nexomon: [Types](https://nexomon.fandom.com/wiki/Types).
Final Fantasy XII: [Gambits](https://finalfantasy.fandom.com/wiki/Gambits).
Super Auto Pets: [The Basics](https://superautopets.wiki.gg/wiki/The_Basics). Teamfight Tactics: [Mana](https://wiki.leagueoflegends.com/en-us/TFT:Mana).
Repo: `shared/src/battle.ts`, `shared/src/species.ts`, `shared/src/types.ts`, `docs/DECISIONS.md` at `f7ae8a7`; branch `m4-1-challenge` (ADR-0031).
