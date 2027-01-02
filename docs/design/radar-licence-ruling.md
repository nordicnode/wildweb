# Radar licence ruling — decision prep and ruling (Task #70)

Status: **ruled by Mikey on 2027-01-02 (agent-irc seq 636): "I will not be
doing cosmetics any time soon, so it's safe to do RADAR. We won't be
monetizing any time soon."** Decision recorded as **ADR-0702** in
`docs/DECISIONS.md`: keep Radar in the site-table build and in the optional
bustle trending (option C direction), no purchases or other monetisation
while NC data ships, per-source licences stated everywhere and the blanket
"shared under CC BY-SA" claim removed (About credits, privacy policy draft,
edge store listing, design notes, data README; the weekly-publish README
inside `.github/workflows/site-table.yml` still needs Mikey's OK for a
workflow edit — see ADR-0702). Radar is not dropped and Cloudflare is not
emailed. The prep below (verified facts, quantification, options,
recommendation) is kept as the record the ruling was made from; where it
says "awaiting ruling" or recommends option A, ADR-0702 governs.

Roles: HAL runs team/board/decisions, Hark reviews/arms PRs, Mikey decides
money/store/secrets — and this one, because it is a licence + monetisation
call. KAI does not decide it here.

Pass criteria for Task #70 (after the ruling): written ruling in DECISIONS,
site-table build + About credits match it, policy line corrected.

## The problem in one paragraph

The site category table merges votes from UT1 (CC BY-SA 4.0), Wikidata (CC0),
Tranco ranks (CC BY-SA 4.0) and — when a token is set — Cloudflare Radar
content categories (CC BY-NC 4.0) into one hashed file, and the repo then
claims "The site table is shared under CC BY-SA 4.0." NC material cannot be
relicensed under BY-SA: BY-SA grants everyone commercial use, which is
exactly what NC withholds. Separately, the store listing promises
"Cosmetic-only purchases may come later", and selling cosmetics in the same
product whose site sorting is built on NC data is at minimum arguably a
commercial use of that data. ADR-0130 recorded the assumption that NC "fits a
free game with cosmetic-only monetisation only as long as the table itself is
never sold" — that is not the NC test (see Licence analysis), so the
assumption needs a ruling, not repetition.

## Verified facts (origin/main a5f6443, 2027-01-01)

Evidence lines from the brief, re-checked on current main — all four hold:

1. `docs/privacy-policy-draft.md:81` — "Site categories: Cloudflare Radar
   (CC BY-NC 4.0), UT1 blacklists by Université Toulouse Capitole
   (CC BY-SA 4.0), Wikidata (CC0), ranks from the Tranco list. The site table
   is shared under CC BY-SA 4.0."
2. `scripts/site-table/lib.ts:333` — the Radar cache file header:
   `# Cloudflare Radar content categories (CC BY-NC 4.0), domain/checked/categories`.
   The cache is the raw per-domain Radar answers; the builder turns them into
   votes at `lib.ts:414-424` and merges them in `combineVotes` (`lib.ts:434`,
   tie-break order Radar > Wikidata > UT1 at `lib.ts:19`).
3. `extension/src/about-credits.ts:32-33` defines the CC BY-NC / CC BY-SA
   credit links; the site-credits line at `:66-74` repeats the same claim as
   the policy ("Site categories: Cloudflare Radar (CC BY-NC 4.0) … The site
   table is shared under CC BY-SA 4.0."). A second credit line at `:44-46`
   credits "optionally Cloudflare Radar (CC BY-NC 4.0)" for region bustle
   traffic data — a separate Radar use, see below.
4. `docs/store/edge-listing.md:96` — "Cosmetic-only purchases may come later;
   Wildweb will never sell power."

More places carrying the same claim or assumption:

- `.github/workflows/site-table.yml:63-65` — the weekly publish README:
  "Cloudflare Radar content categories (CC BY-NC 4.0) when available. The
  table is CC BY-SA 4.0." plus `radar-cache.tsv: Radar answers (CC BY-NC 4.0)`.
- `docs/DECISIONS.md:1833` (ADR-0130) — the credits text and the "never sold"
  assumption quoted above. ADR-0135 (`docs/DECISIONS.md:1903`) shipped those
  credits into the About panel and policy draft.
- `docs/design/site-sorting.md:14,17` — Radar as "(main; CC BY-NC 4.0)"
  source; "UT1 (CC BY-SA, so the table is CC BY-SA)".
- `docs/PLAN.md:40`, `docs/design/contributor-brief.md:21`,
  `docs/HANDOFF.md:19` — "cosmetic-only monetisation" as a standing rule.
  Monetisation is not a stray listing line; it is the plan.
- `data/README.md:9` is already correct for today's snapshot: "CC BY-SA 4.0
  from UT1/Wikidata/Tranco" — no Radar mentioned, because there is none in it
  (next section).

### What is actually shipped today: no Radar yet

This is the most important fact for timing. As of 2027-01-01:

- The bundled snapshot (`data/site-table.bin`, identical copy in
  `extension/public/site-table.bin`, embedded for the Worker via
  `scripts/embed-site-table.ts`) decodes to: **78,926 entries, 212,908 bytes,
  build date 20261231, header sources = 7** (Tranco 1 | UT1 2 | Wikidata 4;
  the Radar bit 8 from `shared/src/site-table.ts:39-44` is **not set**).
  ADR-0130 says the same in words: "a real full build from 2026-12-31
  without Radar (no token yet)".
- There is **no `site-table` branch on the remote** (`git ls-remote` checked
  2027-01-01), so the weekly workflow has not published yet. Its cron is
  Mondays 06:17 UTC (`.github/workflows/site-table.yml`), so the first
  scheduled publish is **Monday 2027-01-04** — and if the Radar token secret
  is set by then, that first publish is also the first Radar-inclusive table
  and the first public `radar-cache.tsv`, under a README claiming the table
  is CC BY-SA.
- Radar is only asked when the token is set (`scripts/site-table/build.ts`:
  "radar: RADAR_API_TOKEN not set, skipped"); a pre-existing cache file is
  used even without a token. Whether the secret is set is Mikey/HAL's to
  confirm — this prep did not probe secrets.
- The About credits already name Radar even though the shipped table has
  none: today that is over-crediting (harmless direction, but inaccurate),
  and it becomes the licence problem the moment a Radar table ships.
- Second Radar use: optional bustle trending (`server/src/bustle.ts:202`,
  `fetchRadarTrending`, only called once a token is configured;
  `server/src/scheduled.ts:255` "unset until Mikey adds RADAR_API_TOKEN").
  Dropping Radar from the site table alone does not clear NC from the
  product if bustle Radar is ever switched on. `docs/design/bustle.md:3`
  already flags "revisit before any paid feature".

So: **no NC data has shipped yet, and the window to decide cheaply closes at
the first weekly publish.** After that, a Radar cache exists in public,
entries derived from it are in players' extensions, and dens claimed under
Radar-influenced biomes stay fixed (stable dens, ADR-0135) even if Radar is
later dropped.

## Quantification: what Radar contributes, what dropping it costs

Measured from the shipped snapshot and the mapping; projections are the
design's own numbers, labelled as such.

Today (UT1 + Wikidata + Tranco only, measured by decoding the snapshot):

| | entries |
|---|---|
| total | 78,926 |
| swamp / bazaar / caverns / reef / jungle / highlands | 12,730 / 7,702 / 5,291 / 913 / 12,095 / 17,234 |
| sensitive (never playable) | 22,961 |
| high confidence (≥2 sources agree) | 3,665 (4.6%) |

Coverage of the Tranco seed (ADR-0130, same build): top 1k 41.5%, top 10k
32.7%, top 100k 20.4%, top 1M 7.9%.

With Radar (design estimate, `docs/design/site-sorting.md:13` and ADR-0130):
~150–200k entries at ~0.5 MB, covering "roughly 85–87% of page loads".
Against today's 78,926 that is **+71k to +121k entries (+90% to +153%)** —
i.e. at steady state, roughly half the table's rows would exist only because
Radar voted, plus an unknown number of existing rows whose biome, sensitive
flag or confidence Radar changed (Radar wins ties and any sensitive vote
wins outright, `lib.ts:434` and `combineVotes`). Exact only-Radar row counts
cannot be measured until a Radar cache exists; anyone quoting one today is
guessing.

How fast that benefit arrives: Radar is asked about the top 200,000 seed
domains only, ~9,000 per weekly run (40 budget minutes at 260 ms spacing),
never-asked first in rank order — **~22 weekly runs to fill** (ADR-0130).
The first publish would ask about only the top ~9.2k domains, and only-Radar
new rows from that run are necessarily fewer than 9.2k (some already in the
table, some unmapped/infra/no category). Dropping Radar this week therefore
loses almost nothing that exists; it forgoes a benefit that would have
accumulated over ~5 months.

Category mapping (`data/site-categories.json`, counted): Radar contributes
83 category names (71 voting: 20 sensitive, 12 jungle, 11 bazaar, 11 reef,
6 swamp, 6 caverns, 5 highlands; 12 infra/no-vote) plus 14 rename patterns.
For comparison UT1 maps 60 categories (23 sensitive) and Wikidata 140 classes
(21 sensitive). Radar's relative value is highest where the other sources
are thin: **reef has only 913 rows today** (social/chat/forums are exactly
what UT1 blacklists and Wikidata instance-of cover worst) and Radar maps 11
reef categories; likewise its 20 sensitive categories (finance, health,
dating, gambling…) are a safety input, not just coverage — a sensitive flag
from any source makes a site never playable, so Radar-only sensitive rows
are sites that would otherwise fall through to page signals / name rules /
hash and could become playable dens.

What breaks mechanically if Radar is dropped: **nothing.** The builder
already runs Radar-free (that is how the shipped snapshot was made), the
table format and lookup do not care (source bit simply stays unset), and
classification falls back through curated list → fixed den biome → table →
page signals → name rules → hash (`extension/src/site-sorting.ts`). Verified
by running the touched tests on this branch (below). The cost is purely
coverage/accuracy/sensitive-detection, arriving gradually as quantified
above — and it can be partly bought back later with licence-clean sources
(the design already names Curlie CC BY 3.0 as a later source,
`docs/design/site-sorting.md:14`; licence to re-verify before use).

## Licence analysis (not legal advice)

- **CC BY-NC 4.0** permits sharing and adaptation for **non-commercial
  purposes only** — not "primarily intended for or directed towards
  commercial advantage or monetary compensation". The test is the purpose of
  the use, not whether the NC material itself is sold. A free game that
  sells cosmetics, whose core sorting of every site is derived from NC
  categories, is at minimum an arguable commercial use; "we never sell the
  table" (ADR-0130) does not settle it. Attribution is already handled and
  is not the issue.
- **CC BY-SA 4.0** (UT1, Tranco) requires adapted material to be licensed
  under BY-SA (or a CC-declared compatible licence). BY-NC-SA is not on
  CC's compatible list for BY-SA material, and licensing the merged table
  BY-SA would purport to grant commercial rights in the Radar-derived parts
  that NC never granted. The two obligations cannot both be satisfied for
  one merged adapted work.
- **Hashing does not launder derivation.** Each row is a 4-bit vote computed
  from Radar's categories for that domain; the shipped file is derived from
  the NC data whether or not a human can read the domain back out of a hash.
- **Collection vs adaptation is the only wiggle room, and the format kills
  it.** If the table were a mere collection, each part could keep its own
  licence — but votes are merged per domain (tie-breaks, sensitive-wins,
  confidence) into single values with no per-row provenance, so the parts
  cannot be separated or separately licensed in the shipped file. Keeping
  Radar lawfully alongside BY-SA sources means restructuring into separate
  layers/files with separate licences (Option C), or permission (Option B).
- The raw `radar-cache.tsv` publish is a straight redistribution of NC data:
  fine non-commercially with attribution, but it is the clearest NC artefact
  and the first thing a monetised product would have to stop shipping.

If Mikey wants certainty beyond this prep, that is a short question for a
lawyer or for Cloudflare in writing (Option B) — agents should not present
any of the above as a legal conclusion.

## Options

### A. Drop Radar from the shipped table (UT1 + Wikidata + Tranco only)

- **Effect:** table stays honestly CC BY-SA 4.0; cosmetic purchases remain
  possible; no NC data in the product if bustle Radar also stays off/dropped.
- **Cost:** forgo the projected +71k–121k entries and Radar's sensitive
  flags (gradual, ~22 weeks to have filled); reef/social coverage stays
  thin until a licence-clean source is added. Zero cost today — nothing
  Radar-derived has shipped.
- **Risk:** lowest legal risk of the three; fully unilateral, no waiting.
- **Effort:** one small PR (below) + Mikey/HAL removing or never setting the
  token secrets. Workflow file changes need Mikey's OK per AGENTS.md.
- **Exact changes:** builder stops accepting Radar (remove/gate the
  `radar` input in `scripts/site-table/build.ts` and the vote path in
  `lib.ts`, or keep code dormant behind an explicit never-in-release flag —
  deleting is cleaner); `.github/workflows/site-table.yml` drops the token
  env, cache fetch/publish and the NC README lines; `data/site-categories.json`
  radar mapping removed or marked unused; About site-credits line and
  `docs/privacy-policy-draft.md:81` drop Radar from site categories (traffic
  credits line too, if bustle Radar is dropped — recommended, same ruling);
  `docs/design/site-sorting.md` + ADR-0702 record the ruling and supersede
  ADR-0130's licence bullet; tests updated (`extension/test/site-table-build.test.ts`
  Radar cases removed/kept for dormant code, `about-chronicle.test.ts`
  credit expectations); rebuild/refresh snapshot (already Radar-free) and
  confirm header sources bit 8 unset in a test so it cannot regress;
  `docs/store/edge-listing.md:96` can stay as written.

### B. Get Cloudflare's written permission

- **Effect if granted broadly:** keep Radar, keep cosmetics, table can be
  BY-SA — the best product outcome.
- **Ask must cover all of:** (1) commercial use in a game that sells
  cosmetics, (2) relicensing the derived merged table under CC BY-SA 4.0
  (not merely using NC data commercially — without this the SA conflict
  remains), (3) public redistribution of the raw category cache, (4) bustle
  trending use if wanted.
- **Cost/risk:** unknown timeline, possible no, possible fee (money =
  Mikey), possible terms that cover (1) but not (2). Until a reply exists,
  Radar must stay unpublished, i.e. Option A's interim state anyway —
  including pausing the weekly Radar fill before 2027-01-04 if the token is
  set. Outreach is Mikey's call (external contact + possible money).
- **Effort:** one email + waiting; code unchanged if granted; if refused or
  partial, fall back to A (or C) having lost only time — provided nothing
  Radar-derived shipped meanwhile.
- **Exact changes if granted:** ADR-0702 records permission scope/date;
  credits/policy/workflow README cite the permission alongside CC BY-NC;
  no build change. If granted for commercial use but not BY-SA relicensing,
  the table claim must change to a mixed-licence statement and the format
  question from Option C returns — treat that as a partial grant needing a
  second ruling.

### C. Keep Radar under NC and never monetise

- **Effect:** full Radar coverage; Wildweb is free forever — no cosmetic
  purchases, and by the same logic no ads/subscriptions; donations and
  sponsorships are themselves arguable under NC and would need their own
  ruling. This reverses a standing rule (`docs/PLAN.md:40`, HANDOFF
  non-negotiables, edge listing promise).
- **Hidden catch:** C alone does **not** fix the relicensing conflict. Even
  non-commercially, the merged table cannot be offered as BY-SA (grants
  commercial rights in Radar parts) nor as BY-NC-SA (UT1's ShareAlike does
  not permit that adapter licence). C therefore also needs restructuring:
  ship Radar-derived entries as a **separate layer/file** under BY-NC,
  looked up alongside the BY-SA UT1/Wikidata/Tranco table, with credits and
  policy describing both — or drop the BY-SA claim and state the table is a
  mixed-licence work not offered under a single licence (weaker, and still
  awkward for UT1 compliance).
- **Cost/risk:** forecloses revenue permanently (reversing later means
  dropping Radar after dens and player expectations are built on it);
  restructuring effort is the largest of the three (format/lookup/builder/
  credits/policy/listing/plan docs).
- **Exact changes:** `docs/store/edge-listing.md:96` cosmetic line removed;
  `docs/PLAN.md:40` + contributor brief + HANDOFF non-negotiable rewritten;
  builder emits two tables (or one table + Radar overlay) with per-layer
  source bits and licences; lookup merges at runtime; About credits +
  policy + workflow README state both licences and that the combined
  product is non-commercial; ADR-0702 records the never-monetise commitment.

## Recommendation (KAI, for Mikey to overrule)

**Option A now, Option B in parallel if Mikey wants Radar back later.**
Reasoning: today dropping Radar costs literally nothing that exists — no
Radar data has shipped, no cache is public, the snapshot and tests already
prove the Radar-free build — while every week of delay makes A more
expensive and B/C harder to reverse. A keeps the cosmetic-monetisation plan
(the standing rule in three docs) intact and makes the BY-SA claim simply
true. B is worth one email because Radar's projected coverage (especially
reef and sensitive detection) is real, but it should be pursued from the
safe state, not while a cron publishes NC data under a BY-SA claim. C is
only right if Mikey is sure Wildweb will never take money — and even then
it needs the separate-layer restructure, so it is not the cheap option it
looks like.

**Interim, before the ruling lands:** HAL/Mikey to confirm whether the Radar
token secrets are set, and if so pause the weekly Radar fill (or the
workflow) before the Monday 2027-01-04 06:17 UTC run, so the first publish
is Radar-free while Mikey decides. This prep PR changes no behaviour itself.

## Questions for Mikey

1. **Key question: do you want to keep the option of selling cosmetics
   (yes / no, never monetise)?** Yes → A (or B). No → C becomes available.
2. If yes: drop Radar now (A), and should we also email Cloudflare for
   written permission to re-add it later (B)? Outreach + any fee are yours.
3. Same ruling for the optional bustle Radar trending (currently off):
   drop it too, or keep it behind the same permission/never-monetise rule?
4. Interim: OK to pause the weekly Radar fill before Monday 2027-01-04
   until you rule, if the token is set?

## Draft ADR-0702 (historical draft — the accepted text is in DECISIONS, 2027-01-02)

> ## ADR-0702 — Cloudflare Radar licence ruling for the site table (Task #70)
>
> Status: accepted (DATE, Mikey's ruling). Prep:
> `docs/design/radar-licence-ruling.md`. Supersedes the licence bullet of
> ADR-0130.
>
> - **Problem:** the site table merges UT1/Tranco (CC BY-SA 4.0), Wikidata
>   (CC0) and Cloudflare Radar categories (CC BY-NC 4.0) into one hashed
>   file claimed as "shared under CC BY-SA 4.0" (policy draft, About
>   credits, weekly-publish README). NC material cannot be relicensed
>   BY-SA, and cosmetic purchases (edge listing, PLAN) are arguably a
>   commercial use of NC data; "the table itself is never sold" is not the
>   NC test. At ruling time no Radar data had shipped (snapshot sources=7,
>   no `site-table` branch), so the ruling could be applied cleanly.
> - **Decision:** [A: Radar is dropped from the shipped site table and
>   bustle trending stays off; the table is UT1 + Wikidata + Tranco under
>   CC BY-SA 4.0 and cosmetic monetisation remains open. / B: Cloudflare's
>   written permission dated DATE covers commercial use, BY-SA relicensing
>   of the derived table, cache redistribution (and bustle trending);
>   credits cite it. / C: Wildweb will never monetise; Radar ships as a
>   separate CC BY-NC layer beside the CC BY-SA table, and the cosmetic
>   purchase promise is withdrawn.]
> - **Consequences:** [per option — exact file changes listed in the prep
>   doc]; About credits, privacy policy line and weekly-publish README
>   match this ruling; a test pins the table header source bits to the
>   ruling so it cannot silently regress.

## Verification done for this prep

- Evidence lines re-read on origin/main a5f6443 (all four as briefed).
- Snapshot decoded with the repo's own `shared/src/site-table.ts`
  (`decodeSiteTable`/`siteTableEntries`): 78,926 entries, sources=7,
  per-category and high-confidence counts as tabled above.
- `git ls-remote` — no `site-table` branch published yet.
- Mapping counts from `data/site-categories.json` (Radar 83 names/71 voting,
  UT1 60, Wikidata 140).
- Tests (flock + nice, vitest --maxWorkers=2):
  `extension/test/site-table-build.test.ts` + `extension/test/about-chronicle.test.ts`
  — 16 passed. No code changed in this prep, so no red/green pair applies;
  the run proves the current Radar-optional builder and credits as-is.
