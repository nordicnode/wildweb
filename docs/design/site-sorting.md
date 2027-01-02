# Site sorting v2: smarter biomes for every website (design, 2026-12-31)

Mikey (2026-12-31 12:36): sorting unlisted sites by their name is brittle; we need a smarter solution that accounts for any website. Mikey (12:45) approved a weekly GitHub workflow to build the category table and will add a free Cloudflare Radar token (`RADAR_API_TOKEN`, GitHub Actions secret).

## Lookup order (`classifySite`)
1. Curated hand list (~1,000 sites; mixed platforms such as youtube.com, reddit.com, github.com, medium.com stay here).
2. **Biome already fixed for this den** (see "Stable dens").
3. **Category table** (new): ~150k–200k registrable domains with a biome or `sensitive`, built weekly. Covers roughly 85–87% of page loads.
4. **Page signals on the device** (new) for the long tail: title, meta description, og:type, schema.org JSON-LD types, feed links, capped counts of video/code/price/cart/comment markers, scored by rules plus a tiny Naive Bayes model; abstains when unsure.
5. Today's name rules, then hash.

## Category table
- Seed: Tranco top-1M (+ CrUX top lists if its licence checks out), reduced to registrable domains with the repo's ICANN-only public-suffix code (ADR-0043), infrastructure categories dropped, capped ~200k.
- Sources: **Cloudflare Radar** per-domain content categories (main; CC BY-NC 4.0; 1,200 req/5 min; first fill ~7 h, then only new domains plus 1/8 re-check weekly, cached), **UT1** lists (CC BY-SA 4.0; sensitive-site filter), **Wikidata** P856 + instance-of/industry (CC0). Curlie (CC BY 3.0) later.
- Mapping: News/Media/Magazines/Politics/Weather → Swamp; Shopping/Auctions/Ecommerce/Coupons/Travel/Real Estate/Vehicles → Bazaar; Technology/IT/AI/Security/File Sharing → Caverns; Social/Chat/Messaging/Forums/Blogs/Photo Sharing → Reef; Streaming/Movies/Music/Gaming/Humor/Sports → Jungle; Education/Reference/Science/Institutions → Highlands. Adult, Gambling, Dating, Health, Finance/Crypto, Government/Legal, Login → **sensitive** (never playable). Confidence high when two sources agree.
- Format: 32-bit hash of registrable domain + 4 bits (biome/sensitive/unknown + confidence), sorted, Rice-coded gaps: ~360–480 KB. Hashing is for size only (the table is public).
- Built by a **weekly GitHub Action** (`.github/workflows/site-table.yml`, approved by Mikey 12:45), committed/published as a versioned file at one fixed URL with an ETag, plus a snapshot bundled in each release. Players never download anything themselves; the extension fetches weekly with no query parameters. Credits in the About panel: Cloudflare Radar (CC BY-NC), UT1 (CC BY-SA), Wikidata (CC0), Tranco ranks (CC BY-SA) — each source keeps its own licence, the merged table is not offered under a single licence, and no purchases are offered while Radar data is part of it (ADR-0702, Mikey's ruling 2027-01-02).
- The Worker uses the same table version as the client.

## Page signals (on device)
- Title alone works with the existing `tabs` permission. Full-page signals need an **optional** host permission + `scripting`, offered as an opt-in "Sharper sorting" toggle (asking for all-sites access up front would disable the extension on update in Chrome). Privacy policy line: page metadata is read on the device and discarded.
- Model trained offline on UT1 + Wikidata labelled homepages (`scripts/train-page-nb.ts` → `data/page-nb.bin`, ~200 KB); `shared/src/page-classify.ts` (pure, deterministic, abstains); `extension/src/page-signals.ts`; `extension/src/biome-votes.ts` (vote over first 3 counted visits, homepage counts double, locks at 2 votes).
- Chrome Prompt API is hardware-limited and not on Edge/Firefox: tie-break only, if ever. Topics API is removed: out.

## Stable dens (needs an ADR + migration)
Today the den key is `wilds:<biome>:HMAC(domain)` and the Worker re-derives the biome from the name. With smarter sorting, client and server could disagree. Decision: **the biome is fixed when a den is first claimed**. Key becomes `wilds:HMAC(domain)`; the den row stores its biome; the first acting device sends its classification as a hint (validated against the table when the domain is in it); every later device adopts the stored biome. Migrate existing dens by keeping their current biome. Abuse is bounded by daily-site and energy limits.

## Evaluation
`data/eval-domains.csv`: 500 hand-labelled domains (80 per biome + 20 sensitive) from Tranco, kept out of training. CI reports accuracy, abstain rate and a confusion matrix, and fails if accuracy drops more than 2 points.

## Phases
- **S1 (Hark, specialist):** table builder script + weekly workflow + compact format + on-device lookup module + tests (not yet wired into den keys).
- **S2 (Hark, specialist):** page signals extractor, scorer, NB training script, votes, eval set; behind a flag.
- **S3 (code agent, after L1):** stable dens ADR + migration, wire table + page signals into `classifySite` and `resolveDenTarget`, opt-in permission UI, privacy policy line.
- Number blocks to avoid clashes: site sorting uses code ADRs **0130–0139** and migration **0040**.
