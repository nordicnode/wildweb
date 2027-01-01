# Wildweb v0.1 build plan

Working title: Wildweb. Owner: Mikey Bailey (final say on product calls, money, store submissions, defaults).
Source: brief from Mikey, 2026-12-30. Reference copy of the plan and its non-negotiable rules.

> **Status check (2027-01-01, against main `5a6a2cd`).** This file is the original plan; the game has moved
> past several of its lines. What is live now, where it differs:
>
> - **Live beyond the plan's scope:** the whole web is playable (curated sites, a ~79,000-site category
>   table and on-device sorting, ADR-0130/0131/0135); the Hub world map with World/Region/Close views
>   (ADR-0044, 0132); the Blight, Hearts and Cleanse (ADR-0037); the procedural creatures, 50 species (the six
>   founder species plus 44 more bases from `data/creature-bases.json`), 12 types and 7 stats
>   (ADR-0033/0035/0038/0040); battle engine v2 live by default for den challenges, with
>   doubles + reserve, 80 techniques, 21 statuses, traits, quirks, 31 held items and orders (ADR-0113-0118);
>   World Pulse, biome clock, weather, real-world sky events and bustle (ADR-0034, 0120, 0122); quests,
>   eggs and breeding (ADR-0100-0103); the reward layer — Shells and the Trader, owned held items,
>   training points, camp XP, den yields, the activity Log and weekly biome control
>   (ADR-0140/0141/0150/0151/0155/0156/0160); clans v0 with warbands and a weekly clan goal (ADR-0119);
>   opt-in "Sharper sorting" page metadata (ADR-0135). Permissions are still the seven required ones;
>   `scripting` and `<all_urls>` are optional and requested only when the player turns on Sharper sorting.
> - **Live from the plan as written:** tribes, starter hatch, energy, Scout/Guard/Challenge with KO and
>   recovery, 72 h den decay, biome control, Firefox, rate limits, the privacy rules, the closed alpha.
> - **Still not built:** gifting eggs, squads and Rally Sites (not built; clans v0 covers the social side), the four-week season
>   reset and Renown track (Seasons v1 is in flight), den upgrades, evolution (bond storage is in flight),
>   foraging and crafting (materials already drop from dens), clan wars and strongholds, world bosses.
> - **Migrations numbering:** the plan predates the crew split; migration files have gaps by design
>   (`pnpm deploy:check` knows the reserved gaps). The latest applied-by-hand list lives in
>   `docs/HANDOFF.md` under "Deploy needs (alpha)".
> - Milestones below are the historical record and are not updated line by line; use this box and
>   `docs/HANDOFF.md` "State of main" for the current picture.

## Pitch
The internet has gone wild. Every website belongs to a biome full of creatures. Three huge tribes compete to hold dens across the web, using their creatures as guards, while players trade, gift and (later) cross-breed creatures. It runs as a browser extension: the game lives where you already browse.

## Non-negotiable rules
1. No perma-death. A creature that loses a fight is knocked out (KO), returns home and recovers for 8 hours. Creatures are never killed, deleted or stolen.
2. Server-authoritative. The client sends intents only ("guard site X with creature Y"). All state, timers, RNG and battle resolution live on the server. Rate-limit every action per account.
3. Privacy. Nothing about browsing leaves the device unless the player acts. The extension may see the active tab's site (`tabs` permission, approved by Mikey 2026-12-30) to make every site part of the game, but that is processed only on the device: no history reading, no page content, no background upload of URLs. When the player acts, the client may send the current site's registrable domain; the server may verify it is real (DNS-over-HTTPS) and key its den with a secret pepper, but never logs or stores the domain, and nothing it keeps can identify where a player has been (amended by Mikey 2026-12-30, ADR-0043). Incognito excluded. Permissions: activeTab, tabs, identity, storage, sidePanel, alarms, notifications. No <all_urls> and no host permissions.
4. No remote code (Chrome Web Store rule). Game content can be remote JSON; logic ships in the extension.
5. Monetisation later and cosmetics only. Never sell power, never take back what players have.

## v0.1 scope (target 8 weeks)
### Map
- data/domains.json: the top ~1,000 domains, each mapped to one of 6 biomes: News=Swamp, Shopping=Bazaar, Dev/Tech=Caverns, Social=Reef, Video/Entertainment=Jungle, Reference/Education=Highlands. Sites outside the list show "untamed wilds" (nothing to claim yet).
- Toolbar badge shows the tribe colour of the current site's den owner (looked up only for listed domains, via a cached server snapshot of den owners fetched every ~10 minutes, so the current URL is not sent).

### Players
- Sign in (Supabase Auth: Google/GitHub OAuth) with Cloudflare Turnstile at signup.
- Pick one of 3 tribes at signup; cannot switch during a season. New players are nudged to the smallest tribe with a small bonus.
- Hatch a starter creature. 6 species in v0.1, one native to each biome. Stats: Vigor, Bite, Guard, Wits; plus a Care level.
- Energy: 1 per 20 minutes, cap 12. Actions cost energy.

### Actions on the current site (player clicks the side panel; this sends that one domain)
- Scout (1 energy): see the den owner, its guards and strength; chance to find an egg of that biome's species (daily cap).
- Guard (2 energy): station one of your creatures at the site. Adds to den strength. Max 3 of your creatures posted at once.
- Challenge (3 energy): attack an enemy den. Deterministic auto-battle from shared/battle.ts with a server seed and biome home advantage. Losers' guards are KO'd (8h recovery, back home). If all guards fall, the den flips to the attacker's tribe.
- Dens decay: guard strength fades over 72h unless refreshed.

### Care
- Feed/play once per creature per day in the side panel. Care slowly raises stats (daily cap) so bots can't fast-forward.

### Teams
- Squads of 5 to 30 inside a tribe; squad leader sets a daily Rally Site; members get a notification.
- Biome control: the tribe holding the most den strength in a biome gets a small tribe-wide buff (e.g. +1 energy cap).

### Sharing
- Gift eggs to squad mates (daily cap; accounts must be 3+ days old).

### Season
- 4 weeks: land rush, regional wars, final 72 hours with a 1.5x boost for any tribe holding under 25%. Then reset dens (creatures kept) and archive a map snapshot.

### Deferred to v0.2+
Cross-breeding, Blight world events, squad sanctuaries, trading market, Firefox build, live realtime battles, page overlays, opt-in auto-scout.

## Architecture
- Monorepo, TypeScript, pnpm workspaces:
  - extension/: Chrome MV3, Vite build, side panel UI with PixiJS (or plain DOM + canvas for v0.1), service worker only for badge, alarms and notifications.
  - server/: Cloudflare Worker API (Hono) with cron triggers for energy, decay, KO recovery and season ticks. Durable Objects only if contention on hot dens needs serialising.
  - Database/auth: Supabase Postgres + Auth. Game writes go through the Worker (service role) inside transactions; clients never write tables directly.
  - shared/: types, constants, the deterministic battle sim and rules, used by both sides.
  - data/: domains.json (domain to biome), species.json.
  - docs/: this plan, ADRs, privacy policy draft.
- Tests: Vitest unit tests for battle sim, energy regen, decay, KO recovery, rate limits; Playwright e2e that loads the unpacked extension; GitHub Actions CI on every PR.
- Budget: aim for free tiers (Cloudflare Workers free/$5, Supabase free) during development.

## Direction update (2026-12-30, approved by Mikey)
Every website is part of the game, not just a curated 1,000. Browsing itself is play. The game needs variety, dynamic events, depth, clans and worldwide missions. Details in "Whole-web design" below.

## Whole-web design
- Any site gets a biome: the curated `data/domains.json` stays the hand-tuned core; every other site is classified on the device from its hostname (keywords, TLD) into a biome, and obscure sites form the "deep wilds" with rarer spawns.
- Dens exist for any site. Long-tail dens are keyed by `wilds:<biome>:<peppered SHA-256 of the registrable domain>` (ADR-0027), so the server never stores a readable list of obscure sites; the biome comes from the on-device classifier and is part of the den's identity.
- Browsing is play: each site rolls daily spawns, resources and weather on the device from hash(domain, day, server event seed). Seeing one is local; claiming it sends only the den key and the server re-derives and verifies it.
- The badge updates automatically on tab change from the cached den snapshot (now possible with `tabs`).
- Dynamic events from server-published event seeds: Blight outbreaks on a biome, weekly migrations of rare species, weekend world bosses on a popular site, day/night cycles.
- Depth: creature dex, resources and crafting (den upgrades, lures, gear), evolution at Care milestones, traits/personalities, upgradable dens; breeding later.
- Clans: guilds of 5-50 inside a tribe with roles, a clan hall and shared vault; strongholds (clusters of dens); weekly clan wars; clan missions.
- World missions: one global goal a week with a live progress bar; tiered rewards for every contributor; cosmetic banners for top clans. Contributions are counts only.

## Milestones (2-week blocks)
- M1 Skeleton (done): monorepo, CI, extension shell, Worker API, Supabase schema, sign-in, tribe pick, starter hatch.
- M2 The web as a map (done): domains.json, local lookup, dens, scout, guard, decay, den snapshot, side-panel scout/guard and badge.
- M3 Whole web: `tabs` permission, on-device classifier for any site, hashed den keys, automatic badge, per-site local spawns and encounters with server verification, creature dex, egg hatching.
- M4 Conflict: challenge with the battle sim, KO and recovery, biome control and buffs, den upgrades.
- M5 Clans and world: clans (roles, hall, vault, strongholds, clan wars, clan missions), world missions with global progress, event system (Blight, migrations, world bosses).
- Living world (from the design notes, after M3): L1 World Pulse and biome clock plus L2 weather (ADR-0034, done): hourly `world_tick()` pulse with a fresh random seed, 6-hour staggered biome day, 3-hour weather per biome with signature weathers, pulse-seeded spawns. Next: tides, shared spawn stock, Blight simulation, quests and rumours, abundance and migrations.
- M6 Depth and season: resources and crafting, evolution, traits, care loop, seasons and underdog boost, egg gifting, anti-abuse pass, privacy policy, store listing draft, closed alpha.

## Ways of working
- Break work into small, well-scoped tasks with explicit pass checks. Review every PR line by line; reject tests that pass while checking nothing.
- Keep a docs/DECISIONS.md log (ADRs).
- Ask Mikey before: merging anything that changes defaults or the rules above, adding paid services, submitting to any store, or changing CI workflows.
- One heavy CPU/GPU job at a time.
