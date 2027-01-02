# Wildweb: Capitals — permanent civic layer (design check)

*Design check for board task #12, 2027-01-01 (KAI), approved by Hark on
PR #314 (LGTM; all 12 questions decided — see Decisions below and ADR-0701).
No code in this PR: this doc is the approved design the C1–C3 build slices
(Hark cutting them as board tasks) implement, before any generator, data
file or map work starts. It covers only the permanent layer of
`docs/design/titans.md` — concepts D (Capitals/hubs) + E (Grand Bazaars) and
the Capital half of §4 (procedural generator) and §3.7 (Capitals every day).
The weekly event layer (Blight Surge → Titan Hunt → Citadel Contest,
titans.md §3.1–3.6, milestones T1/T3/T4) is out of scope here; the pure hunt
rules already landed as `shared/src/titan.ts` (ADR-0572, PARTIAL, unwired).
Brand rules are `docs/design/titans-brand-policy.md`; privacy is ADR-0043.*

## Decisions (Hark, PR #314 review)

Hark: "LGTM, arm after KAI records the decisions. Careful, grounded
proposal; the capitalId privacy mechanism is exactly right." Decided:

- **Q1 (a)** Opaque `capitalId` everywhere; domains only in the bundled
  roster for on-device matching and labels.
- **Q2 (a)** titans.md's roster; the Swamp absence is stated as a deliberate
  brand-policy choice (news sites), revisited after launch. (With Q8 the
  roster is 11 Capitals, below.)
- **Q3 (c)** Layered naming: "Place — Institution, Role".
- **Q4 (a)** Hand-picked landmark tiles for the 4 non-landmark Capitals;
  aliases on-device only; alias dens never merged.
- **Q5 (a)** Seasonal dressing only re-rolls; identity is permanent.
- **Q6 (a)** Capital markers/labels always visible; terrain fogs normally.
- **Q7 (a)** No presence mechanics in v1 (no Witness stamp).
- **Q8 (a), amended** Front doors only in C1–C3, and **Hagglers' Ring is
  dropped — 11 Capitals** until player trading exists (no dormant dead
  end, cohesion 5.2). ebay.com / Haggler's Rest stays an ordinary landmark
  den; it can return as a Capital only with a real trading service.
- **Q9 (a)** Snapshot `world.overrides` in C3, day one.
- **Q10 (a)** No holder storage now.
- **Q11 (a)** Generator scope is Capital identity only.
- **Q12** ADR-0701 (KAI extension block; 0700 is clan wars).

The sections below are updated to these decisions; §9 keeps the original
questions with their decided answers for the record.

## TL;DR of the approved design

- A **Capital is an editorial record, not a discovered place**: a short
  curated roster (titans.md proposed 12 mega-sites; 11 approved, Q8), each with an opaque
  `capitalId`, one civic role, one landmark on the map, and generated
  seasonal dressing. Nothing about a Capital is derived from any player's
  browsing, ever.
- **Site-key mechanism (the decision that matters most, Q1):** the device
  matches the active tab against a *bundled* alias table locally and sends
  nothing on tab change. Server actions name only the `capitalId`
  (`"wellspring"`), never a domain or URL. The generator seeds from
  `capitalId + season + generatorVersion`, **not** from the domain — so
  renaming, re-aliasing or removing a site never re-rolls its identity, and
  no domain string is an input to anything stored or logged per player.
- **Roles front existing systems; they do not duplicate them.** The
  Wellspring fronts quests + Chronicle, the Long Caravan fronts the Trader,
  the Forge-Hive fronts crafting, and so on (§4). V1 is signposts, a Capital
  card and map presence; new economy (rotating market stock, recruit board)
  is a later slice (Q8).
- **Generator is pure and shared** (`shared/`, `createRng`, substream per
  facet), with curated overrides winning over generated output, a blocklist,
  and golden-vector unit tests as the pass bar (§6). Identity is permanent;
  only seasonal dressing re-rolls (Q5).
- **Collisions with what is already on `main`** (decided, Q2–Q4): 7 of the
  11 Capitals already exist as map **landmarks** under different fantasy
  names (layered "Place — Institution, Role" naming), 4 are not landmarks
  and get hand-picked tiles, and the roster has **no Swamp Capital** — a
  deliberate brand-policy choice for the news biome, revisited after
  launch (§1).

## 1. What exists today (grounded in `main` @ `f00fd19`)

- **24 landmarks** (`LANDMARKS` in `shared/src/worldmap.ts`): 4 per biome,
  hand-picked tile positions, fantasy names, grand lair art
  (`extension/src/hub/atlas/lairs/landmarks.ts`, `composeLandmark(domain,
  biome, tribe)` seeded by domain), label priority and road anchors. A
  landmark's den key is its curated domain.
- **1,084 curated sites** (`data/domains.json`, ~175–203 per biome) whose den
  key *is* the plain registrable domain (`shared/src/den-key.ts`); every
  other site is a wild den keyed by secret-pepper HMAC, computed by the
  Worker from a domain sent only on a player action and never logged or
  stored (ADR-0043). There is **no alias folding today**: `twitter.com` and
  `x.com` are separate curated dens, as are `amazon.com` and `amazon.co.uk`
  (both in `domains.json`, both bazaar).
- **Featured sites** (`data/featured-sites.json`, ADR-0225): 12 curated sites
  per biome, one picked per biome per day for spawn bonuses. All 11
  Capitals are in this list; the two systems must not fight over
  "today's special site" copy, and a Capital's seasonal dressing must not
  read as a second daily-featured bonus.
- **Civic systems already live** that titans.md §3.7 would otherwise invent:
  quests (`shared/src/quests.ts`, `server/src/quests.ts`), the Chronicle
  (`shared/src/chronicle.ts`, `GET /chronicle`), the Trader with a 10%
  curated-Bazaar-landmark discount (`shared/src/trader.ts`,
  `isBazaarLandmark`), crafting/materials, clans with templated naming, den
  battle replays, and seasons (`shared/src/seasons.ts`: 4-week seasons from
  the 2027-01-04 anchor, `seasonAt(nowMs)` gives the season number — the
  natural `seasonSeed` source).
- **RNG**: `createRng(seed: string)` in `shared/src/rng.ts` (mulberry32 +
  full-avalanche string hash, ADR-0038). Same seed, same sequence, client
  and server. The generator needs no new RNG.

### The roster collision

titans.md's proposed Capitals against today's landmarks (Hagglers' Ring dropped by Q8):

| Proposed Capital (titans.md) | Biome | Landmark today | Same place, two names? |
|---|---|---|---|
| The Wellspring (google.com) | Caverns | — not a landmark | no fixed map spot yet |
| The Canopy Stage (youtube.com) | Jungle | Canopy Throne | yes |
| The Cairn Library (wikipedia.org) | Highlands | Lorepeak | yes |
| The Thousand Burrows (reddit.com) | Reef | Thousand Shoals | yes |
| The Long Caravan (amazon.com + aliases) | Bazaar | Grand Souk | yes |
| The Provision Hall (walmart.com) | Bazaar | — not a landmark | no fixed map spot yet |
| ~~Hagglers' Ring (ebay.com)~~ — dropped, Q8 | Bazaar | Haggler's Rest | stays an ordinary landmark den until player trading exists |
| The Glass Orchard (apple.com) | Caverns | — not a landmark | no fixed map spot yet |
| The Forge-Hive (github.com) | Caverns | Forkdeep | yes |
| The Old Commons (facebook.com) | Reef | — not a landmark | no fixed map spot yet |
| The Murmuration Spire (x.com) | Reef | Chatter Key | yes |
| The Lantern Theatre (netflix.com) | Jungle | Duskvine | yes |

Biome spread of the approved 11 is Caverns 3, Reef 3, Bazaar 2, Jungle 2,
Highlands 1, **Swamp 0** — while landmarks are an even 4 per biome. Swamp
(the news biome: cnn.com, bbc.co.uk, nytimes.com, theguardian.com are its
landmarks) is **deliberately Capital-free as a brand-policy choice**: a
civic role on a news site invites portrayal risk (Q2, decided). Revisit
after launch.

## 2. The Capital record and roster selection

Selection is **curated and editorial**: a human picks mega-sites whose
*function in players' lives* maps to a civic job (search → quest board,
video → stage, encyclopedia → library). It is never computed from visit
counts, player data or traffic measurement — we collect none of that
(ADR-0043), and a roster derived from it would be a browsing-data product.
Roster changes are data changes, reviewable in a PR, removable within 24 h
via the override channel (§3.4, brand-policy rule 9).

Proposed record shape (data, not code — `data/capitals.json`, bundled, with
the shared types beside the generator):

```jsonc
{
  "capitalId": "wellspring",        // opaque, stable, the only key ever sent/stored
  "role": "quest-board",            // closed enum, §4
  "biome": "caverns",               // must match domains.json for the site
  "sites": ["google.com"],          // bundled plain-text labels + on-device match only
  "landmark": "google.com",         // existing LANDMARKS entry, or a new hand-picked tile
  "name": "The Wellspring",         // curated; generator only fills gaps
  "overrides": { "avoidRamps": [], "seasonalVariant": null }
}
```

Rules proposed for the roster itself:

- Every Capital's site must already be **curated** in `data/domains.json`
  with the same biome (all 11 above already are — checked). A Capital is
  never a wild site, so no Capital path ever needs the ADR-0043
  DNS-verification flow.
- One role per Capital, roles unique across the roster (two quest boards
  would split the "where do I go for X" answer a new player learns).
- Aliases (`amazon.co.uk`, `twitter.com`, …) are listed in `sites` for
  on-device matching and labelling only. **Alias dens are not merged**:
  `amazon.co.uk` keeps its own den, guards and map spot; being "at" the
  Long Caravan is a Capital-layer fact, not a den-layer merge. Merging dens
  would move held dens and break guard/battle history for a naming nicety
  (Q4).
- The 4 non-landmark Capitals need hand-picked tiles on their biome
  continent (same process as `LANDMARKS`: dry land, road anchor, label
  room) (Q4, decided). Map positions are never generated from the domain — `placeDen` already does
  that for ordinary curated dens, and a Capital must sit somewhere a human
  chose, at a spot that does not move when data changes.

## 3. Privacy: the site-key mechanism (ADR-0043)

This is the part to get exactly right, so it is spelled out as a mechanism,
not a promise. Three candidate mechanisms were considered (A decided, Q1):

- **A. Opaque `capitalId` everywhere (decided, Q1).** Domains exist only in
  the bundled roster as plain-text place labels (brand-policy rule 1) and
  as the on-device match table. Everything downstream — generator seed,
  server rows, logs, snapshot, analytics-shaped counters — names the
  `capitalId`. A per-player row can say "bought from the Long Caravan on
  Tuesday"; it cannot say where the player was browsing, because Capital
  services are usable from anywhere (§4) and the id names a *chosen
  destination in the game*, not a visited site.
- **B. Domain as the key (status quo for curated dens).** Works today for
  dens because a curated den key is public game data, but it puts a domain
  string into every new Capital row, log line and seed, and makes rename /
  removal (rule 9) a data migration instead of a config flip. It also
  invites the next feature to treat "player acted at google.com" as
  presence data. Rejected for new surface area.
- **C. Hashed site key (wild-den style).** Pointless here: the roster is
  public and tiny, so any hash is dictionary-reversible, and it would make
  the map, labels and support conversations opaque for no privacy gain.
  Rejected.

### 3.1 On-device matching

`classifySite` already resolves the active tab to a registrable domain and
biome on-device. Capital matching is one more bundled lookup:
`domain → capitalId | null` over the roster's `sites` lists. **Nothing is
sent on tab change** (titans.md §6, brand-policy rule 7). The side panel
may show the Capital card for the current tab because the device already
knows; that knowledge does not leave the device. No favicons, no content
scripts, no host permissions, no page fetches (rules 7–8) — unchanged.

### 3.2 What the server ever sees

- Capital actions (buy, claim, post, witness) send `{ capitalId, …ids }`
  only. The Worker validates `capitalId` against its own copy of the roster
  (bundled data or snapshot overrides) and never accepts a domain for a
  Capital operation — a request carrying one is a client bug, refused, not
  logged with the value.
- Because services are usable from any site, a Capital action carries **no
  browsing signal**: it does not imply the player is on, or has ever
  visited, the Capital's site. This is the load-bearing property; any
  future presence-gated feature (the Witness stamp, titans.md §3.2) breaks
  it for that feature and must be designed separately: tap-to-claim only,
  stores `(player, capitalId, date)` and nothing else, capped and cosmetic
  (Q7: no presence mechanics in v1).
- Generator seeds, market-stock seeds and festival seeds derive from
  `capitalId` + season/week (§6), so no seed in any log or row can be
  reversed into a domain. This deliberately differs from titans.md §4,
  which seeds the Titan generator from the canonical domain as `siteKey`;
  for Capitals the `capitalId` *is* the site key (Q1). If the Titan
  generator later wants the same property, it can seed from `capitalId`
  too — one identity, two facets.

### 3.3 Labels and brand safety

The site name appears only as a plain-text place label in the normal UI
font ("The Wellspring · google.com"), never as logo, favicon, brand colour,
typeface or mascot (rules 1–2). Capital names, lore and art are fictional
and original, never built from the domain's letters (rule 10, titans.md
§4). The standing disclaimer (rule 4) ships with the first Capital surface:
"Wildweb is not affiliated with, endorsed or sponsored by any website
shown. Site names identify locations only." No Capital copy prompts the
player to visit or act on the real site (rule 6); presence is flavour and,
not at all in v1 (Q7).

### 3.4 Rename / remove within 24 h

Brand-policy rule 9 requires renaming or removing any site's Capital
server-side within 24 hours, no extension release. Proposed channel: a
`world.overrides` block in the existing den snapshot (titans.md §4),
keyed by `capitalId`, supporting `hide`, `rename`, `role` swap and
`avoidRamps`. The bundled roster is the fallback when the snapshot is
stale or absent; a hidden Capital disappears from map, card and services
but its id stays reserved forever (never recycled onto another site, so old
rows and titles keep meaning what they meant). This channel is built in
C3, day one (Q9, decided), because retrofitting a kill switch after launch
is exactly when it is needed fastest.

## 4. Civic roles: front doors, not new islands

Each role is a **front door onto a system that already exists**, so the
permanent layer integrates instead of duplicating (cohesion bar). "Usable
from anywhere" is the default for every service (titans.md §3.7): being on
the site changes the art and the card, not access — which is also what
keeps §3.2's no-browsing-signal property true, and what stops the
empty-town failure mode at ~100 players (titans.md concept D's stated
risk): a Capital is a place on the map and a named door in the UI, not a
room that must be occupied to function.

| Role (enum) | Capital | Fronts today | New in v1 | Later (needs its own design) |
|---|---|---|---|---|
| `quest-board` | The Wellspring | quests + Chronicle | Capital card listing today's quests, latest Chronicle lines | holder-tribe reroll (T4 perk) |
| `stage` | The Canopy Stage | battle replays | replay theatre entry, festival banner slot | weekend festival spawn theme |
| `library` | The Cairn Library | dex / lore | lore pages entry, sanctuary copy (no PvP den) | mentor matching |
| `recruit-board` | The Thousand Burrows | clans | clan directory entry | templated LFG posts (72 h, no free text) |
| `grand-bazaar` | The Long Caravan | Trader (+ existing Bazaar-landmark 10% discount) | themed Trader entry | rotating stock `hash(week, capitalId)`, weekly limits, Wandering Peddler |
| `provision-hall` | The Provision Hall | materials / forage | materials entry | bulk material stock |
| `dye-works` | The Glass Orchard | cosmetics / Trader titles | cosmetics entry | dye stock |
| `forge` | The Forge-Hive | crafting / recipes | recipes entry | holder craft discount (T4 perk) |
| `commons` | The Old Commons | tribes | tribe standings / rally entry | rally pings (2/day holder perk) |
| `crier` | The Murmuration Spire | Chronicle / world pulse | news ticker entry | — |
| `night-market` | The Lantern Theatre | Trader | night-flavoured entry | stock that opens at server night |

Notes for Hark:

- **Hagglers' Ring is dropped, not dormant (Q8, decided).** titans.md
  hedged it ("once trading ships"); Hark ruled no dormant dead end
  (cohesion 5.2), so the roster is 11 Capitals and ebay.com stays the
  ordinary Haggler's Rest landmark den until player trading exists. No
  `trading-post` role ships in v1.
- **Perks and Besieged are event-layer, not permanent-layer.** Holder
  perks, Citadel Contest and "service closed for the weekend" (titans.md
  §3.6) depend on T4. The permanent layer should not pre-build perk hooks
  beyond keeping `role` as data so a perk can attach later (Q10: no holder storage now).
- **No new currency.** Markets spend Shells, sunk through crafting as
  today (titans.md §3.7). Any rotating stock is a Shell sink with weekly
  per-item limits; nothing on a market is power that cannot be earned
  elsewhere, and real money stays cosmetics-only.

## 5. Map presentation and the Capital card

- **Reuse the landmark layer.** The 7 landmark Capitals keep their tile,
  roads and grand lair; Capital-hood is an added layer (role banner/icon,
  label treatment, card), not a second building on the same tile. The 4
  new Capitals get landmark-grade treatment at their hand-picked tiles
  (Q4) so all 11 read at the same rank.
- **Name reconciliation (Q3, decided: layered).** Options considered: (a) landmark name wins, Capital
  name dropped ("Grand Souk" is the place, role shown as subtitle);
  (b) Capital name replaces landmark name everywhere (map labels, search,
  Chronicle history all rename); (c) both, layered — place name primary,
  institution as subtitle ("Grand Souk — The Long Caravan, Grand Bazaar").
  Decided: (c) for the 7 existing landmarks, since players may
  already know "Forkdeep", and the institution name is what titans.md's
  lore, perks and Chronicle lines want to reference; single name for the 4
  new Capitals, where there is nothing to preserve.
- **Zoom behaviour.** World: Capital icon + name at landmark label
  priority (never below ordinary dens in the collision order). Region:
  role icon joins the label. Close: grand lair + role banner + holder
  tribe banner when T4 exists. Labels follow the existing greedy
  collision rules (`labels.ts`); a Capital label that cannot fit is a bug
  to fix by priority, not by shrinking text.
- **Fog.** Landmark markers are drawn regardless of fog today (the fog is
  a terrain paint layer; markers sit above it), while search only reveals
  a typed long-tail site where the player has explored. Capitals are
  public civic places every player is told about in onboarding copy;
  decided (Q6): keep the landmark behaviour — Capital markers and labels
  always visible, terrain around them still fogs normally.
- **Capital card.** Tapping a Capital (map or side panel when on its site)
  opens a card: fictional name, plain-text site label, role in one plain
  sentence, the service entry (§4), generated lore line, disclaimer in the
  footer. It is distinct from the den card — a Capital tile may also be a
  held den, and the card must not conflate "who holds this den" with "who
  holds the Capital" (the latter does not exist until T4; v1 shows no
  holder at all rather than implying the den holder is it).
- **States, later.** Festival, Besieged, Titan-host and holder-banner
  overlays are event-layer states; v1 renders only the permanent state,
  but the marker design should leave a badge slot so T1/T4 do not force a
  redraw. Reduced motion is respected for any animated banner/glow.

### Screenshot plan (for the first code slice, not this PR)

Per the standing rule, screenshots go in the PR under `docs/shots/pr-<n>/`,
from the real built extension (`extension/shots/capture.ts` views, demo
API seeding a Capital state):

1. Hub map World view (1366×768) — all 11 Capital markers among landmarks.
2. Region view centred on one Capital per biome type present, and Close
   view on one landmark Capital + one new Capital (grand lair, banner,
   label, neighbouring dens for scale).
3. Capital card in the side panel at 360 px DPR1 and 400 px DPR2, plus
   Hub 1366×768; before = same views on `origin/main`.
4. A contact sheet of all 11 generated Capital identities (name, banner,
   palette, lore) at 8× from the preview script (§6), judged against
   `docs/art-reference/good-*`.
5. Fresh-profile shot proving a new player can find the Wellspring quest
   board from spawn, and a reduced-motion static shot if anything animates.

This design PR itself ships no UI, so it carries no screenshots; the plan
above is the pass bar the code PR will be judged against (board task #12:
"screenshots of a Capital on the map").

## 6. Deterministic generator spec

Pure, shared, no I/O, no `Date`, no `Math.random`, no locale. Same inputs →
byte-identical output on client, Worker and in tests, forever, per
`generatorVersion`.

**Proposed signature** (types only; implementation is the first code slice
after approval):

```ts
generateCapital(input: {
  capitalId: string;          // opaque id, never a domain
  biome: BiomeId;
  role: CapitalRole;
  seasonNumber: number;       // from seasonAt(); the season seed
  generatorVersion: number;   // part of every seed string
  overrides?: CapitalOverrides; // curated name/parts/palette/lore, avoidRamps
}): CapitalIdentity
```

**Seed discipline.** One substream per facet, so adding a facet never
re-rolls the others:

```
capital:v<version>:<capitalId>:identity          → permanent facets
capital:v<version>:<capitalId>:s<season>:dressing → seasonal facets
capital:v<version>:<capitalId>:w<week>:stock      → market rotation (later)
```

Each substream is `createRng(seedString)` consumed in a fixed, documented
order. Facets:

- **Permanent (identity substream, or curated override):** display name if
  not curated (grammar below), landmark variant parts (plinth / hall /
  roof / tower / banner from the biome kit, titans.md §4), palette ramp
  from the reviewed biome set minus `avoidRamps`, banner sigil, one lore
  line. For the 11 curated Capitals most of this is override, and the
  generator is the fallback that makes a 12th Capital cheap and the
  long-tail guardian reuse (titans.md §4) possible.
- **Seasonal (dressing substream):** festival theme, banner trim colour,
  lore variant, market stock seed. Re-rolls every 4-week season; the
  Capital itself does not move, rename or change role (Q5). This is
  deliberately narrower than titans.md §4's full Titan re-roll: a civic
  institution that changes its name every month is not an institution.
  The Titan facet, when T2 builds it, can re-roll on its own substream
  (`capital:…:s<season>:titan`) without touching Capital identity (Q11).
- **Name grammar** (only where no curated name): `Name := "The " Epithet
  " " Form` from per-biome × role banks (titans.md §4 sizes: ~60 epithets,
  ~30 forms), **never built from the domain's letters**, filtered against
  the blocklist (brand tokens of top domains, slurs, negative words —
  corrupt, greedy, spy, fake, all-seeing). A generated name that collides
  with an existing landmark/place name is re-drawn from the same substream
  (deterministic retry, bounded, then curated fallback).
- **Lore:** 1–2 templated sentences from biome × role slot banks, positive
  or neutral tone; the Capital is a place creatures built, never the
  company (brand-policy rule 5). No lore template may mention the real
  site's business, users or behaviour.
- **Art:** parts come from the existing lair/landmark kit and biome ramps
  only — no brand colours anywhere, `avoidRamps` for a site whose brand hue
  happens to match a ramp. No new atlas budget is proposed for v1; if
  Capital-specific parts are wanted, they go through the existing atlas
  pipeline and first-paint caps like everything else.
- **Overrides win, always:** curated name/parts/palette/lore in
  `data/capitals.json` beat generated output facet-by-facet; snapshot
  overrides (§3.4) beat bundled data for hide/rename/role. An override
  never changes the seed, so removing it restores the generated identity
  exactly.
- **Preview:** a `pnpm capitals:preview <season>` script (titans.md §4's
  `titans:preview`, Capital half) renders the 11-identity contact sheet
  for approval before a season or roster change goes live.

**Unit-test pass bar** (board task #12: "pure generator unit tests"):

1. Determinism: golden vectors for all 11 Capitals × 2 seasons × current
   version; same input twice → deep-equal output.
2. Distinctness: no two Capitals share (name, banner sigil, palette) in
   the same season; seasonal dressing actually changes across seasons
   while identity facets do not.
3. Privacy: generator input/output contains no domain string for any
   roster entry (assert against every `sites` value and its substrings);
   generated names share no ≥4-letter substring with their site's domain
   label.
4. Blocklist: fuzz 10k synthetic capitalIds × seasons; no generated name
   or lore line contains a blocklisted token.
5. Overrides: each facet override wins; removing it restores the golden
   generated value; `avoidRamps` is honoured; unknown `capitalId` /
   malformed override fails closed to a plain landmark identity, never
   throws in render.
6. Alias equivalence: matching `amazon.co.uk` and `amazon.com` on-device
   resolves to the same `capitalId` and therefore the same identity.
7. Palette: every generated ramp is in the reviewed biome set.

## 7. Approved build slices (not in this PR; Hark cutting C1–C3 as board tasks)

1. **C1 — data + generator.** `data/capitals.json`, shared types +
   `generateCapital`, blocklist/banks, preview script, unit tests above.
   No UI, no endpoint, no migration.
2. **C2 — map presence.** Hand-picked landmark tiles for the 4 new
   Capitals (Q4), Capital marker/label layer, always-visible markers (Q6),
   screenshots per
   §5. Needs graphics review like all map art.
3. **C3 — Capital card + front doors.** Side-panel/Hub card, service
   entries into quests/Chronicle/Trader/crafting/clans/dex, disclaimer
   footer, on-device tab matching, and snapshot `world.overrides` day one
   (Q9). Front doors only; no presence mechanics (Q7), no holder (Q10).
4. **C4 — markets & boards (titans.md T5).** Rotating stock, weekly
   limits, Wandering Peddler, templated recruit/LFG board, festival
   themes. Economy numbers need their own sign-off; none are proposed
   here.
5. Event layer (T1/T3/T4) stays separate and builds on `capitalId` +
   `role` as data; nothing in C1–C3 may assume a holder, a Titan or a
   Besieged state exists.

## 8. Risks

- **Brand portrayal** is the standing risk (policy doc §1): mitigated by
  fictional names/art, plain-text labels, positive lore, disclaimer, and
  the 24 h rename/remove channel. The Swamp/news question (Q2) and any
  future roster addition re-open it per site.
- **Empty-town feel** (concept D): mitigated by usable-from-anywhere
  services and front-door integration; a Capital with a dormant service
  would be the sharpest version of this risk, which is why Hagglers' Ring
  was dropped rather than shipped dormant (Q8).
- **Duplicating live systems**: quests, Chronicle, Trader, clans and
  featured sites already cover much of §3.7; every Capital surface must
  name the system it fronts or it does not ship.
- **Name/place churn**: renaming landmarks (Q3 option b) invalidates
  player knowledge, search habits and Chronicle history; layered naming
  avoids it.
- **Presence creep**: each future "be there" feature erodes §3.2. The
  Witness stamp is the test case; it must stay tap-to-claim, capped,
  cosmetic, and stored as `(capitalId, date)` only.
- **Economy inflation** (concept E): rotating stock is a Shell sink with
  weekly limits, never a faucet; C4 needs its own numbers review.

## 9. Questions for Hark — decided (PR #314, ADR-0701)

All twelve were decided as recorded in Decisions above; the original
options/recommendations are kept below, with the outcome noted where it
differs from the recommendation (Q8) or assigns a number (Q12).

**Q1. Site-key mechanism.** (a) Opaque `capitalId` as seed/key everywhere,
domains only in the bundled roster for on-device matching + plain-text
labels (§3, recommended); (b) titans.md §4 as written — seed from the
canonical domain; (c) domain as key like curated dens today.
*Recommendation: (a).* It is the only option where rename/remove is a
config flip, aliases are trivial, and no per-player row can be read as
browsing data. It also sets the pattern the Titan generator can reuse.

**Q2. Roster.** (a) titans.md's 12 as-is (no Swamp Capital); (b) 12
rebalanced to 2 per biome, adding a Swamp Capital (which site, which
role?) and dropping one Caverns/Reef/Bazaar entry; (c) all 24 landmarks
become Capitals (roles repeat or 12 more roles invented); (d) start with
6, one per biome, grow later.
*Recommendation: (a) for v1, with the Swamp absence stated as a deliberate
brand-policy choice in the doc, revisited after launch.* (c) dilutes
"civic role" into "every landmark has a subtitle"; (d) delays the market
roles that make E real. If (b), the Swamp role must be portrayal-safe
(e.g. a chronicle/crier role — but that collides with the Murmuration
Spire).

**Q3. Names where a landmark already exists.** (a) Landmark name wins;
(b) Capital name replaces it; (c) layered "Place — Institution, Role"
(§5, recommended).
*Recommendation: (c).* No player knowledge is invalidated, titans.md's
names survive as the institution, and Chronicle/perk copy gets the name it
wants.

**Q4. The 4 non-landmark Capitals and aliases.** (a) Hand-pick landmark
tiles for google.com / walmart.com / apple.com / facebook.com, aliases
match on-device only, alias dens unmerged (recommended); (b) swap those 4
roles onto existing landmark sites; (c) merge alias dens into one den per
Capital.
*Recommendation: (a).* (b) loses the function→role mapping that justifies
the roster (search→quest board); (c) moves held dens for no player gain.
Tile picks need graphics/map review in C2.

**Q5. What re-rolls each season?** (a) Seasonal dressing only — identity,
name, role, tile permanent (§6, recommended); (b) full re-roll per
titans.md §4 with curated hero identities pinned; (c) nothing re-rolls.
*Recommendation: (a).* Capitals are institutions; Titans are the seasonal
re-roll. (c) wastes the season clock the game already runs on.

**Q6. Fog.** (a) Capital markers/labels always visible, as landmark
markers are today, terrain fogs normally (recommended); (b) Capitals
fog-gated until explored.
*Recommendation: (a).* Civic services a new player is told to use cannot
be hidden behind exploration.

**Q7. Presence / Witness stamp in v1?** (a) No presence mechanics in v1;
card flavour only when on the site (recommended); (b) ship the capped
cosmetic Witness stamp with C3, tap-to-claim, `(capitalId, date)` only.
*Recommendation: (a).* It is the one feature that creates per-player
presence data; it should ride with the Titan Hunt (where titans.md
motivates it), not the permanent layer.

**Q8. V1 role depth.** (a) Front doors only (§4 table, C1–C3), markets/
boards in C4 (recommended); (b) rotating Grand Bazaar stock in the first
code slice; (c) drop Hagglers' Ring from the roster until trading ships
vs. ship it visibly dormant.
*Recommendation was (a) with dormant-but-honest Hagglers' Ring; Hark
decided (a) amended — drop Hagglers' Ring to 11 Capitals until trading
exists (no dormant dead end, cohesion 5.2).*

**Q9. Override channel timing.** (a) Snapshot `world.overrides`
(hide/rename/role/avoidRamps) in C3, day one (recommended); (b) bundled
data only, overrides when first needed.
*Recommendation: (a).* Brand-policy rule 9 is a 24-hour promise; it should
be true from the first Capital a player can see.

**Q10. Holder/perk/Besieged hooks.** (a) None in the permanent layer;
`role` stays data for T4 to attach to, v1 card shows no holder
(recommended); (b) pre-build `capital_control` storage now.
*Recommendation: (a).* No storage for a contest that has not been
designed to build yet; the den holder must not be mistaken for a Capital
holder meanwhile.

**Q11. Generator scope.** (a) Capital identity only; Titan facet gets its
own substream when T2 is approved (recommended); (b) build the shared
Capital+Titan generator in C1 per titans.md §4.
*Recommendation: (a).* Board task #12 is the permanent layer; generating
Titan names/art now would pre-empt the T1/T2 design check and the
world-boss reconciliation already flagged in ADR-0572.

**Q12. ADR number.** The KAI block 0566–0573 is exhausted: 0566–0572 are
on `main`, 0573 is claimed by the unmerged world-boss v1 branch.
*Decided: ADR-0701 from the KAI extension block (0700 is clan wars); this
PR records it in `docs/DECISIONS.md`.*
