# data

Static game data bundled with the extension.

- `domains.json` — top ~1,000 domains mapped to one of 6 biomes (M2)
- `featured-sites.json` — the Site of the Day landmark list (ADR-0225): 12 curated domains per biome, every one listed in `domains.json` with the same biome
- `public-suffix.json` — compact ICANN section of the Public Suffix List (MPL-2.0) for registrable domains on the device and in the Worker; rebuilt by `scripts/build-public-suffix.ts` (ADR-0043)
- `site-categories.json` — source category → biome/sensitive mapping for the site table (UT1 categories, Wikidata classes, Cloudflare Radar categories; ADR-0130)
- `site-table.bin` — bundled snapshot of the weekly site category table (Rice-coded hashes, read by `shared/src/site-table.ts`; this snapshot is Radar-free, so CC BY-SA 4.0 from UT1/Wikidata/Tranco; a Radar-inclusive build mixes per-source licences and is not offered under a single licence, ADR-0702)
- `page-nb.bin` — Naive Bayes weights for the on-device page-signal scorer (ADR-0131), trained by `scripts/train-page-nb.ts` from the label sources in `page-nb-sources.json` (UT1 CC BY-SA 4.0, Wikidata CC0, the curated list)
- `eval-domains.csv`, `eval-signals.json` — hand-labelled eval set for the page-signal scorer and the signals saved from those homepages; never used for training (`scripts/eval-page-classify.ts`)
- `world.json` — living-world tuning (ADR-0034): phase names and effects, each biome's weather table (three common weathers by weight plus a rare signature weather with its own chance), spawn multipliers and documented battle hooks
- `species.json` — the 6 v0.1 species, one native per biome (M1-2)
- `types.json` — the 12 creature types (two per biome), Plain and Blight, the even effectiveness chart, colours and signature statuses; validated by `shared/src/type-chart.ts` (ADR-0035)
- `materials.json` — the 12 forage materials, two per biome (id, name, biome), plus a `special` list holding `blightshard` (granted by cleansing, never foraged); icons in `extension/public/art/materials/` drawn by `scripts/art/material-icons.ts` (ADR-0068); validated and read by `shared/src/materials.ts` (ADR-0145)
- `creature-bases.json` — slicing guides for the 50 procedural base creatures (ADR-0033), each with its creature `types` (ADR-0035, validated by `shared/src/creature-types.ts`); `type` there is the body type
