# Wildweb — architecture decision log

ADRs are appended in order. Status values: Proposed (default) / Accepted / Superseded by ADR-NNNN.

## Index

- ADR-0001 — Monorepo with pnpm workspaces and strict TypeScript
- ADR-0002 — Chrome MV3 extension with a side panel; DOM + canvas UI for v0.1
- ADR-0003 — Cloudflare Worker (Hono) API with cron triggers; Durable Objects deferred
- ADR-0004 — Supabase Postgres + Auth; writes only via the Worker
- ADR-0005 — Deterministic battle sim in shared/battle.ts
- ADR-0006 — Server-authoritative clock; every action rate-limited per account
- ADR-0007 — Local domain-to-biome lookup; den snapshot for the badge
- ADR-0008 — No remote code; remote JSON content only
- ADR-0009 — Testing: Vitest unit tests, Playwright e2e with the unpacked extension, CI on every PR
- ADR-0010 — Authoritative game timings
- ADR-0011 — Shared energy model, seeded RNG and v0.1 defaults (M1-2)
- ADR-0012 — Supabase RLS: no client policies, service-role only
- ADR-0013 — Schema migration tests run on in-process PGlite
- ADR-0014 — Per-account fixed-window rate limiting in Workers KV
- ADR-0015 — Extension build with Vite multi-entry; Playwright e2e on headless Chromium
- ADR-0016 — Player setup writes via SQL RPC functions called over PostgREST (M1-6a)
- ADR-0017 — Starter hatch roll and smallest-tribe bonus (M1-6a)
- ADR-0018 — Bundled domain-to-biome map and longest-match local lookup (M2-1)
- ADR-0019 — Dens, den guards, scout eggs and 72h decay via SQL RPCs (M2-2)
- ADR-0020 — Extension sign-in: identity permission, Supabase OAuth PKCE and Turnstile bridge (M1-6b)
- ADR-0021 — Side-panel scout/guard and a badge from a cached den snapshot (M2-3)
- ADR-0022 — Battle sim v1: HP from Vigor, Bite vs half Guard, Wits initiative, home advantage
- ADR-0023 — Whole-web direction: any site is playable, `tabs` permission on-device only, hashed long-tail dens
- ADR-0024 — On-device site classifier, `tabs` permission and automatic badge (M3-1)
- ADR-0025 — Rate limiting moves from Workers KV to a Postgres fixed-window counter; daily Supabase keep-alive
- ADR-0026 — Closed-alpha distribution: Edge Add-ons (free) plus a pinned-id load-unpacked zip for Chrome until the Chrome Web Store in March 2027
- ADR-0027 — Wild dens on any site: `wilds:<biome>:<peppered hash>` den keys (M3-2)
- ADR-0028 — Full-page Hub with a PixiJS pixel-art world map, deterministic den placement and on-device fog of war
- ADR-0029 — Bundled pixel-art asset set, typed manifest and pipeline
- ADR-0030 — Wild encounters, server-verified catching and the dex (M3-3)
- ADR-0031 — Challenges: server-seeded battles, 8h KO, den flips and a 10-minute flip cooldown (M4-1)
- ADR-0032 — Firefox support from the same codebase: generated Firefox manifest, sidebar adapter, AMO package
- ADR-0033 — Procedural creatures: 50 base sprites cut into snap-together parts, genomes, breeding and a runtime composer
- ADR-0034 — World Pulse, biome clock and weather (L1 + L2 weather)
- ADR-0036 — Alpha first-ten-minutes polish: enemy dens must be challenged, tending KO'd creatures (KO rule amendment), onboarding, settings, friendly errors, notifications

New ADRs take the next free number and are added by the PRs that own them.

## ADR-0001 — Monorepo with pnpm workspaces and strict TypeScript
Context: extension, Worker API, shared game logic and data must never drift apart.
Decision: one repository, pnpm workspaces `extension/`, `server/`, `shared/`, `data/`, `docs/`; one strict `tsconfig.base.json` (strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes).
Consequences: one CI pipeline; shared/ is the only place both sides import rules from; no publish step.
Status: Accepted (from the plan).

## ADR-0002 — Chrome MV3 extension with a side panel; DOM + canvas UI for v0.1
Context: the game lives in the browser; Chrome Web Store forbids remote code.
Decision: Manifest V3, side panel UI, service worker limited to badge, alarms and notifications. v0.1 UI is plain DOM + canvas inside the side panel; PixiJS deferred until the UI needs it.
Consequences: smallest bundle and no remote-code risk; rendering transitions to PixiJS later if needed.
Status: Proposed.

## ADR-0003 — Cloudflare Worker (Hono) API with cron triggers; Durable Objects deferred
Context: all game state changes must be server-authoritative and cheap to run during development.
Decision: Cloudflare Worker with Hono for the HTTP API; Workers cron triggers for energy, decay, KO recovery and season ticks. Durable Objects only if contention on hot dens needs serialising.
Consequences: free-tier friendly; Durable Object serialisation is an explicit later option, not a default.
Status: Accepted (from the plan).

## ADR-0004 — Supabase Postgres + Auth; writes only via the Worker
Context: clients are untrusted; rule 2 requires the server to own state.
Decision: Supabase Postgres and Supabase Auth (Google/GitHub OAuth). All game writes go through the Worker using the service-role key inside transactions. RLS is enabled on every table and the anon/authenticated roles have no write privileges; direct reads are denied unless a specific need arises.
Consequences: the service-role key lives only as a Worker secret, never in the extension; the extension only ever talks to the Worker.
Status: Proposed.

## ADR-0005 — Deterministic battle sim in shared/battle.ts
Context: battles must be reproducible and verifiable by both sides without trusting the client.
Decision: a pure, deterministic battle simulation in `shared/battle.ts` driven by a server seed, with biome home advantage. Interfaces and tests exist from M1; the sim itself lands in M3.
Consequences: same inputs and seed give the same result; the shared PRNG is versioned because changing it changes outcomes.
Status: Accepted (from the plan).

## ADR-0006 — Server-authoritative clock; every action rate-limited per account
Context: energy, KO recovery, decay and seasons must not be client-influenced; actions must resist spam.
Decision: all timestamps and timers are computed on the server from server time; the client sends intents only. Every mutating endpoint has a per-account rate limit with a `Retry-After` response.
Consequences: the client cannot fast-forward energy or care; rate limits are part of every endpoint's tests.
Status: Proposed.

## ADR-0007 — Local domain-to-biome lookup; den snapshot for the badge
Context: rule 3 forbids sending browsing data anywhere without a click.
Decision: `data/domains.json` is bundled with the extension and matches the active tab's hostname locally. The badge reads a cached den-owner snapshot fetched every ~10 minutes; the current URL is never included in any request.
Consequences: badge updates lag the snapshot by design; unlisted domains show "untamed wilds".
Status: Accepted (from the plan).

## ADR-0008 — No remote code; remote JSON content only
Context: Chrome Web Store policy forbids remotely hosted code.
Decision: every line of logic ships in the extension bundle. Remote data is limited to JSON (content, den snapshot).
Consequences: builds must contain no eval, no new Function, and no remote script or module URLs; a build check enforces this.
Status: Accepted (from the plan).

## ADR-0009 — Testing: Vitest unit tests, Playwright e2e with the unpacked extension, CI on every PR
Context: deterministic rules deserve fast unit tests; the extension itself must be proven to load and behave.
Decision: Vitest for shared/server logic and schema checks; Playwright for the unpacked extension; GitHub Actions runs lint, typecheck, test and build on every PR.
Consequences: CI needs Chromium for e2e; every test must fail when its behaviour breaks.
Status: Accepted (from the plan).

## ADR-0010 — Authoritative game timings
Energy 1 per 20 minutes, cap 12; action costs Scout 1, Guard 2, Challenge 3; KO recovery 8 hours; den decay 72 hours; max 3 posted creatures; squads 5-30; season 4 weeks. All constants live in `shared/` so both sides and the tests read one source.
Consequences: changing a number is a one-line change in one place and a rule change (ask Mikey first).
Status: Proposed.

## ADR-0011 — Shared energy model, seeded RNG and v0.1 defaults (M1-2)
Context: extension and server need one deterministic source for timers, RNG and v0.1 content defaults.
Decision: `shared/src/energy.ts` exposes pure `energyAt(energy, updatedAt, now)` and `spendEnergy(energy, updatedAt, now, cost)`; energy regenerates via whole 20-minute intervals, never banks while at the cap, preserves partial interval progress across spends, and `spendEnergy` returns `{ ok: false, reason: "insufficient_energy" }` instead of going negative (negative/non-finite costs throw `RangeError`). `shared/src/rng.ts` uses mulberry32 seeded from a uint32 or an FNV-1a hash of a string seed, exposing `nextFloat()` in [0,1) and `nextInt(min, max)` (max exclusive). v0.1 defaults: tribes Mossborn (#3fa35c), Emberclaw (#e0552b), Tidewalkers (#2f8fd8); species Bognewt (Swamp), Gilded Magpie (Bazaar), Glowmoth (Caverns), Reef Puffer (Reef), Canopy Howler (Jungle), Highland Ibex (Highlands), each with 18 total base stat points.
Consequences: changing the PRNG or seed hashing changes battle outcomes and is a rule change; tribe and species names/colours/stats are placeholders Mikey can adjust without touching logic.
Status: Proposed.

## ADR-0012 — Supabase RLS: no client policies, service-role only
Context: ADR-0004 makes the Worker the only writer; the extension never talks to the database.
Decision: RLS is enabled on `tribes`, `profiles` and `creatures` with no policies, and `public`/`anon`/`authenticated` have every table privilege revoked (also via default privileges). Only `service_role` is granted access. The first creature insert claims `profiles.hatched_at` under a row lock and a second insert is rejected; `tribe_id` and `hatched_at` are immutable once set via a `before update` trigger. Species ids are validated in `shared/` and the Worker, not in SQL. Seeded tribes mirror the canonical `TRIBES` in `shared/src/constants.ts` (mossborn, emberclaw, tidewalkers).
Consequences: any accidental direct client query fails closed; supporting a read path later means adding a narrow policy deliberately. M2 non-starter creatures will need an explicit starter flag or a relaxed trigger.
Status: Proposed.

## ADR-0013 — Schema migration tests run on in-process PGlite
Context: CI must prove migrations and RLS rules without Docker or a hosted Supabase project.
Decision: `supabase/` is a pnpm workspace package; its Vitest suite creates a fresh `@electric-sql/pglite` database, stubs `auth.users`, `anon`, `authenticated` and `service_role`, then applies every file in `supabase/migrations/` in sorted order.
Consequences: migrations are tested against real Postgres semantics in seconds; Supabase-specific extensions and auth internals are not covered.
Status: Proposed.

## ADR-0014 — Per-account fixed-window rate limiting in Workers KV
Superseded by ADR-0025 (the store moved to Postgres; the limit, interface and 429 contract are unchanged).
Context: the non-negotiable server-authoritative rule requires every authenticated action to be rate-limited per account with a `Retry-After`, while M1 should stay on Cloudflare's free tier and ADR-0003 defers Durable Objects until contention demands them.
Decision: the Worker enforces a fixed-window counter per Supabase user id (default 60 requests per 60-second window) in Workers KV (`RATE_LIMIT_KV`), keyed per account and window; a request over the limit returns 429 with a `Retry-After` header in seconds. The rate limiter sits behind a small `RateLimiter` interface so the backing store can change without touching routes. If the KV binding is missing the protected route fails closed with a 500 rather than serving unlimited traffic.
Consequences: KV's read-modify-write is eventually consistent, so a burst spread across edge locations can overshoot the limit slightly; that is acceptable for M1 abuse throttling, and the interface lets a Durable Object replace KV per account later if dens or actions need stronger guarantees. Limits are per account, not per IP, so all users behind one NAT keep their own buckets.
Status: Superseded by ADR-0025.

## ADR-0015 — Extension build with Vite multi-entry; Playwright e2e on headless Chromium

Context: M1-5 needs an MV3 bundle with a side panel and service worker, plus a CI test that proves the unpacked extension loads without network requests or remote code.
Decision: build `extension/` as a Vite multi-entry bundle (`sidepanel.html` + `background.ts`) with the manifest in `public/`; no CRXJS. The Playwright e2e launches a persistent Chromium context with `channel: "chromium"` (new headless mode) and `--load-extension=dist`, so no xvfb is needed locally or in CI. A separate `extension-e2e` CI job installs Chromium and runs the e2e after building.
Consequences: build output stays small and plain; the build-safety test rebuilds and checks `dist/` for inline scripts, eval, `new Function` and remote URLs; the main CI job is unchanged.
Status: Accepted.

## ADR-0016 — Player setup writes via SQL RPC functions called over PostgREST (M1-6a)

Context: signup, tribe pick and starter hatch must be atomic and idempotent under concurrent requests, while the Worker stays the only writer (ADR-0004) and tests must run without a hosted Supabase project.

Decision: the multi-step player writes live in `supabase/migrations/0002_player_actions.sql` as `security definer` Postgres functions (`signup_profile`, `pick_tribe`, `hatch_starter`, `tribe_member_counts`) called by the Worker over PostgREST `/rest/v1/rpc/*` with the service-role key. `pick_tribe` and `hatch_starter` lock the profile row (`for update`), return a structured `outcome`, and rely on the existing immutability/starter triggers; `signup_profile` uses `insert ... on conflict do nothing` and trims/falls back to `Trainer` for the display name. Execute is revoked from `public`, `anon` and `authenticated` and granted only to `service_role`. The Worker talks to the database through a small `GameRepository` interface, with a real Supabase PostgREST implementation and an in-memory fake in tests; the new SQL is covered by PGlite tests in `supabase/test/player-actions.test.ts`.

Consequences: each player action is one roundtrip inside one transaction, races on tribe pick or double-hatch resolve in the database, and server tests need no Supabase project. The profile row gains `smallest_tribe_bonus boolean not null default false` for the pick-time bonus. New tables/functions added later need the same explicit revoke/grant pattern.

Status: Proposed.

## ADR-0017 — Starter hatch roll and smallest-tribe bonus (M1-6a)

Context: the starter creature and the smallest-tribe nudge must be server-authoritative, deterministic and testable, and must not alter the non-negotiable rules or authoritative timings (ADR-0010).

Decision:
- Starter roll (shared/src/starter.ts): the server builds the seed `starter:<GAME_SEED>:<userId>` where `GAME_SEED` is a Worker secret (falling back to a fixed dev seed when unset). Species is chosen uniformly from the canonical `SPECIES_IDS` order using `createRng("<seed>:species").nextInt(0, 6)`. Each stat in the fixed order `vigor, bite, guard, wits` rolls `delta = createRng("<seed>:stats").nextInt(-1, 2)` and takes `max(1, base + delta)`, so every stat is within 1 point of the species base and never below 1.
- Smallest-tribe bonus: joining the smallest tribe (ties broken by the canonical `TRIBE_IDS` order `mossborn, emberclaw, tidewalkers`) at pick time sets `profiles.smallest_tribe_bonus`; that player's starter hatches with `SMALLEST_TRIBE_BONUS.starterCare = 1` instead of 0. No energy cap/regen, action cost, battle, KO or creature-retention rule changes.
- Tribe pick response includes `nudge: { smallestTribe, counts }` computed from profile counts after the pick. Signup display name comes from JWT `user_metadata`/top-level `name`, `full_name` or `user_name`, whitespace-collapsed and capped at 40 chars, else `Trainer`.

Consequences: the same user/seed always hatches the same starter, and changing the roll order, seed format or bonus value is a rule change; the bonus is visible in the profile record and can be rebalanced without touching schema or endpoints.

Status: Proposed.

## ADR-0018 — Bundled domain-to-biome map and longest-match local lookup (M2-1)

Context: ADR-0007 requires the domain-to-biome lookup to run locally from a bundled list, with no browsing data leaving the device. M2-1 needs the ~1,000-domain map and the normalisation rules that later scout/guard actions will reuse.

Decision:
- `data/domains.json` is a plain JSON object mapping each lowercase registrable domain (no `www.`, no subdomains) to exactly one existing biome id from `shared/` (`swamp`, `bazaar`, `caverns`, `reef`, `jungle`, `highlands`). Adult, gambling, banking/finance, health-record, pharmacy, dating and fitness-tracking sites are excluded; a test blocklist guards the known offenders.
- `lookupBiome(urlOrHostname, domains = DOMAIN_BIOMES)` in `shared/src/domains.ts` is pure and makes no network calls. It accepts a full URL, a protocol-relative URL or a bare hostname, lowercases it, strips ports/userinfo/trailing dots, and rejects non-http(s) schemes, IP addresses (v4 and bracketed v6), single-label hosts and `*.localhost`. The optional second argument (record or `Map`) exists for tests and future callers; the default is the bundled JSON, re-exported as `DOMAIN_BIOMES`.
- Matching tries hostname suffixes longest-first down to two labels and returns the first map hit. Because every key is registrable and a test proves no key is a parent of another key, the first hit is the registrable domain, which handles `www.`, arbitrary subdomains and two-part TLDs (`bbc.co.uk`, `rakuten.co.jp`, `woolworths.com.au`, `cambridge.ac.uk`) without shipping a full public-suffix list. Suffix-spoof hosts such as `bbc.co.uk.evil-example.com` resolve against `evil-example.com`, never the spoofed brand.

Consequences: lookup stays correct for subdomains of listed sites and safely returns `null` ("untamed wilds") for everything unlisted; adding a public-suffix domain or a subdomain key would break the registrable-domain tests deliberately. Borderline placements (e.g. TikTok in `jungle` as video, Stripe in `caverns` as a developer API) are single-biome judgement calls Mikey can rebalance in the JSON alone.

Status: Proposed.

## ADR-0019 — Dens, den guards, scout eggs and 72h decay via SQL RPCs (M2-2)

Context: M2 needs dens and den guards written atomically (energy spend, the 3-post cap, ownership) with only the Worker able to write (ADR-0004/0012/0016), decay on the existing hourly cron, and a cacheable den-owner snapshot the extension can fetch without sending the current URL (ADR-0007). Only domains listed in `data/domains.json` (M2-1, ADR-0018) are valid den targets.

Decision:
- Schema (`0003_dens.sql`): `dens` (domain PK, biome, nullable `owner_tribe`, strength, `updated_at`), `den_guards` (den, creature unique, player, `posted_at`) and `eggs` (owner, species, domain, `found_at`) with RLS enabled, no client policies, and execute granted only to `service_role`. `creatures.is_starter` is added and the starter trigger/`hatch_starter` only claim the starter slot for starters, so non-starter creatures (hatched scout eggs, later gifts) are no longer blocked by the one-starter rule.
- Actions (`scout_den`/`guard_den` RPCs, ADR-0016 pattern): energy is spent inside the same transaction under the profile row lock, mirroring `shared/src/energy.ts` (1 per 20 min, cap 12, partial progress preserved). Scout costs 1 and returns the den, its active guards and effective strength; the Worker rolls the egg (`scout:<GAME_SEED>:<userId>:<domain>:<now>`, 25% chance, `SCOUT_EGG` in shared) and SQL enforces the cap of 1 egg per player per UTC day. Guard costs 2, requires a tribe, the player's own creature, not KO-recovering and not posted elsewhere; a post at the same den refreshes `posted_at`. At most 3 posts per player. Guarding an unowned den claims it for the guard's tribe; ownership of an owned den never changes via guarding.
- Strength and decay: a guard contributes its creature's Guard stat, fading linearly to zero over 72h from `posted_at` (`shared/src/den.ts` is the pure reference; SQL mirrors it). The hourly `decay_dens` RPC expires posts older than 72h — the creature returns home and is never deleted — recomputes strength, and unowns dens at zero strength. `den_snapshot(p_now)` returns only owned dens with an active guard.
- Endpoints: `POST /scout` and `POST /guard` (auth + per-account rate limit, ADR-0014) and public cacheable `GET /dens/snapshot` (`Cache-Control: public, max-age=600`, no URL involved). The scheduled handler runs `decay_dens` on the existing hourly decay cron when Supabase env is configured.

Consequences: changing the egg chance/cap, the guard-stat contribution or the seed format is a rule change; eggs are recorded but not yet hatchable into creatures (a follow-up needs an egg-hatch flow); guarding an enemy-owned den is allowed and does not flip ownership (flips stay with Challenge in M3).

Status: Proposed.

## ADR-0020 — Extension sign-in: identity permission, Supabase OAuth PKCE and Turnstile bridge (M1-6b)

Context: the side panel must sign players in with Supabase Auth (Google and GitHub OAuth), verify signup with Cloudflare Turnstile, pick a tribe and hatch a starter, while keeping rule 3 (nothing leaves the device before a click), rule 4 (no remote code in the extension bundle), and the manifest's minimal permission set.

Decision:
- **Permission amendment.** The owner (Mikey, 2026-12-30) approved adding the `identity` permission for `chrome.identity.launchWebAuthFlow`. The manifest permissions are now `activeTab`, `identity`, `storage`, `sidePanel`, `alarms`, `notifications`; still no `host_permissions`, no content scripts and no `<all_urls>`. Manifest tests and the e2e allow-list assert this exact set.
- **OAuth with PKCE.** `extension/src/auth.ts` builds `https://<VITE_SUPABASE_URL>/auth/v1/authorize?provider=<google|github>&redirect_to=<chrome.identity.getRedirectURL("oauth")>&code_challenge=<S256>&code_challenge_method=s256` and opens it with `chrome.identity.launchWebAuthFlow`. The S256 `code_verifier` is stored in `chrome.storage.session` while the flow runs, then exchanged at `https://<VITE_SUPABASE_URL>/auth/v1/token?grant_type=pkce` (with `apikey: <anon key>`, body `{ auth_code, code_verifier }`). The Supabase project must allow `https://<extension-id>.chromiumapp.org/*` as a redirect URL.
- **Token storage and refresh.** The access token and expiry live in `chrome.storage.session`; the refresh token lives in `chrome.storage.local` (the only auth value that survives a browser restart). The API client refreshes via `grant_type=refresh_token` when the access token is within 30 s of expiry or after a 401, retries once, and clears the session if the refresh is rejected.
- **Config via Vite env.** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL` and `VITE_TURNSTILE_SITE_KEY` are substituted at build time (`extension/src/config.ts`). If the first three are unset the panel says sign-in is not configured, shows disabled sign-in buttons, sends nothing and makes no request. Missing `VITE_TURNSTILE_SITE_KEY` only disables the signup verification step.
- **Turnstile without remote code in the bundle.** The Worker serves a tiny `GET /turnstile?redirect_uri=...&sitekey=...` page (`server/src/turnstile-page.ts`) that loads Cloudflare's Turnstile script and widget on that web page, then redirects to the validated `https://<id>.chromiumapp.org/...` redirect URL with `?token=...`. The side panel opens it through `chrome.identity.launchWebAuthFlow` (no `tabs` permission needed) and sends the token to `POST /auth/complete-signup`. The page validates the redirect host (only our own extension's `https://<id>.chromiumapp.org`, with the id taken from the Worker's `EXTENSION_ORIGIN`; no redirect is accepted when it is unset), uses the Worker's configured `TURNSTILE_SITE_KEY` over any `sitekey` query, validates the site key, and sets a nonce-based CSP. The extension bundle still contains no remote scripts (`build-safety.test.ts` unchanged).
- **Side-panel flow.** Signed out -> OAuth -> `GET /me`; `profile` null -> Turnstile signup; `tribeId` null -> tribe pick (names and colours from shared `TRIBES`); `hatchedAt` null -> hatch; then starter reveal and home (profile + creature). Reload restores state from `GET /me` when a stored session exists. No network request happens before a user click on a fresh install, and the only browsing data read remains the active tab's hostname for display.
- **Nudge follow-up.** The smallest-tribe nudge is computed after the pick, so the tribe screen only notes that the nudge comes after picking, and the hatch screen shows the returned nudge. A pre-pick highlight would need a new public server endpoint; that is deliberately left as a follow-up rather than added here.

Consequences: sign-in and signup depend on the Supabase redirect allow-list and on the Worker's `EXTENSION_ORIGIN` CORS var; the Turnstile page is a normal remote web page opened in Chrome's auth window, not extension code. The refresh token sits in `chrome.storage.local` (extension-only storage) and is removed on sign out or when a refresh is rejected. Added env var names are documented in `README.md` and `.env.example` without values.

## ADR-0021 — Side-panel scout/guard and a badge from a cached den snapshot (M2-3)

Context: M2 needs players to scout and guard the site they are on, and the toolbar badge to show who owns it, without sending browsing data (rule 3, ADR-0007) and with no `tabs` or host permission.

Decision:
- `findListedDomain` in `shared/src/domains.ts` resolves the active tab's hostname locally to its listed registrable domain (the den key) and biome; `lookupBiome` now delegates to it. Unlisted sites show "untamed wilds" and offer no actions.
- The side panel reads the active tab's hostname only after the player opens it (activeTab) and sends that one registrable domain only when the player clicks Scout or Guard.
- The service worker refreshes the public `GET /dens/snapshot` every 10 minutes (alarm) into `chrome.storage.local`; the request has no token, body or URL data. The side panel reuses a snapshot under 10 minutes old.
- Badge: when the panel opens on a tab, it sets that tab's badge from the cached snapshot: the owning tribe's initial in its colour, a grey dot for a listed but unowned den, empty for untamed wilds. Without the `tabs` permission the service worker cannot see which site a tab is on, so badges update only for tabs where the player opened the panel.

Consequences: no new permissions; the badge is per-tab and only as fresh as the last panel open on that tab. Showing the owner on every tab automatically would need the `tabs` permission, which is a privacy-rule change for Mikey to decide.

Status: Proposed.

## ADR-0023 — Whole-web direction: any site is playable, `tabs` permission on-device only, hashed long-tail dens
Context: Mikey wants every website to be part of the game, browsing itself to be play, plus dynamic events, depth, clans and world missions (2026-12-30). The original rule 3 limited play to a curated list and click-only reads.
Decision: approved by Mikey on 2026-12-30. Rule 3 now allows the `tabs` permission so the extension can see the active tab's site, processed only on the device. Any site gets a biome from an on-device classifier; long-tail dens are keyed by a peppered SHA-256 of the registrable domain; local spawns derive from hash(domain, day, server event seed) and are verified by the server on claim. The milestones are re-cut to M3 Whole web, M4 Conflict, M5 Clans and world, M6 Depth and season (see docs/PLAN.md).
Consequences: the manifest and privacy policy change in the M3 PR that adds `tabs`; the Chrome Web Store listing must justify `tabs` as single-purpose. Raw long-tail domains never reach the server; curated popular sites may still be sent by name.
Status: Accepted.

## ADR-0024 — On-device site classifier, `tabs` permission and automatic badge (M3-1)

Context: ADR-0023 makes every site part of the game. The extension needs to know which site each tab is on, and any site needs a biome.

Decision:
- `classifySite(urlOrHostname)` in `shared/src/classify.ts` runs on the device from the hostname only. Curated sites keep their hand-tuned biome (`tier: "curated"`). Every other site gets an approximate registrable domain, a biome from hostname keywords or its TLD, or a stable hash when nothing matches (`tier: "wilds"`). Sensitive hostnames (money, health, government, adult, gambling, dating, login/mail subdomains) return null and are never playable. Non-web URLs, IPs and localhost return null.
- The manifest adds `tabs` and sets `incognito: "not_allowed"`. The service worker classifies a tab's URL on activation or navigation and sets that tab's badge: tribe initial for an owned curated den, a grey dot for an unowned one, `~` for the deep wilds, empty outside the game. Only the public den snapshot is fetched; the URL never leaves the browser.
- The side panel shows deep-wilds sites with their biome; wild dens (hashed keys, server side) come in a follow-up, so actions stay on curated sites for now.

Consequences: the privacy policy now explains `tabs`. The keyword lists are v0.1 heuristics Mikey can tune; misclassifying an obscure site only changes its biome.

Status: Proposed.

## ADR-0022 — Battle sim v1: HP from Vigor, Bite vs half Guard, Wits initiative, home advantage
Context: Challenge (M3) needs the deterministic auto-battle promised in ADR-0005, reusable by the Worker (authoritative) and the extension (replay).
Decision: `shared/src/battle.ts` exports `simulateBattle({denBiome, attackers, defenders, seed})`, pure and seeded via `createRng("battle:v1:<seed>")`.
- HP = 10 + 2 x Vigor. Each round every living creature acts in Wits order (seeded tie-break), hitting a random living enemy for `max(1, round(Bite x roll - 0.5 x target Guard))`, roll in [0.85, 1.15).
- Home advantage: a species native to the den's biome gets +10% Bite and Guard.
- Defenders fight at their post freshness (1 at posting, fading over 72h like den strength), never below 25%.
- The battle ends when one side has no creature above 0 HP; after 30 rounds the defenders hold.
- Every creature brought to 0 HP is listed in `knockedOut`; callers KO them for 8h (rule 1). Nothing is deleted or transferred.
- `BATTLE` holds every number and `BATTLE_VERSION` is 1; changing either changes outcomes and is a rule change.
Consequences: Mikey approved these v0.1 numbers on 2026-12-30, to be tuned in playtesting. The Challenge endpoint (KO writes, den flip, energy) is a separate change.

Status: Accepted.

## ADR-0025 — Rate limiting moves from Workers KV to a Postgres fixed-window counter; daily Supabase keep-alive

Context: ADR-0014 counted every authenticated action with a KV read and a KV write. The Workers KV free tier allows only 1,000 writes per day, so about 17 minutes of one player at the 60/min limit (or a handful of players over a day) would exhaust it, after which KV writes fail and every protected route errors. Rule 6 forbids per-action KV writes. Separately, a free Supabase project is paused after a week without activity, which would take the game down during quiet periods before launch.

Decision:
- Migration `0004_rate_limit.sql` adds an UNLOGGED table `rate_limit_windows (key, window_start, hits)` and `rate_limit_hit(p_key text, p_window_start timestamptz, p_limit int) returns boolean`, a single `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` that counts the hit atomically (the row lock serialises concurrent isolates, so no counts are lost, unlike KV) and returns whether it is within the limit. The stored count is capped at limit + 1. `rate_limit_cleanup(p_before)` deletes old windows. All functions are `security definer`, executable only by `service_role`; RLS is on with no policies (ADR-0012).
- The Worker keeps the `RateLimiter` interface and the 60 actions / 60 s fixed window, 429 + `Retry-After` contract. `createSupabaseRateLimiter` calls the RPC once per action with key `acct:<user id>` and the window start computed from the Worker clock. `app.ts` builds it from `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (cached per isolate) instead of the `RATE_LIMIT_KV` binding; without Supabase config the route still fails closed with 500.
- Failure mode: if the RPC errors, returns a non-boolean or takes longer than 1.5 s, the request is judged by an in-isolate memory limiter with a budget of 10 actions per account per window (never above the normal limit), and `rate_limit_fallback` is logged at warn. A database blip keeps play going at a reduced rate instead of blocking everyone or lifting the limit. `createMemoryRateLimiter` is also what tests use.
- Cron (`server/src/scheduled.ts`): the hourly tick (`0 * * * *`) runs den decay and then `rate_limit_cleanup(now - 1h)`; the daily tick (`0 0 * * *`) calls `keep_alive(p_source)`, which upserts the single row of `public.heartbeat`, a real write that keeps the project active even if decay is ever removed or no one plays. Each step is isolated: a failing step is logged as `cron_step_failed` and does not skip the next.
- KV is removed entirely: the `[[kv_namespaces]]` binding and `RATE_LIMIT_KV` are gone from `wrangler.toml`, `ServerEnv` and the README. Audit of other KV use: none. The den snapshot (`GET /dens/snapshot`) is not cached in KV; it is served from Postgres with `Cache-Control: public, max-age=600` and cached by the extension in `chrome.storage` (ADR-0021), so it costs zero KV writes.

Consequences:
- Free-tier budget: each action costs one extra Worker subrequest (well inside the 50-per-request limit) and one small PostgREST call (~tens of ms of added latency per action, about 100 bytes of egress). The Supabase free plan has no per-request quota (limits are database size and egress); storage is bounded by the hourly cleanup to at most about 60 rows per active account (~6k rows for 100 players, ~100 bytes each), and the unlogged table writes no WAL. Cron adds 25 database writes per day.
- Counts are exact across isolates and edge locations (stronger than KV's eventual consistency). Unlogged means a Postgres crash resets the current minute's counters, which only briefly loosens throttling.
- Rate limiting now depends on Supabase availability; the bounded fallback limits the blast radius, and every gameplay route already depends on Supabase anyway.
- Deploy: apply migration 0004 before deploying the Worker; the KV namespace created for ADR-0014 can be deleted (`wrangler kv namespace delete`).
- If action volume ever outgrows this (thousands of concurrent players), the interface allows moving to Durable Objects or Cloudflare's rate-limiting binding without touching routes.

## ADR-0027 — Wild dens on any site: `wilds:<biome>:<peppered hash>` den keys (M3-2)

Context: ADR-0023/0024 make every site part of the game, but the server's scout/guard accepted only domains in `data/domains.json`. Long-tail domains must never reach the server (rule 3), so their dens need a key the device computes and the server can store without learning the site. The server cannot classify a hash, so the den's biome (which decides the scout egg species and, later, battle home advantage) must come from somewhere it does not have to trust blindly.

Decision:
- **Den keys** (`shared/src/den-key.ts`). Curated sites keep their plain registrable domain. Every other site's key is `wilds:<biome>:<hex>`, where `hex = SHA-256(WILDS_PEPPER + registrableDomain)` and `biome` is `classifySite`'s keyword/TLD/hash biome. `denKeyFor(site)` computes it with WebCrypto on the device; `parseWildDenKey` is the strict parser (exact `^wilds:(swamp|bazaar|caverns|reef|jungle|highlands):[0-9a-f]{64}$`, no trimming or case folding).
- **Pepper.** `WILDS_PEPPER = "wildweb:wilds-den-pepper:v1:"` (`WILDS_PEPPER_VERSION = 1`) is public: it ships in the bundle. It only defeats ready-made SHA-256 tables of domain names; anyone with the bundle can hash a candidate list and test it against the snapshot. That is the honest limit of a hashed key and is stated in the privacy policy. Test vectors pin the pepper and input format, because changing either re-keys every wild den.
- **Biome is part of the key.** Two alternatives were rejected. (a) Server-side biome from a hash bucket, and (b) making the wilds biome a pure function of the hash in `classifySite`, both throw away keyword biomes: a knitting shop would be a reef or a jungle at random, and (a) would also make the server disagree with what the panel shows. Instead the device puts its classifier's biome in the clear inside the key, and the server reads the biome from the key, never from a separate claim. A client that lies about the biome does not change the real site's den: it addresses a different key that no honest client computes, a "ghost" den nobody else will ever see, guard or challenge. That is no more power than sending a random well-formed hash, which the server can never rule out for any hashed scheme, and choosing a biome buys nothing a curated site of that biome would not (egg species are per biome; the daily egg cap is per player). Honest clients run the same bundled classifier, so every honest player lands on the same key for the same site.
- **Server.** `POST /scout` and `POST /guard` take `denKey` (the old `domain` field is still read as an alias). `resolveDenKey` accepts a listed curated domain (normalised) or a strictly valid wild key, returning the biome from the list or the key; anything else is `400 invalid_domain` before any energy is spent. Keys go into the existing `dens.domain` / `den_guards.den_domain` / `eggs.domain` text columns; the egg roll seed uses the key.
- **Schema** (`0005_wild_dens.sql`). Check constraints make every `dens.domain` either a lowercase hostname-shaped domain or a well-formed wild key, and force a wild den's `biome` column to equal the biome in its key. `decay_dens` now also deletes wild dens with no owner and no guard rows (`dens_pruned` in its result, logged by the cron), so scouting obscure or ghost keys cannot grow the table or the hourly loop without bound; curated dens (a bounded list) keep their rows.
- **Snapshot.** Unchanged query: `den_snapshot` returns only owned dens with an active guard, now including wild keys (`{domain: <key>, ownerTribe}`), so its size tracks held dens, not sites visited.
- **Extension.** The side panel computes `denKeyFor` once per open, sends only the key on Scout/Guard, and shows the real domain locally; the "Wild dens open soon" placeholder is gone and wild sites get the same actions as curated ones. `badgeFor(site, denKey, snapshot)` looks the key up in the cached snapshot: an owned den (curated or wild) shows the owning tribe's initial, an unowned curated den a grey dot, an unclaimed wild site `~`. The service worker now loads the snapshot for wild tabs too and hashes the tab's domain locally (`siteBadge`).

Consequences: retuning the classifier's keyword lists moves affected sites to a new key (their old den is orphaned and fades within the 72h decay, then is pruned), so keyword edits are cheap but not free; changing the pepper re-keys every wild den the same way and should bump `WILDS_PEPPER_VERSION`. The visible biome narrows a dictionary attack by a factor of about six, which is negligible next to the public pepper. Ghost dens are possible but invisible to honest players and bounded by energy, the per-account rate limit and pruning. Pre-0027 extension builds keep working for curated sites through the `domain` alias.

Status: Accepted.

## ADR-0029 — Bundled pixel-art asset set, typed manifest and pipeline

Status: Accepted.

- **Context.** The side panel showed creatures, biomes and tribes as text and a colour dot. Mikey chose a cosy 16-bit pixel-art style (concept art in the project workspace). Art must not add remote code or requests (ADR-0008), must stay small, and must keep up with the ids in `shared/`.
- **Asset set.** `extension/public/art/` ships one PNG per id: `creatures/<speciesId>.png` (48×48, transparent, ≤24 colours), `tribes/<tribeId>.png` (32×32, transparent, ≤16 colours) and `biomes/<biomeId>.png` (192×64 3:1 banner, ≤32 colours). Total about 87 KB, budget 600 KB. Vite copies them to `dist/art/`; the panel loads them by relative path, so there is no network request and no new permission.
- **Generation and pipeline.** Sources are generated in-house as high-res images (chroma-key backgrounds for sprites/emblems) and turned into true low-res pixel art by `scripts/art/build-art.sh` (ImageMagick 7): trim, square-pad, box-downscale, 1-bit alpha, quantise without dither. Box filtering averages each generated "pixel" block, which proved cleaner than point sampling for generated art whose pixel grid is not exact. Sources are not committed (MBs each); `docs/ART.md` records the prompts and steps so any asset can be regenerated.
- **Typed manifest.** `extension/src/art.ts` exports `CREATURE_ART`, `BIOME_ART`, `TRIBE_ART` as `Record<Id, string>` (a new id without art fails typecheck), `ART_SIZES` and `pixelArt(src, kind, scale)`, which builds a decorative (`alt=""`, `aria-hidden`) image at an integer scale. `extension/test/art.test.ts` checks every species, biome and tribe id in `shared/` maps to an existing PNG of the declared size, sprites/emblems carry alpha, no unreferenced file ships, and the 600 KB budget holds.
- **Display.** All art uses `image-rendering: pixelated`. The panel shows the tribe emblem beside the player's name, in the tribe picker and on a scouted den's owner line; the biome banner heads the site card; the creature sprite sits on the creature card (2×) and the hatch reveal (3×). Text stays the source of meaning; art is decoration.
- **Licensing.** All assets are generated in-house for Wildweb and project-owned; adding third-party art requires recording its licence in `docs/ART.md`.
- **Consequences.** New species/biomes/tribes need an art asset in the same PR (enforced by types and tests). Animation frames, egg/KO variants and a world-map view are follow-ups; they should reuse the same sizes, palette anchors and pipeline.

## ADR-0026 — Closed-alpha distribution: Edge Add-ons (free) plus a pinned-id load-unpacked zip for Chrome until the Chrome Web Store in March 2027

Context: the budget is $0 until March 2027 (rule 6). The Chrome Web Store charges a one-time $5 developer fee; Microsoft Edge Add-ons is free. Sign-in depends on the extension id twice: Supabase only redirects to allow-listed `https://<id>.chromiumapp.org/*` URLs, and the Worker only grants CORS and Turnstile redirects to `EXTENSION_ORIGIN`. An unpacked extension's id comes from its folder path, so without a fixed id every Chrome tester would get a different id and sign-in would fail. The store build cannot carry a manifest `key` (Edge assigns its own id).

Decision:
- Edge testers install from Edge Add-ons, listed as Hidden during the closed alpha (`docs/store/edge-listing.md`). Chrome testers load an unpacked zip (`docs/TESTERS.md`) until Mikey pays the $5 Chrome Web Store fee in March 2027.
- `pnpm package:extension` (`scripts/package-extension.ts`, Node 24 type stripping, no new dependencies) builds the production bundle from build-time env only and writes `dist/wildweb-extension-v<version>.zip` (Edge upload, no `key`) and, when `WILDWEB_CHROME_EXTENSION_KEY` is set, `dist/wildweb-extension-v<version>-chrome-testers.zip` whose manifest carries that public key. It refuses missing or non-https `VITE_*` values, a Supabase secret or `service_role` key in the extension env, a manifest/package version mismatch, source maps, `.env` and `.pem` files, and writes deterministic zips with `manifest.json` at the root. `--allow-unconfigured` makes a clearly named `-unconfigured` zip for package checks only.
- `pnpm extension:key` creates the tester RSA key once in `.keys/` (gitignored, to be backed up) and prints the public key, the extension id, the origin and the Supabase redirect URL. A Playwright e2e loads the unzipped tester build in Chromium and checks the id and `chrome.identity` redirect match the key.
- The Worker's `EXTENSION_ORIGIN` accepts a comma-separated list; invalid entries are ignored (fail closed). CORS and the Turnstile bridge accept any listed id.
- The Worker sends a new Supabase secret key (`sb_secret_...`) on the `apikey` header only and keeps the bearer header for legacy `service_role` JWTs (repository and RPC client alike), since new Supabase projects issue the new keys and Supabase retires the legacy ones in early 2027.
- The manifest declares the bundled 128px icon.
- `docs/DEPLOY.md` is the step-by-step free-tier deployment (Supabase with all migrations before the Worker, Cloudflare Worker secrets with no KV, Turnstile, OAuth providers, packaging, Edge id wiring, smoke test), marking what Mikey clicks and what scripts do. No tooling submits to a store or creates accounts.

Consequences: two extension ids to allow in Supabase and the Worker. Chrome testers get no automatic updates and must reload a new zip each release. The Chrome Web Store listing in March 2027 gets its own id (or keeps the tester id if the store accepts the tester key; check at the time), which is one more `EXTENSION_ORIGIN` entry and redirect URL. The `.keys/` file is the only way to keep the tester id, so losing it means testers reinstall.

## ADR-0028 — Full-page Hub with a PixiJS pixel-art world map, deterministic den placement and on-device fog of war

Context: the side panel is too small for the "real world map" in the design notes (World map design). Players need one place to see the whole web as a world: six biome continents, the famous sites as cities, every den in its biome, tribe territory, and their own exploration. It must look the same for every player, scale to millions of dens later, keep browsing on the device (rule 3) and ship no remote code (rule 4).

Decision:
- **Hub page.** `extension/src/hub.html` + `src/hub/*` is a full-page extension page, opened from the side panel's "Open the Hub" button with `chrome.tabs.create(chrome.runtime.getURL("hub.html"))`. Tabs: Map (live), Creatures, Dex, Clan, Missions (placeholders). No new permission.
- **World generator in shared.** `shared/src/worldmap.ts` generates a fixed 256x160-tile world from `WORLD_SEED = "wildweb-world-v1"`: six continents laid out like the concept art (swamp, bazaar, caverns over reef, jungle, highlands), each an ellipse with a seeded value-noise coastline; reef is an archipelago, swamp has pools, highlands lakes. `sampleWorldTile(x, y)` is pure per tile; `generateWorld()` builds and caches the grid. A test pins a checksum of the grid: changing the generator moves every den, so it needs a new seed version.
- **Deterministic den placement.** `placeDen(denKey, biome)` seeds `createRng("den:v1:<seed>:<biome>:<key>")`, samples points in the continent's bounding box until one is dry inland ground of that biome (`isDenGround`), with a ring-search fallback. Same key, same spot, always inside the right continent, on any client or the server. It takes any den key (ADR-0027). `biomeOfDenKey` reads the biome of a curated domain from the list and of a `wilds:<biome>:<hash>` key from the key itself; `denKeyPosition(key)` places any den from its key alone, so the server and every client agree without knowing a long-tail domain.
- **Landmark cities.** `LANDMARKS` hand-places 24 headline curated sites (four per biome, e.g. github.com = Forkdeep, wikipedia.org = Lorepeak) at fixed tiles; tests check each is on its own biome's dry land. `mapPositionFor(key, biome)` returns the landmark spot or `placeDen`. Every other curated site is placed by `placeDen`.
- **Rendering.** PixiJS v8 is bundled (dependency `pixi.js`, its own ~330 kB chunk loaded only by the Hub; total extension JS ~0.6 MB). Tiles are drawn procedurally as 8x8 pixel art from biome palettes and small sprites (`src/hub/tileart.ts`), baked once into 64-tile canvas chunks with nearest-neighbour scaling. Pan (drag, arrows), zoom (wheel around the cursor, double-click, +/- buttons, reset) with clamped camera maths in `src/hub/camera.ts`. Level of detail: the world view shows tribe territory tint (den influence aggregated into 4-tile blocks, `territoryGrid`) and landmark keeps; the close view (>= 16 screen px per tile) shows each den as a banner in its tribe's colour, with landmark names from 7 px per tile.
- **CSP.** MV3 pages forbid eval. Pixi v8 generates some shader/uniform sync code with `new Function`; `import "pixi.js/unsafe-eval"` (despite its name, Pixi's module *for* no-eval environments) swaps all of those for polyfills. A small Vite plugin (`pixiNoEval` in `vite.config.ts`) also stubs the original generator modules, so the shipped bundle contains no `eval`/`Function(` at all and the existing build-safety test stays strict. The Playwright e2e opens the Hub from the side panel, proves the page's CSP blocks script execution without `'unsafe-eval'`, and waits for the map to render (WebGL in headless Chromium; Pixi falls back to its canvas renderer otherwise).
- **Art reuse.** The map legend shows the tribe emblems and, on hover, the biome banner of the continent under the cursor from the bundled art manifest (`src/art.ts`, ADR-0029), as DOM images with `image-rendering: pixelated`; the map itself stays procedural.
- **Ownership data.** The map uses the cached den snapshot from `extension/src/dens.ts` (refreshing it only when the API is configured and the cache is stale, as the side panel does). No new server endpoint. Snapshot keys are den keys: curated and wild dens are both drawn; anything unparseable is skipped.
- **Fog of war, on-device only.** The service worker, which already classifies each tab's URL on the device (ADR-0024), calls `recordVisit` (`extension/src/fog.ts`): it computes the site's den key locally (`denKeyFor`) and reveals a round patch of 4x4-tile cells around that key's map spot (radius 3 cells for curated dens, 2 for wild dens). Only a fixed-size bitset of revealed cells (64x40 = 320 bytes, base64 in `chrome.storage.local["wildweb.fog"]`) is stored: no domain, URL, time or count. Records over 1,024 chars, malformed or from another grid size reset to dark. Writes happen only when a cell changes and are serialised. Nothing is sent to the server; neither domains nor den keys are stored, only revealed cells.

Consequences: no new permissions or endpoints; the privacy policy draft now mentions the fog grid. The Hub adds ~0.5 MB of bundled renderer code, loaded only on the Hub page. For scale (millions of dens), map data will move to server-aggregated quadtree tiles cached in KV/R2 that the client loads per visible tile, replacing the client-side snapshot aggregation; the generator, `placeDen` and `LANDMARKS` stay the shared source of truth so server and client agree on positions. Follow-ups: Blight fog and clan banners on tiles, day/night, named local reverse lookup of your own visited sites.

Status: Accepted.

## ADR-0030 — Wild encounters, server-verified catching and the dex (M3-3)

Context: browsing should feel like exploring (ADR-0023): some sites have a wild creature to catch. Rule 3 forbids telling the server which sites a player browses, rule 2 makes the server the authority on what a player gets, and rule 6 caps storage and writes. There are six species, one native per biome (ADR-0017), so rarity has to come from where a species appears, not from new species.

Decision:
- **Spawn = pure function of public inputs** (`shared/src/encounter.ts`). `rollSpawn({playerId, denKey, biome, slot})` seeds the shared RNG with `spawn:v1:<playerId>:<denKey>:<slot>`, where `slot = floor(now / 1h)` (UTC hours). 30% of (site, hour) pairs spawn for a given player; the tier is weighted common/uncommon/rare 70/25/5 on curated dens and 55/33/12 on wild dens ("deep wilds have rarer spawns"); the species is picked from the biome's spawn table. Each biome's native species is its common spawn, two neighbours are uncommon and one far-off species is rare; every species is common in one biome, uncommon in two and rare in one, so a full dex needs travel. Den keys are ADR-0027 keys, so a long-tail domain is never used or sent. Known test vectors pin the seed format and RNG so client and Worker cannot drift. Spawns are per player, so players do not compete for one creature.
- **Seeing is local.** The side panel computes the current tab's spawn from `GET /me`'s `userId` and the den key it already computes; nothing is sent until Catch. "Seen" is therefore recorded at the catch attempt, never on browsing.
- **Catch is server-authoritative.** `POST /encounter/catch {denKey, slot?}` (auth + the per-account rate limit, ADR-0025) resolves the key like scout/guard (`400 invalid_domain`), accepts the current slot or, during the first 2 minutes of an hour, the previous one (so a press just after the hour still counts), recomputes the spawn for the authenticated player (`404 no_spawn` if none), then rolls success from `catch:v1:<GAME_SEED>:<player>:<key>:<slot>` (common 80%, uncommon 55%, rare 30%), which the client cannot compute, so it cannot skip attempts it would lose. Caught creatures get the species' base stats ±1 (the starter roll, ADR-0017), care 0, `is_starter = false`.
- **Database rules** (`0006_encounters.sql`, `attempt_catch` RPC under the profile row lock): one attempt per (player, den key, slot) (`409 already_attempted`), at most 30 attempts per player per UTC day (`409 catch_cap`), roster cap 200 creatures (`409 roster_full`; catching is refused, nothing is ever deleted), then 1 energy (the shared energy model; `409 insufficient_energy`, attempt not recorded so it can be retried). Refusals spend nothing. Success and escape both cost energy and count as an attempt. `encounter_attempts` rows are deleted by the hourly cron after 48h; `player_dex (player, species, times_seen, first_seen_at, times_caught, first_caught_at)` is the lasting record. Both tables have RLS on, no policies, service-role only (ADR-0012); keys are checked against the same format as dens.
- **Dex.** `GET /me/dex` returns all six species in canonical order with `seen`/`caught`/counts plus totals; `player_dex_list` merges recorded rows with owned creatures, so the starter (and later hatched eggs) count as caught without a backfill.
- **Panel.** When the current site has a spawn, an encounter card shows the sprite (`CREATURE_ART`, idle bob, wobble while the catch is in flight, shrink on catch, dash away on escape; no motion under `prefers-reduced-motion`), the rarity and an odds hint, and a Catch button; the result is shown on the card. A collapsible Dex lists species with black silhouettes (`filter: brightness(0)`) and `???` for unseen ones. The panel redraws when the hour turns. With a growing roster the site card now offers Guard for at most 5 creatures (posted first, then highest Guard, KO last) and shows a roster count. No badge hint (not required).

Consequences:
- Abuse: a modified client can address "ghost" wild keys (ADR-0027) and search locally for keys with rare spawns, then catch them. It cannot fake a spawn, an outcome or stats, and it is bounded by 30 attempts/day, energy (1 per 20 min) and the rate limit, so the gain is choosing rarer targets, not more creatures. If that matters later, a daily server-published event seed can be mixed into the spawn seed (the client fetches it once a day, still sending no URL).
- Budget: about 2 RPC calls per catch, no KV. Storage is bounded: attempts ≤ 30/player/day kept 48h, dex ≤ 6 rows/player, creatures ≤ 200/player.
- Tuning (spawn chance, weights, catch chances, cost, caps, grace) lives in `ENCOUNTER`, `TIER_WEIGHTS`, `CATCH_CHANCE` and `SPAWN_TABLES`; changing the spawn seed, slot length, weights or tables changes which creature every player sees and is a rule change. New species slot into the tables. Deploy: apply migration 0006 before the Worker.

Status: Accepted.

## ADR-0031 — Challenges: server-seeded battles, 8h KO, den flips and a 10-minute flip cooldown (M4-1)

Status: Accepted.

Context: M4 needs players to attack a den another tribe holds with their creatures, using the approved battle sim (ADR-0022), with rule 1 intact (KO and 8h recovery; nothing killed, deleted or stolen) and rule 2 (the server decides everything). Den writes are Postgres functions called over PostgREST (ADR-0016/0019), but the sim is TypeScript in `shared/`, so the battle cannot run inside the database transaction.

Decision:
- **Endpoint.** `POST /challenge {denKey, creatureIds, requestId}` (auth + the per-account rate limit, ADR-0025), in its own route module (`server/src/challenge.ts`, `registerChallengeRoutes`) behind a `ChallengeRepository` interface (`prepareChallenge`, `applyChallenge`), like encounters (ADR-0030). `denKey` is resolved like scout/guard (curated domain or `wilds:` key, ADR-0027). `creatureIds` lists 1-3 distinct creature ids; `requestId` is 8-64 of `[A-Za-z0-9_-]`, a fresh random id per attempt (the extension uses `crypto.randomUUID()` and reuses it only when retrying the same attempt after a network error). Malformed requests are 400 before any database call.
- **Two-phase, optimistic transaction.** `challenge_prepare` (migration `0007_challenge.sql`) validates and returns the combatants without spending energy. The Worker builds the battle input (defenders fight at their post freshness, `postStrengthAt` = 1 fading to 0 over 72h, floored at 25% by the sim) and runs `simulateBattle` with a **server-generated seed: 128 random bits** (`crypto.getRandomValues`; never derived from `GAME_SEED`, because the seed is stored and returned for replays). `challenge_apply` then, in one transaction, locks the attacker's profile, the creatures (attackers and expected guards, by id) and the den (the same creature-then-den order as `guard_den`/`decay_dens`), re-runs every check, and confirms the den is exactly as the Worker saw it (same owner, same guard ids and `posted_at`). If not it returns `stale` and writes nothing; the Worker re-prepares and re-fights once, then answers `409 conflict`. Apply also rejects a result the battle could not have produced (`invalid_result`: a KO outside the battle, an attacker win with a guard standing or no attacker standing, a defender win with every guard down).
- **Rules checked (both phases).** Profile and tribe exist; the den is held (`den_unowned` otherwise: guard it to claim it) and not by the attacker's own tribe (`own_den`); the den did not flip in the last **10 minutes** (`den_cooldown`, 409 with `Retry-After`); the attacker started no challenge in the last **5 seconds** (`throttled`, 429 with `Retry-After`, an anti-spam floor under energy and the 60/min account limit); each creature is the player's own (`creature_not_found`), not recovering (`creature_ko`) and not posted (`creature_posted`), after expired posts are sent home; and the player's posts plus the attackers fit the **3-post cap**, because a win posts the survivors (`post_cap`: bring fewer). Energy (**3**, `ACTION_COSTS.challenge`) is charged only in apply, only when the battle is applied.
- **Defenders.** The den's active guards (posted under 72h ago) whose player belongs to the owning tribe. Guards another tribe posted on that den (allowed by ADR-0019) do not fight and are untouched.
- **Results.** Every creature the sim knocked out, on either side, gets `status = 'ko'`, `ko_until = now + 8h` (`KO_RECOVERY_MS`). Knocked-out guards are removed from `den_guards` and are home recovering; no creature row is ever deleted or changes owner. Attackers win only when every defender is down: the den flips to the attacker's tribe, `dens.flipped_at = now`, and the attacking creatures still standing are posted there as new guards (fresh post, full strength). Otherwise the den stays; surviving attackers go home and surviving guards keep their post. A held den with no active owner-tribe guard falls to any challenge (the sim gives the attackers a 0-round win).
- **KO recovery computed on read.** A `ko` creature whose `ko_until` has passed is healthy everywhere without a write or cron: the SQL checks compare `ko_until` with now, and `GET /me` returns each creature with its effective `status`, `koUntil` and `koRemainingMs` (`koStateAt` in `shared/src/challenge.ts`). A new check constraint makes every `ko` row carry a `ko_until`, so nothing can be stuck forever.
- **Idempotency.** `battles` is unique on `(attacker_id, request_id)` and both phases look the id up first under the profile lock, so a double-submit or a retry resolves once, charges once, and later calls return the stored battle with `replayed: true`.
- **Battle record and log.** One `battles` row per applied challenge: attacker, attacker tribe, defender tribe, den key, winner, flipped, request id, seed, the combatant snapshot (species, stats, post freshness) and the KO list; about 0.5-1 KB, kept **28 days** (hourly `battle_cleanup` on the decay cron) for replays and clan war scoring. The full log is not stored: seed + snapshot replay it exactly (`toStoredBattleInput`, tested). The response carries a compact log (`toBattleLog`): fighters (attackers then defenders, with species and max HP) and hits as `[round, actor, target, damage, hpAfter]` tuples, plus winner, flip, owner, KO list, `koUntil`, `cooldownUntil` and energy.
- **Extension.** On a den held by another tribe (from the last scout or the cached snapshot) the site card shows Challenge; the picker lists up to 12 of the player's creatures (rosters reach 200, ADR-0030): healthy ones strongest first, then KO'd ones greyed with a countdown, then posted ones disabled; up to 3 can be picked. The result is replayed as pixel sprites with HP bars and hit numbers, one round every 450 ms, skippable, then the outcome. Home shows the starter plus recovering creatures (up to 4 cards) greyed with time left, refreshed every 30 s. The panel patches the scouted den from the result rather than spending energy on a re-scout.

Numbers (all in `CHALLENGE` / `ACTION_COSTS` / `KO_RECOVERY_MS` in `shared/`): 1-3 attackers, 3 energy, 8h KO, 10-minute flip cooldown, 5-second per-player challenge interval, 28-day battle retention, 450 ms replay round.

Alternatives rejected: running the sim in SQL (a second implementation to keep identical to `shared/battle.ts`); pessimistic locking across two RPCs (PostgREST calls cannot share a transaction); KO-ing every creature on the losing side (the sim already says who fell, and a creature still standing at the 30-round limit did not lose a fight); a per-player newcomer shield (dens are tribe-owned, so the flip cooldown is the anti-flip-flop measure instead).

Consequences: changing a number or the defender rule is a rule change. A challenge costs three Worker subrequests (rate limit, prepare, apply), four on a stale retry. A busy den can make an attacker see `409 conflict` after two changes in a row; that is rare and harmless (no energy spent). Follow-ups: `guard_den` still lets a player post on another tribe's den (ADR-0019); with challenges live it should probably refuse that (`enemy_den`), a rule call for Mikey. Clan war scoring can read `battles` by den and time.

## ADR-0032 — Firefox support from the same codebase: generated Firefox manifest, sidebar adapter, AMO package

Status: Accepted.

Context: Wildweb should run in current desktop Firefox and be publishable on Firefox Add-ons (AMO, free), without forking the code or weakening Chrome/Edge (ADR-0026). Facts checked on MDN and Extension Workshop on 2026-12-30:
- Firefox has no `chrome.sidePanel`; its sidebar is the `sidebar_action` manifest key plus the `sidebarAction` API, and `sidebarAction.open()`/`toggle()` may only be called from a user-action handler ([sidebar_action](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action), [sidebarAction.open](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/open), [Chrome incompatibilities](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Chrome_incompatibilities)).
- Firefox does not support `background.service_worker`; MV3 uses `background.scripts` as a non-persistent event page, and `background.type: "module"` works from Firefox 112. Chrome only ignores `scripts` in MV3 from Chrome 121, below our `minimum_chrome_version` 116, so one combined manifest is not safe ([background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background), browser-compat-data).
- MV3 add-ons must declare `browser_specific_settings.gecko.id`; new AMO add-ons (since 3 Nov 2025) must declare `gecko.data_collection_permissions`; the built-in consent prompt exists from Firefox 140 desktop, so `strict_min_version: "140.0"` avoids a custom consent screen ([browser_specific_settings](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings), [built-in data consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)).
- `identity.getRedirectURL()` is derived from the add-on id: `https://<sha1 hex of the id>.extensions.allizom.org/<path>` (Firefox `toolkit/components/extensions/child/ext-identity.js`), and `launchWebAuthFlow` rejects a URL whose `redirect_uri` query parameter does not start with that base ([identity](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/identity)).
- Extension pages have the origin `moz-extension://<uuid>`, where the UUID is random per browser instance, not the add-on id ([web_accessible_resources](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/web_accessible_resources)).
- Firefox supports promises on the `chrome.*` namespace in MV3 since Firefox 106 (bug 1711570), and `action` badges per tab (109+), `storage.session`, `alarms`, `notifications`, `incognito: "not_allowed"`.
- AMO needs the source code and build steps for bundled/minified packages ([source code submission](https://extensionworkshop.com/documentation/publish/source-code-submission/)).

Decision:
- **One bundle, two manifests.** `extension/public/manifest.json` stays the Chrome/Edge manifest and the single source. `extension/build/firefox-manifest.ts` (`toFirefoxManifest`) derives the Firefox one: `service_worker` becomes `background.scripts` (same file, `type: module`); `side_panel` becomes `sidebar_action` with the same `sidepanel.html` (`open_at_install: true`); the `sidePanel` permission and `minimum_chrome_version` are dropped; every other permission, `incognito: not_allowed` and the absence of host permissions and content scripts are kept; `browser_specific_settings.gecko` gets `id: "wildweb@nordicnode"`, `strict_min_version: "140.0"` and `data_collection_permissions.required: ["authenticationInfo", "personallyIdentifyingInfo", "browsingActivity"]`, matching the privacy policy (sign-in to an account game, the email Supabase Auth stores, the den key sent on an action). Nothing is optional.
- **Build target.** `pnpm build:firefox` (`WILDWEB_BROWSER=firefox vite build`) writes `extension/dist-firefox/` through a Vite `writeBundle` plugin that rewrites only `manifest.json`, so the Hub page (`hub.html`, PixiJS with the `pixiNoEval` stubs from ADR-0028) and everything else are byte-identical to the Chrome build (tested). No compile-time browser flag exists.
- **Adapter.** `extension/src/platform.ts` isolates the one runtime difference: `registerPanelOpener` (called at the top level of `background.ts`, so the event page re-registers it on every wake) adds an `action.onClicked` listener that calls `sidebarAction.toggle()` (fallback `open()`) synchronously when there is no `sidePanel`; `enablePanelOnActionClick` calls `sidePanel.setPanelBehavior` on Chrome/Edge as before. Detection is by feature, not user agent. Everything else keeps using `chrome.*` with promises. The welcome notification says "sidebar" in Firefox.
- **Sign-in.** The OAuth and Turnstile code is unchanged: Supabase's authorize URL carries `redirect_to` (not `redirect_uri`) and the Turnstile URL's `redirect_uri` starts with `getRedirectURL()`, which passes Firefox's check (tested). Supabase must allow `https://73441118ccf85890cd13400f9d9d8e1fc715c8b3.extensions.allizom.org/**` (sha1 of `wildweb@nordicnode`).
- **Server.** New optional Worker setting `FIREFOX_EXTENSION_ID` (comma-separated Gecko ids, validated as email-style or GUID). When set, the Turnstile bridge also accepts `https://<sha1(id)>.extensions.allizom.org/...` (computed with WebCrypto, exact host, https, no port), and CORS answers any well-formed `moz-extension://<uuid>` origin. Unset, Firefox is refused (fail closed) and Chrome/Edge behaviour is unchanged. Allowing every `moz-extension` origin is a deliberate trade-off: the per-install UUID cannot be allow-listed, only extensions can have that scheme (web pages cannot), and the API authenticates with bearer tokens, not cookies, so CORS here is not what protects accounts; any other extension could reach the API with host permissions anyway. Host permissions for our API were rejected because rule 3 forbids host permissions.
- **Packaging.** `pnpm package:extension` also writes `dist/wildweb-extension-v<version>-firefox.zip`: the checked Chrome/Edge file set with only `manifest.json` replaced, and logs the add-on id and redirect host. `pnpm lint:firefox` runs Mozilla's `web-ext lint` (new dev dependency `web-ext`) on `dist-firefox/`; `extension/test/firefox.test.ts` builds both targets, compares them and requires 0 lint errors and no warnings beyond three reviewed ones: `sidePanel.setPanelBehavior` unsupported (feature-detected), `innerHTML` writes inside bundled PixiJS chunks, and the Firefox-for-Android minimum-version notice (desktop only).
- **Distribution.** Closed alpha: AMO "On your own" (unlisted, free signing, an `.xpi` testers keep) or a temporary `about:debugging` load; listed at launch. `docs/store/amo-listing.md` holds the listing, data-collection answers, source-zip and reviewer build steps.

Consequences: the add-on id `wildweb@nordicnode` is permanent (listing and redirect host depend on it). Firefox 139 and older and Firefox for Android cannot install it. The Worker needs `FIREFOX_EXTENSION_ID` and Supabase one more redirect URL before Firefox players can sign in. Any future Chrome-only API (offscreen, `sidePanel.open`, `identity.getAuthToken`) needs a branch in `platform.ts` and a Firefox equivalent or graceful absence; the lint test flags unsupported APIs. CI runs the Firefox build and lint through `pnpm test` with no workflow change; Firefox itself is not driven in CI (Playwright e2e stays Chromium), so a manual Firefox smoke test (DEPLOY.md step 9) is part of each release.

## ADR-0033 — Procedural creatures: 50 base sprites cut into snap-together parts, genomes, breeding and a runtime composer
Status: Accepted

Context: the depth phase wants hundreds of dex cells, hybrids, mutations and variants (living-world design 3.1), but hand-drawing every combination is impossible on a $0 budget, and whole-image blends of two sprites read as mush at 48 px.

Decision:
- **Bases.** 50 base creatures (8 per biome + 2 rare: Ember Drake, Aurora Stag), generated in-house with Hark's image tool in one fixed pose (side view facing right, slight 3/4, standing on a ground line), downscaled with the ADR-0029 sprite step and committed at 48x48 in `scripts/art/creature-bases/` (sources are not committed). Body types: 26 quadruped, 6 avian, 6 aquatic, 7 insectoid, 4 serpent, 1 biped.
- **Skeleton and slots** (`shared/src/creature-skeleton.ts`, docs/ART.md): slots `body`, `head`, `crest` (ears/horns/antlers/frill/gills/antennae), `frontLimbs`, `backLimbs`, `tail`, `wings` (insect/membrane wings, dorsal fins, back spines, humps), plus procedural `eyes` and `pattern`. Draw order back to front: wings, tail, back limbs, body, front limbs, head, crest, eyes.
- **Slicing** (`scripts/art/build-creature-parts.ts`, guides in `data/creature-bases.json`): hand-tuned rects per base assign pixels to slots; each child part records its anchor (centroid of the seam where it met its parent) and each parent records the matching socket, so parts from any bases snap anchor-to-socket. Children copy 2 px of the parent's non-outline pixels under the seam to hide joins; the base's own eye is erased from the head. Bodies without a slot get a default socket from the skeleton fractions, snapped to the body.
- **Palette-indexed atlas.** Every pixel is stored as (channel, shade): outline / primary / secondary / accent, 8 shades by OKLab lightness, grey value `channel*64 + shade*8` in a 256x502 grey+alpha PNG (`extension/public/art/parts/creature-parts.png`, ~48 KB, 246 parts) with rects, anchors, sockets, kinds, name syllables and each base's natural ramps in `data/creature-parts.json` (~55 KB). One palette paints every part, so a creature from five bases reads as one animal; a founder genome (all parts from one base, natural palette) reproduces the base sprite.
- **Genome** (`shared/src/creature-genome.ts`, about 250 bytes of JSON): base id per slot, eye style (6), palette = 3 swatch ids (36 biome swatches, 4 shiny swatches, or a base's natural ramps), hue step (12 x 30deg, a mutation), pattern (7), size (4), shiny flag, mutation flags. Body-type compatibility table (fins only on aquatic bodies, insect wings on insects and birds, legs only where the body has hips, etc.) plus fit rules (seam width ratio 2.2, head area ratio 2.4); a `chimera-<slot>` mutation lifts the kind table for one slot only.
- **Breeding** `breed(a, b, seed)`: body from either parent, each slot from one parent (head and crest linked 70%), palette channels mixed, cross-biome pairs sometimes wear one parent's colour as markings; parts that do not fit fall back to the other parent's, then the body's own. 2% mutation per egg (part / chimera part / hue step / pattern / swatch), 1/256 shiny. `creatureRng` avalanches string seeds because `createRng`'s first draw is correlated for seeds that differ only in the last character.
- **Composer** (`shared/src/creature-compose.ts`, pure): genome -> render recipe (atlas rects + positions + palette) -> 48x48 RGBA. Hand-shaded ramps (hue drifts violet in shadow, warm in light), silhouette sealing, speck removal, bottom-centre fit on the ground line, nearest-neighbour size scaling, no dithering.
- **Extension** (`extension/src/creature-art.ts`): decodes the atlas once via a canvas, caches each genome's pixels by genome key, draws a pixelated canvas. Side-panel creature cards, hatch reveal, guard and challenge pickers and the Hub Creatures tab use it when a creature carries a valid genome; the 6 hand-made species stay the founder look otherwise. The Hub tab reads an on-device roster cache (`wildweb.roster`) that the side panel writes after `/me` and clears on sign-out.
- **Server.** No change: `genome` is an optional field on the extension's `Creature` type only; no migration. A later PR adds `creatures.genome jsonb` (nullable) and server-side `validateGenome`/`breed` (the same shared code).

Consequences: 50 bodies give 832,081,698 distinct part assemblies under the compatibility rules; with eyes, patterns, sizes, hue steps and 190^3 palette triples about 1.15e19 genomes. New bases cost one generated image, one guide entry and a rebuild. Added assets ~103 KB (atlas + data) plus ~138 KB of unshipped 48 px sources.

## ADR-0034 — World Pulse, biome clock and weather (L1 + L2 weather)

Context: the web should feel alive (living-world design, L1/L2): time of day, weather, and spawns that shift with them, while keeping rule 2 (server authority), rule 3 (no browsing data leaves the device), rule 6 (free tiers, no new cron slot, no per-action KV) and the ADR-0030 weakness in mind: spawns were a pure function of public inputs, so a scanner could compute any future hour's rare spawns ahead of time.

Decision:
- **World Pulse** (`0009_world_pulse.sql`). `world_pulses(hour timestamptz pk, seed text, state jsonb)`: one row per UTC hour. `world_tick(p_now)` is idempotent per hour: the first call writes the hour's pulse with `seed = encode(extensions.gen_random_bytes(16), 'hex')` (pgcrypto, enabled in the `extensions` schema as on Supabase), later calls return the same row; it never backfills an hour older than the newest pulse and deletes pulses older than 48 h when it writes. The compact state (~250 bytes) is `{v:1, weather:{block, seed, prev}, day:{index, seed}, activity:{attempts, catches}}`: the weather block's seed is the seed of the block's first pulse and `prev` the previous block's (a new block after an outage still links to the last one), the day seed is the UTC day's first pulse seed, activity counts the previous hour's catch attempts for later sifters. `world_pulse_at(p_hour)` reads one stored pulse. RLS on, no policies, service role only (ADR-0012). Abundance, Blight, momentum and the rest of the design's pulse join `state` in later milestones (bump `v`).
- **Tick.** The existing hourly cron (`0 * * * *`, `decay` task) runs `world_tick` as its first step; no cron slot is added. If the cron is late or failed, the first `GET /world` (or catch) of the hour writes the pulse itself, so the world never stalls.
- **Delivery: `GET /world`** (public, no auth, no request data) returns `{now, pulse, nextPulseAt}` with `Cache-Control: public, max-age=<seconds to the end of the hour>`, and the Worker keeps the last few pulses in isolate memory, so it costs at most one database call per isolate per hour. A separate endpoint was chosen over embedding in the den snapshot because the snapshot is cached for 10 minutes and must not serve the previous hour's pulse after the turn. 503 `world_unavailable` (no-store) when no pulse can be served. The extension caches the pulse for its hour in `chrome.storage.local["wildweb.worldPulse"]` and asks again at most once a minute until the server's pulse for the new hour exists.
- **Biome clock** (`shared/src/world/clock.ts`), no server state: a 6-hour web day per biome, dawn 1 h, day 2 h, dusk 1 h, night 2 h, biome i offset by i hours in `WORLD_BIOMES` order. The six biomes always occupy six different hours of the web day, so at every moment exactly two biomes are at night, two in day, one at dawn and one at dusk (tested over 1,000 hours). Phases change on the UTC hour, aligned with encounter slots and pulses.
- **Weather** (`shared/src/world/weather.ts`, tables and names in `data/world.json`): one weather per biome per 3-hour block. A signature weather (Thunderhead, Gold Rain, Glowfall, Riptide, Canopy Storm: 3% per block; Aurora: 2%) is rolled first from the block seed; otherwise one of three common weathers is picked by weight from the mean of the block's and the previous block's rolls, mapped back through the triangular CDF. That keeps each weather at exactly its table weight while consecutive blocks repeat noticeably more often (storms build and fade), with no stored weather state. Per-site weather shifts are left for later.
- **Spawns** (`rollWorldSpawn`): the ADR-0030 roll with seed `spawn:v2:<pulseSeed>:<player>:<denKey>:<slot>`, so future spawns do not exist until the hour's pulse is drawn; this closes the ADR-0030 scanning weakness. The biome's phase and weather multiply the spawn chance (capped at 0.6), rarity-band weights and species weights inside a band (`data/world.json`: e.g. night favours Glowmoth and Bognewt, dawn/dusk raise rares 1.5x, Aurora raises highland rares 5x, Gold Rain adds 25% more spawns). The v1 seed is kept only for pinned test vectors; unmodified pools pick species exactly as before.
- **Catch verification.** `POST /encounter/catch` loads the pulse of the claimed slot (current hour, or the previous one within the unchanged 2-minute grace) from the stored 48-hour window, re-derives the spawn with it and refuses with `404 no_spawn` when that hour has no stored pulse. Requests for hours outside the window or in the future never touch the database.
- **Battle effects are a documented hook only.** Signature weathers carry `battle: {stat, pct ≤ 10, who}` as data and `weatherBattleModifier()` evaluates it, but nothing calls it: `battle.ts` and `BATTLE_VERSION` are unchanged. The planned creature combat redesign (battle engine v2) takes weather and phase as inputs.
- **UI.** The side-panel site card shows "Dusk in the Caverns", a countdown to the next phase and the weather with 16 × 16 pixel icons (signature weather in bold with its effect). The Hub map tints each continent by phase (night darkest, dusk violet, dawn warm, day clear), draws phase and weather glyphs per continent in screen space and lists a world clock in the legend. Icons are drawn in code (`scripts/art/world-icons.ts`, docs/ART.md) and loaded from the bundle through `<img>`, not Pixi's Assets loader, whose blob workers the extension CSP blocks.

Consequences:
- Cost: one pulse write per hour (~720/month, 48 rows kept), `GET /world` ≈ one request per active client per hour plus HTTP-cached repeats, about two extra RPCs per catch only when the isolate cache is cold. No KV. At ~800+ daily players the pulse can move to a static object together with the snapshot (design §7).
- Privacy: `GET /world` carries nothing about the player; the privacy policy draft mentions it. The clock and weather never upload anything.
- Spawns now need the current pulse: offline or in the first moments of an hour before the client has the new pulse, no spawn is shown. Old clients (v1 seeds) mostly get `no_spawn` until they update. Changing the seed format, the weather roll, `data/world.json` weights or the clock offsets changes what every player sees and is a rule change.
- Deploy: apply migration 0009 before the Worker (the catch route needs `world_pulse_at`/`world_tick`).
- Follow-ups: tides and seasonal species, per-site weather shifts, the shared-encounter stock counter, Blight grid and abundance in the pulse state, battle v2 reading `weatherBattleModifier`.

Status: Accepted.

## ADR-0036 — Alpha first-ten-minutes polish: enemy dens must be challenged, tending KO'd creatures (KO rule amendment), onboarding, settings, friendly errors, notifications

Context: the closed alpha's core loop (sign-in, tribe, starter, any-site biome, scout/guard, encounters, challenges, Hub, World Pulse) is on main, but a first-time player gets no explanation, sees raw error text in places, and has nothing to do once a challenge knocks their whole team out for 8 hours. ADR-0031 also left a rule open: `guard_den` let a player post on another tribe's den, where the post changed nothing (ADR-0019). Mikey: "If they get knocked out for 8 hours, the user still needs a bunch of things they can do." Hark has Mikey's standing authority for the KO amendment below.

Decision:
- **Enemy dens must be challenged** (`0010_alpha_polish.sql`, rule change resolving the ADR-0031 follow-up). `guard_den` returns `enemy_den` (with `owner_tribe`) when the den is held by another tribe; the Worker answers `409 enemy_den`. Unowned dens are still claimed by guarding and own-tribe dens are still reinforced. The den row is locked after the creature (the creature-then-den order of `challenge_apply`/`decay_dens`), so a flip cannot slip in between the check and the post. Nothing is spent on a refusal. A creature still posted at a den that has since flipped cannot refresh that post. A den whose owner decay cleared is open to everyone again. The side panel hides the Guard buttons on an enemy-held den and says to challenge it.
- **Amendment to the KO rule (ADR-0031): tending.** A KO still lasts 8 h and always ends on its own (rule 1 unchanged). While a creature rests, its owner may **tend** it: free (no energy), at most once per hour per creature, each tend takes 30 minutes off the remaining KO, at most 4 tends per KO (2 h off at most, so an 8 h KO lasts at least 6 h). `TEND` in `shared/src/tend.ts` holds the numbers; `tend_creature(user, creature, now, cut_s, max, interval_s)` in migration 0010 enforces them under the creature row lock (`creature_not_found`, `not_ko`, `tend_cap`, `tend_cooldown` with `retry_at`); a tend that finishes the rest sends the creature home. Storage is two columns on `creatures` (`ko_tends`, `last_tended_at`) instead of a log table, reset by a trigger on every new KO (status becomes `ko` from anything else, or `ko_until` moves later), so tending never grows the database. `POST /tend {creatureId}` is authenticated and goes through the normal per-player rate limit; a cooldown answer carries `Retry-After`. `GET /me` returns `koTends`/`lastTendedAt` so the panel predicts the button with `tendStateAt`.
- **Nothing but fighting and guarding needs a healthy creature.** Verified and covered by tests (server and SQL): scouting, catching, the dex, the Hub map and fog work with every creature KO'd, and a fresh catch is `home` and can join a challenge at once. When the whole team is resting, the home screen shows "Your team is resting" with the soonest recovery and a **While they rest** list: catch wild creatures on the sites you visit, scout dens, explore the map, fill the dex, tend your team (with countdowns). KO countdowns stay on every creature card.
- **First-run onboarding** (`extension/src/onboarding.ts`): five short pixel-art steps (every site is a wild place, join a tribe, hatch your starter, scout/guard/challenge, open the Hub), skippable at every step, shown once per device (`chrome.storage.local["wildweb.onboarding"] = {version, seenAt}`; bumping `ONBOARDING_VERSION` shows a rewritten intro once more), re-opened from a `?` button in the header. It is an overlay, so the panel underneath keeps working.
- **Friendly copy for every error** (`extension/src/error-copy.ts`): every server error code has player copy; an unknown code or any raw server/exception message is replaced by a generic line, never shown. A request that never reaches the server becomes `ApiError(0, "network_error")` ("Can't reach the Wildweb server…") with a **Try again** button that re-runs the action; 429s read `Retry-After` ("Try again in 17s"); 5xx get a retry. Empty states: signed out, out of energy (energy pips plus "+1 in 14m · full in 3h 55m", computed on the device like the server), no spawn this hour (when the next may appear), waiting for this hour's World Pulse, roster full, all creatures KO'd, enemy-held den.
- **Juice within MV3**: short CSS `steps()` animations only (no JS animation library, nothing remote): catch success pop, energy gain, tend pulse, den-flip turn on a winning battle. A **Reduce motion** setting (and the OS `prefers-reduced-motion`) disables every animation.
- **Notifications** (`extension/src/notify.ts`), with the existing `notifications` permission and no new requests: (1) *den taken* — after each 10-minute snapshot refresh the service worker compares the public owner list with dens this player guarded from this device (`wildweb.myDens`, at most 20, kept only in `chrome.storage.local`; the site name is stored there so the notification can say where, and never leaves the device); (2) *creature rested* — the panel saves resting creatures' KO end times after each `/me` or tend (`wildweb.koWatch`) and sets a `chrome.alarms` wake-up at the earliest; the service worker notifies when it fires. Guards knocked out while the panel was closed (a challenge at their den that did not flip it) are shown in the panel as a "While you were away" line rather than a notification, because detecting them needs `/me`. Caps: several events at once become one notification, the same event is never repeated within 12 h, at most 3 per hour and 10 per day. A Settings toggle turns them off (default on). Signing out clears this bookkeeping.
- **Settings and About** in the panel: notifications on/off, reduce motion, show the tutorial again, sign out; the not-affiliated disclaimer, a privacy-policy link placeholder (`PRIVACY_POLICY_URL`, shown as "published before the public launch" until set) and the manifest version. Settings live in `chrome.storage.local["wildweb.settings"]`.

Consequences:
- Rule changes: guarding enemy dens is gone (players who relied on it must challenge), and a KO can be shortened to 6 h by an attentive owner. Changing a `TEND` number means changing the SQL defaults and `shared/src/tend.ts` together.
- Deploy: apply migration 0010 before the Worker (`/tend` calls `tend_creature`; the guard route maps `enemy_den`). Old clients still work; they see the server's `enemy_den` refusal instead of a silent no-op.
- Cost: a tend is one rate-limited RPC with no energy write; notifications add no requests. Permissions, host permissions and content scripts are unchanged (manifest and e2e tests).
- e2e now walks the onboarding (next, back, done; not shown after reload; `?` re-opens; skip), opens Settings (disclaimer, version, reduce motion persisted) and still asserts zero network requests and the exact permission list.
- Follow-ups: set `PRIVACY_POLICY_URL` when the policy is hosted; a "challenged but held" notification would need a small battles feed for defenders; tending could become a short care minigame later without changing the server rule.

Status: Accepted.
