# Clan wars v1: strongholds + weekly clan wars (design only)

Board task #3 (Hark). **Status: proposal for Hark's review — no code, no
migration, no economy numbers.** Build tasks are cut only after Hark rules on
the open questions at the end. This doc designs clans phase 4
(`docs/design/clans.md`) on top of what is already live, and folds in the
Citadel Contest from `docs/design/titans.md` §3.6 so the two designs agree
instead of scoring the same week twice.

## What this builds on (already decided / live)

- **Clans v0 (ADR-0119, migration 0028):** clans live inside one tribe;
  warbands of 12; ranks with caps; 5,000 soft cap; aggregate counters;
  paginated rosters; summary never returns the full roster. Anti-abuse as
  shipped: account 3+ days old to found/join, 24 h cooldown after leaving,
  contributions count only after 24 h in the clan, per-member daily
  contribution cap (20), claim uniqueness per player per week (ADR-0184).
- **Size brackets as shipped** (`shared/src/clans.ts` `CLAN_SIZE_BRACKETS`,
  by member count): small 1–30, medium 31–100, large 101–500, huge 501+.
  Weekly goals are log-scaled by active members; Heart clan credit already
  ranks per active member inside these brackets.
- **Warband goals (ADR-0180):** the small-crew weekly loop already exists;
  wars must not replace or double-pay it.
- **Clans phase 2 (unbuilt):** preset pings, clan den network — a banner on
  dens mostly guarded by clanmates, 3+ nearby banner dens = a stronghold
  (+10%, of what is still open) — and gifting. A reference implementation
  sits on unmerged `origin/feat/clans-v1-network` (ADR-0181/0182 there);
  its numbers are a proposal, not decisions (see `clans.md` open Q2).
- **Clans phase 4 (the seed for this doc):** "when ~6+ clans exist: clan
  wars / territory seasons (weekly score from den flips and hold time per
  member, diminishing repeat flips, same-tribe clans can't score off each
  other, truce windows)."
- **Titans / Citadel Contest (`titans.md` §3.1, §3.6, T4):** if the Titan
  falls, the freed Capital is a Citadel — a special den with 9 guard slots —
  contested Sat 17:00 → Mon 17:00 UTC in four 90-minute capture windows
  (Sat 19:00, Sun 03:00, Sun 11:00, Sun 19:00 UTC, covering EU/US/APAC
  evenings). A tribe scores 1 point per minute held; extra attackers beyond
  a full team don't speed capture; tribes under 25% active share score
  ×1.5. The winning tribe holds the Capital 7 days for a convenience/
  cosmetic civic perk. §3.6's clan-war line: "that week's war score adds
  per-head Titan contribution and Citadel minutes held, alongside den
  flips. Truce outside windows means nobody is farmed while offline."
- **Standing rules:** server-authoritative outcomes; KO-only, no
  perma-death, nothing is ever taken from a player; solo players keep a
  matching path and nothing gameplay-critical is clan-only; privacy
  ADR-0043 (below); free-tier scale (aggregate counters, hourly tick, no
  per-member fan-out).

## The shape in one paragraph

A **war week** runs on the same weekly clock as clan goals. Every clan is
in a **league table inside its size bracket** — no 1v1 pairing in v1, so a
war works with as few as ~6 clans and never waits on matchmaking. Clans
score **per head** (points divided by active members) from three capped
sources: **den flips and hold time** against other tribes, **strongholds**
held, and — in Titan weeks — **Citadel minutes** and per-head Titan
contribution. Scoring actions only count inside **war windows**; outside
them there is a **truce** (dens still flip and pay normally, they just
don't score), so nobody is farmed while asleep and no clan has to defend
at 4 a.m. Defenders are never required to be online: guard squads fight as
saved async teams under the existing den-challenge/KO rules. Rewards are
participation-first and cosmetic/convenience only (amounts are Hark's
economy call, deliberately not invented here).

## Strongholds

A stronghold is the territory unit wars are fought over. It reuses the
phase-2 den network rather than inventing a second map object:

- **Banner den:** a den whose active guards are mostly one clan's members.
  (The branch proposal is strict majority of active guards; Hark to confirm
  — `clans.md` open Q2. "Active" needs the same 7-day activity definition
  clans v0 already uses, so a stale guard post can't hold a banner.)
- **Stronghold:** 3+ banner dens of the same clan in a 3×3 cell
  neighbourhood (branch proposal, same caveat). One stronghold per
  neighbourhood; overlapping claims resolve to the clan with more banner
  dens, ties to the earlier holder (no flip-flopping on a tie).
- **What it gives:** the phase-2 "+10%" is undecided — candidates are den
  yield for its guards, war hold-points, or both. This doc takes no
  position on the number or the sink; it only requires that whatever it is,
  it is **capped, convenience-level, and never power a solo player can't
  match elsewhere** (clans.md solo rule). Open question 3.
- **Losing one:** a stronghold falls when the clan drops below 3 banner
  dens in the neighbourhood — by rivals flipping dens, guards going
  inactive, or members leaving. There is no separate "attack the
  stronghold" action in v1; you take territory by taking dens, with the
  existing challenge flow. That keeps one combat verb in the game.
- **Decay, not permanence:** banner/stronghold state is recomputed by the
  existing hourly tick from current guards, never stored as a permanent
  claim. A clan that stops showing up quietly stops holding territory;
  nothing needs to be "destroyed" and nobody logs in to find losses.
- **Visibility:** the map may show a stronghold as a banner/count on its
  dens (`dens.map_clan` already exists, migration 0041). Counts and clan
  names only — never which members guard which site, and never a site
  domain or URL (ADR-0043). A wild den's clan presence stays a count, per
  clans.md. Banner art itself is Hark's (`banner_seed` is served but
  unrendered today).

## The war week

### Eligibility and brackets

- Wars switch on when ~6+ clans exist (phase-4 trigger). Below that, the
  table simply doesn't run; clan/warband goals are the weekly loop.
- A clan's bracket for the week is its **shipped size bracket**
  (small/medium/large/huge) taken from member count at week start and
  **frozen for the week**, so recruiting or shedding members mid-week
  can't move a clan into an easier table. (Titans §3.5 proposed finer
  board brackets — 5–15/16–30/31–50 — for Titan boards; running two
  bracket systems is confusing, so this doc proposes the shipped brackets
  everywhere and flags it as open question 5.)
- **Per-head denominator:** active members (7-day activity, as v0 defines
  it), also frozen at week start, minimum 1. Freezing both numbers is the
  anti-gaming core: a clan can't dilute its denominator with fresh alts
  (they also fail the 3-day account age + 24 h-in-clan rules), and can't
  inflate its rate by kicking inactive members mid-week.
- Members who join mid-week play and earn personal rewards immediately,
  but their war points count only once they pass the existing 24 h-in-clan
  delay — and they don't change the frozen denominator until next week.
  Leaving mid-week keeps the clan's already-earned points (no griefing by
  departure) and the leaver keeps personal rewards already claimed
  (per-player-per-week claim uniqueness, ADR-0184, already prevents
  double-claiming by clan-hopping).

### Scoring (per head, capped, diminishing)

War score for the week = (flip points + hold points + stronghold points +
Citadel/Titan points) ÷ frozen active members. Every component is capped
per member per day before it reaches the clan total, reusing the v0
principle (daily cap 20 on goal contribution; the war cap value is a
tuning number for Hark, open question 4). Caps are the fairness primitive:
a clan wins by more members showing up, not by one account grinding or a
bot farm (the r/place / Clash of Clans lesson in `titans.md` §2).

1. **Den flips:** flipping a den held by **another tribe** scores.
   Same-tribe clans can't score off each other (phase-4 rule) — clans
   inside a tribe compete on the table by what they take from the other
   two tribes, never by farming each other. **Diminishing repeat flips:**
   the same den flipped again in the same week scores less each time
   (e.g. full, half, quarter, then zero — exact curve is tuning), and a
   den flipped back and forth between two clans stops scoring for both,
   which kills flip-trading.
2. **Hold time:** dens and strongholds held through a war window score
   per minute held, integrated over the window — not "who held it at the
   final second". This is the anti-sniping rule: a last-minute flip earns
   almost nothing, and holding quietly all window beats one dramatic grab.
   Hold points per den are capped per window so one den can't carry a
   week.
3. **Strongholds:** holding a stronghold through a window scores more
   than the same dens held separately (that's the point of clustering),
   but sub-linearly — the bonus is for the cluster, not per extra den —
   so mega-clans can't win by paving the map. Exact weights are tuning
   (open question 4); the shape (capped, sub-linear, per-head) is the
   design commitment.
4. **Citadel + Titan (Titan weeks only):** per `titans.md` §3.6, the
   clan's per-head Titan contribution and its members' Citadel guard
   minutes during capture windows add to the same war score. Citadel
   points themselves stay **tribe** points (1/minute, underdog ×1.5) —
   the clan layer reads the same minutes per head, it does not create a
   second contest over the Capital. In a Besieged week (Titan survived)
   there is no Citadel, and the war week simply scores on flips/holds/
   strongholds alone; nobody is punished for the Titan outcome.

Weights between the four components are deliberately **not fixed here**:
they decide whether wars are mostly about territory or mostly about the
Titan, which is a lead-design call (open question 4). The constraints this
doc does fix: no single component may exceed the others combined (no
one-verb week), every component is per-head and daily-capped, and a clan
that only does one thing respectably still places mid-table.

### Windows and truce (offline-safe)

- **War windows** are the only times flips/holds score. Proposal: reuse
  the Citadel rhythm — four 90-minute windows across the weekend
  (Sat 19:00, Sun 03:00, Sun 11:00, Sun 19:00 UTC) — plus, if Hark wants
  weekday presence, one weekday evening window per region band. One
  shared timetable for Citadel and wars means players learn one clock,
  and the existing alarm/notification budget in `titans.md` §3.2 covers
  both. Window count/times are open question 2.
- **Truce outside windows:** dens flip, yield, and pay exactly as today;
  they just don't score war points, and stronghold state doesn't change
  hands for scoring purposes. Nobody has to be online to defend, and
  nobody wakes up to a farmed map.
- **Async defence:** challenges inside a window fight the den's saved
  guard squads under existing battle/KO rules (KO = recovery at home,
  nothing lost). Defenders need not be present; attackers beyond a full
  team don't speed anything up (Citadel rule, applied to war flips too).
  A clan's strength in a window is the guards it posted beforehand plus
  members who show up — preparation counts, presence helps, absence
  doesn't destroy.
- **No offline punishment:** losing territory loses only future hold
  points and the stronghold bonus. Creatures, Shells, eggs, and personal
  progress are never taken (standing KO-only / nothing-taken rules).

### Standings, seasons, rewards

- **Table:** per bracket, ranked by per-head score; ties share the place.
  Show each clan its own score breakdown by component (so a clan can see
  *why* it placed) and the bracket table as clan names + scores only.
- **Territory seasons:** phase 4 says "territory seasons". Proposal: a
  season is 4 war weeks (matching the Titan season re-roll in
  `titans.md` §4), season standing is the sum of weekly bracket places,
  and stronghold/banner state carries within a season but resets between
  seasons so no clan owns the map forever. Season length/reset is open
  question 6.
- **Rewards:** participation-first, cosmetic/convenience only — e.g.
  banner pieces, titles, a week flying the bracket winner's banner on a
  Capital/landmark tile (already the Titan-board prize shape), clan-hall
  decoration when the hall exists. Losing clans that showed up still earn
  something (Clash of Clans loser-bonus lesson). **No amounts, currencies,
  or perk values are proposed here** — that is Hark's economy call, and
  nothing gameplay-critical may be war-only (solo rule). Open question 7.
- **Personal layer:** each member sees their own war contribution and
  earns personal participation credit on the same actions, so a member of
  a losing clan — or a solo player flipping dens in a window — is never
  shut out (GW2 personal-loot model, `titans.md` §3.5). Solo players don't
  score for a clan, but their flips still count for themselves and their
  tribe's Citadel minutes.

## Privacy (ADR-0043)

- War/stronghold payloads carry clan ids/names, bracket, scores, counts,
  and curated landmark/Capital names only. **Never** a site domain, URL,
  or which sites a member browses; never a roster in a summary (v0 rule);
  wild-den clan presence is a count, never names.
- Pings/orders, if phase 2 lands first, point only at curated landmarks
  or the clan's own dens (clans.md rule) — a war order must never reveal
  where a clanmate is browsing.
- Den identity in war scoring is the server-side den key the game already
  stores; this design adds no new browsing-derived data and no new
  client-sent fields beyond ids of dens/clans the player already sees.

## Scale and implementation sketch (for later build tasks, not this PR)

Aggregate counters only, in the v0 shape: one row per clan per war week
(component totals), one row per member per week for the personal layer and
daily-cap enforcement (or reuse `clan_members` week/day counters if Hark
prefers), stronghold state derived in the hourly `clan_tick()` from
current guards rather than stored claims. Window boundaries and hold-time
integration are tick/server-time decisions — the client never decides
score, windows, or outcomes. Reads ride the existing clan summary shape
(bracket, rank, rate) plus a bracket table endpoint; no per-member
fan-out, no polling. Exact tables/endpoints belong to the build-task ADR
once Hark rules below; nothing here reserves a migration number.

Suggested build order once approved (each its own PR, Hark reviews):
**W1** pure shared scoring model (brackets, per-head, diminishing flips,
caps, window math) with red/green tests, no server change — the
ADR-0572 Titan-model pattern. **W2** stronghold read model (banner dens +
clusters from existing guards, tick-derived, map counts). **W3** war-week
ledger + bracket table endpoint + clan-card standings. **W4** Citadel/
Titan hooks when `titans.md` T4 lands. UI/art (banner, map label, war
card) stays Hark's, as with clans v0.

## Open questions for Hark (decide before build tasks are cut)

1. **Phase-2 dependency:** wars assume banner dens/strongholds. Revive
   `feat/clans-v1-network` (ADR-0181/0182) as that slice, or re-spec?
   (Same as `clans.md` open Q2 — this doc can't proceed past W1 without
   the answer.)
2. **Windows:** weekend-only four 90-minute windows shared with the
   Citadel, or add weekday windows? Any region band underserved?
3. **Stronghold bonus:** the phase-2 "+10%" — of what (yield, hold
   points, both), and is it still wanted at all if hold points already
   reward clustering?
4. **Scoring weights and caps:** relative weight of flips vs holds vs
   strongholds vs Citadel/Titan, the diminishing-flip curve, and the
   per-member daily war cap. (Shape proposed above; numbers yours.)
5. **Brackets:** shipped brackets (1–30/31–100/101–500/501+) for wars and
   Titan boards alike, superseding `titans.md` §3.5's 5–15/16–30/31–50?
   And is the frozen-at-week-start bracket/denominator rule right?
6. **Seasons:** 4-week territory season with reset between seasons, or
   continuous weeks with no season layer in v1?
7. **Rewards:** cosmetic/convenience set and amounts, loser/participation
   floor, and the solo player's matching path in a war week. No numbers
   invented here.
8. **Pairing later:** league table only in v1, or do you want named rival
   pairings (Clash-of-Clans style) once clan count supports matchmaking?
9. **ADR number:** KAI's reserved block 0566–0573 is exhausted (0566–0570
   KAI, 0571 taken by ORI's O7, 0572/0573 by the Titan/boss work), so the
   draft ADR below is unnumbered. Please allocate a number (or a new
   block) and it will move into `docs/DECISIONS.md` verbatim.

## Draft ADR (unnumbered — see open question 9)

> **ADR-XXXX — Clan wars v1 design: strongholds + weekly per-head clan
> wars (board task #3, design only)**
>
> Status: Proposed (2027-01-01). No code, no migration, no route, no
> economy numbers. Builds on ADR-0119 (clans v0), ADR-0180 (warband
> goals), ADR-0184 (per-player-per-week claims), `docs/design/clans.md`
> phase 4, and `docs/design/titans.md` §3.6 (Citadel Contest). Hark
> reviews this design before any build task is cut.
>
> Context: clans v0 shipped the co-op half (weekly/warband goals, Heart
> credit); the competitive half (phase 4: clan wars/territory seasons
> when ~6+ clans exist) and the phase-2 den network/strongholds are
> unbuilt, and `titans.md` separately promises a clan-war score fed by
> Titan contribution and Citadel minutes. Without one design, the two
> would score the same week under different brackets and clocks.
>
> Decision (proposed): weekly clan wars as a per-head league table inside
> the shipped size brackets (bracket and active-member denominator frozen
> at week start), scoring capped/diminishing den flips and hold time
> against other tribes only, strongholds (3+ banner dens in a 3×3
> neighbourhood, tick-derived, decaying) held through war windows, and —
> in Titan weeks — per-head Titan contribution plus Citadel guard minutes
> read from the tribe contest rather than a second contest. Scoring only
> inside shared war windows (Citadel rhythm proposed); truce outside
> them; async saved-squad defence under existing KO rules; nobody farmed
> offline and nothing ever taken. Rewards participation-first,
> cosmetic/convenience only, amounts reserved to Hark. Privacy ADR-0043:
> clan names/scores/counts and curated landmarks only, never domains,
> URLs, rosters, or member locations.
>
> Consequences: build is cut into W1–W4 slices (pure scoring model,
> stronghold read model, war-week ledger/table, Citadel hooks) only
> after Hark rules on the open questions in
> `docs/design/clan-wars.md`, including the phase-2 revive-or-re-spec
> call, window timetable, scoring weights/caps, bracket unification,
> seasons, and rewards. KAI's ADR block 0566–0573 is exhausted, so this
> ADR awaits a Hark-allocated number before entering DECISIONS.md.
