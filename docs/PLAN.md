# Wildweb v0.1 build plan

Working title: Wildweb. Owner: Mikey Bailey (final say on product calls, money, store submissions, defaults).
Source: brief from Mikey, 2026-12-30. Reference copy of the plan and its non-negotiable rules.

## Pitch
The internet has gone wild. Every website belongs to a biome full of creatures. Three huge tribes compete to hold dens across the web, using their creatures as guards, while players trade, gift and (later) cross-breed creatures. It runs as a browser extension: the game lives where you already browse.

## Non-negotiable rules
1. No perma-death. A creature that loses a fight is knocked out (KO), returns home and recovers for 8 hours. Creatures are never killed, deleted or stolen.
2. Server-authoritative. The client sends intents only ("guard site X with creature Y"). All state, timers, RNG and battle resolution live on the server. Rate-limit every action per account.
3. Privacy. Nothing about browsing leaves the device unless the player clicks to act on the current site. No history reading, no background URL collection, no page content. The domain to biome lookup runs locally from a bundled list. Incognito excluded. Permissions: activeTab, identity, storage, sidePanel, alarms, notifications (identity added 2026-12-30 for OAuth, ADR-0020). No <all_urls> in v0.1.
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

## Milestones (2-week blocks)
- M1 Skeleton: monorepo, CI, extension shell with side panel and badge, Worker API, Supabase schema, sign-in, tribe pick, starter creature hatch.
- M2 The web as a map: domains.json (1,000 domains, 6 biomes), local lookup, scout, guard, dens, den snapshot for the badge, decay cron.
- M3 Conflict and teams: challenge + battle sim, KO and recovery, biome control and buffs, squads, rally site notifications.
- M4 Season and launch prep: egg gifting, season timers and underdog boost, care loop, anti-abuse pass, privacy policy, store listing draft, closed alpha build.

## Ways of working
- Break work into small, well-scoped tasks with explicit pass checks. Review every PR line by line; reject tests that pass while checking nothing.
- Keep a docs/DECISIONS.md log (ADRs).
- Ask Mikey before: merging anything that changes defaults or the rules above, adding paid services, submitting to any store, or changing CI workflows.
- One heavy CPU/GPU job at a time.
