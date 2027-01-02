# Clan wars v1: strongholds + weekly clan wars (design only)

Board task #3 (Hark). **Status: decided — Hark reviewed PR #313 (LGTM) and
ruled on all nine open questions; those decisions are folded in below and
recorded as ADR-0700. Still design only: no code, no migration.** The
scoring weights are starting values: the board #15 economy sim must run
them before any build code. This doc designs clans phase 4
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
- **Clans phase 2 (unbuilt, route decided):** preset pings, clan den
  network — a banner on dens mostly guarded by clanmates, 3+ nearby banner
  dens = a stronghold — and gifting. Hark's call (PR #313): the first build
  slice revives the *ideas* of unmerged `origin/feat/clans-v1-network`
  (ADR-0181/0182 there), re-specced to this doc's banner rule (strict
  majority of active guards), on a fresh branch from main — not a wholesale
  revival of that branch. There is no separate "+10%" stronghold buff; a
  stronghold scores 1.5× hold points and that is the whole bonus.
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
score **per head** (points divided by active members) from capped sources:
**den flips and hold time** against other tribes (stronghold dens hold at
1.5×), and — in Titan weeks — **Citadel minutes** and per-head Titan
contribution. Scoring actions only count inside **war windows** (the four
weekend Citadel windows plus one Wednesday evening window, start times
rotating across UTC offsets week to week); outside them there is a
**truce** (dens still flip and pay normally, they just don't score), so
nobody is farmed while asleep and no clan has to defend at 4 a.m.
Defenders are never required to be online: guard squads fight as saved
async teams under the existing den-challenge/KO rules. Weeks run
continuously in v1 (no season layer until Seasons v1), the table is a
league table only (no named rivals until 6+ clans share a bracket), and
rewards are cosmetic only — no Shells.

## Strongholds

A stronghold is the territory unit wars are fought over. It reuses the
phase-2 den network rather than inventing a second map object:

- **Banner den:** a den whose active guards are mostly one clan's members
  — decided rule: **strict majority of active guards** (Hark, PR #313).
  "Active" uses the same 7-day activity definition clans v0 already uses,
  so a stale guard post can't hold a banner.
- **Stronghold:** 3+ banner dens of the same clan in a 3×3 cell
  neighbourhood. One stronghold per neighbourhood; overlapping claims resolve to the clan with more banner
  dens, ties to the earlier holder (no flip-flopping on a tie).
- **What it gives:** decided (Hark, PR #313): **no separate "+10%" buff.**
  A stronghold scores **1.5× hold points** in war windows; that is the
  whole bonus. No yield or power buff, so nothing a solo player can't
  match elsewhere (clans.md solo rule).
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
  can't move a clan into an easier table. Decided (Hark, PR #313): the
  shipped brackets are used for wars **and** Titan boards alike,
  superseding titans.md §3.5's finer board brackets (5–15/16–30/31–50);
  §3.5 carries a one-line supersede note.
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

War score for the week = (flip points + hold points + Citadel/Titan
points) ÷ frozen active members, with stronghold dens' hold points at
1.5×. Every component is capped per member per day before it reaches the
clan total. Caps are the fairness primitive: a clan wins by more members
showing up, not by one account grinding or a bot farm (the r/place /
Clash of Clans lesson in `titans.md` §2).

**Starting weights (Hark, PR #313 — the board #15 economy sim must run
these before any build code):**

| Component | Starting value |
|---|---|
| Den flip | 10 points, per-den-per-day curve **10/7/5/3/1** for successive flips of the same den in a day |
| Hold | **1 point per den-minute** held inside a war window |
| Stronghold | **1.5× hold points** for its dens; no separate buff |
| Titan/Citadel | per-head contribution scaled so it can be **at most 30% of a top week** |
| Per-member daily cap | **100** war points |

1. **Den flips:** flipping a den held by **another tribe** scores.
   Same-tribe clans can't score off each other (phase-4 rule) — clans
   inside a tribe compete on the table by what they take from the other
   two tribes, never by farming each other. **Diminishing repeat flips:**
   successive flips of the same den in a day score 10/7/5/3/1, and a den
   flipped back and forth between two clans stops being worth farming,
   which kills flip-trading.
2. **Hold time:** dens held through a war window score 1 point per
   den-minute, integrated over the window — not "who held it at the
   final second". This is the anti-sniping rule: a last-minute flip earns
   almost nothing, and holding quietly all window beats one dramatic grab.
3. **Strongholds:** a stronghold's dens hold at 1.5× (above). That is the
   whole stronghold bonus — clustering pays in hold points, nothing else,
   and the per-member daily cap keeps a mega-clan from winning by paving
   the map.
4. **Citadel + Titan (Titan weeks only):** per `titans.md` §3.6, the
   clan's per-head Titan contribution and its members' Citadel guard
   minutes during capture windows add to the same war score, scaled so
   this component can be at most 30% of a top week — wars stay mostly
   about territory. Citadel points themselves stay **tribe** points
   (1/minute, underdog ×1.5) — the clan layer reads the same minutes per
   head, it does not create a second contest over the Capital. In a
   Besieged week (Titan survived) there is no Citadel, and the war week
   simply scores on flips/holds alone; nobody is punished for the Titan
   outcome.

### Windows and truce (offline-safe)

- **War windows** are the only times flips/holds score. Decided (Hark,
  PR #313): the **four weekend 90-minute windows shared with the Citadel**
  (Sat 19:00, Sun 03:00, Sun 11:00, Sun 19:00 UTC as the base timetable)
  **plus one Wednesday evening window**. **Window start times rotate
  across UTC offsets week to week**, so no region band is always at 3 a.m.
  One shared timetable for Citadel and wars means players learn one clock,
  and the existing alarm/notification budget in `titans.md` §3.2 covers
  both.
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
- **Seasons:** decided (Hark, PR #313): **continuous weeks in v1** — no
  territory-season layer, no season reset. The season layer comes with
  Seasons v1 later. Banner/stronghold state still decays via the tick, so
  no clan owns the map forever.
- **Rewards:** decided (Hark, PR #313): **cosmetic only, no Shells** —
  **banner trim per bracket tier (gold/silver/bronze)** and a
  **participation title for 3+ active days in the week**, so losing clans
  that showed up still earn something (Clash of Clans loser-bonus lesson).
  Nothing gameplay-critical is war-only (solo rule).
- **Pairing:** decided: **league table only in v1**; revisit named rivals
  when **6+ clans share a bracket**.
- **Personal layer:** each member sees their own war contribution and
  earns personal participation credit on the same actions, so a member of
  a losing clan is never shut out (GW2 personal-loot model, `titans.md`
  §3.5). **Solo players score for their tribe on the Titan board**
  (decided, PR #313) — their flips still count for themselves and their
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
fan-out, no polling. Exact tables/endpoints belong to the build-task ADR;
nothing here reserves a migration number.

Build order (each its own PR, Hark reviews; the board #15 economy sim
runs the starting weights before code): first the phase-2 slice — fresh
branch from main reviving the ideas of `feat/clans-v1-network`
(ADR-0181/0182), re-specced to the strict-majority banner rule — then
**W1** pure shared scoring model (brackets, per-head, diminishing flips,
caps, window math) with red/green tests, no server change — the
ADR-0572 Titan-model pattern. **W2** stronghold read model (banner dens +
clusters from existing guards, tick-derived, map counts). **W3** war-week
ledger + bracket table endpoint + clan-card standings. **W4** Citadel/
Titan hooks when `titans.md` T4 lands. UI/art (banner, map label, war
card) stays Hark's, as with clans v0.

## Decisions (Hark, PR #313 review)

All nine open questions from the proposal draft were decided by Hark on
PR #313; the body above already reflects them. Recorded here so the
rulings are findable in one place, and as **ADR-0700** in
`docs/DECISIONS.md` (KAI extension block 0700–0709).

1. **Phase 2:** first build slice revives the ideas of
   `feat/clans-v1-network` (ADR-0181/0182), re-specced to this doc's
   banner rule (strict majority of active guards). Fresh branch from
   main, not a wholesale revival.
2. **Windows:** the four weekend 90-minute windows shared with the
   Citadel, plus one Wednesday evening window. Window start times rotate
   across UTC offsets week to week so no region band is always at 3 a.m.
3. **Stronghold bonus:** no separate +10% buff. A stronghold scores 1.5×
   hold points; that is the whole bonus.
4. **Weights (starting values, sim before build):** flip 10 points with a
   per-den-per-day curve 10/7/5/3/1; hold 1 point per den-minute;
   stronghold 1.5× hold; Titan/Citadel per-head contribution scaled so it
   can be at most 30% of a top week; per-member daily cap 100. Board #15
   economy sim must run these before code.
5. **Brackets:** shipped brackets (1–30/31–100/101–500/501+) for wars and
   Titan boards; titans.md §3.5 gets a one-line supersede note.
6. **Seasons:** continuous weeks in v1; the season layer comes with
   Seasons v1 later.
7. **Rewards:** cosmetic only, no Shells: banner trim per bracket tier
   (gold/silver/bronze), a participation title for 3+ active days in the
   week; solo players score for their tribe on the Titan board.
8. **Pairing:** league table only in v1; revisit named rivals at 6+ clans
   in a bracket.
9. **ADR:** KAI extension block 0700–0709; this design is ADR-0700 in
   `docs/DECISIONS.md`.
