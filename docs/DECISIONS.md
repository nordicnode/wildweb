# Wildweb — architecture decisions (ADR seed)

This is the seed for `docs/DECISIONS.md` in the repository. M1-1 copies it in; later ADRs are appended there as ADR-0011, ADR-0012, ...

Status values: Proposed (default) / Accepted / Superseded by ADR-NNNN.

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

## ADR-0015 — Extension build with Vite multi-entry; Playwright e2e on headless Chromium

Context: M1-5 needs an MV3 bundle with a side panel and service worker, plus a CI test that proves the unpacked extension loads without network requests or remote code.
Decision: build `extension/` as a Vite multi-entry bundle (`sidepanel.html` + `background.ts`) with the manifest in `public/`; no CRXJS. The Playwright e2e launches a persistent Chromium context with `channel: "chromium"` (new headless mode) and `--load-extension=dist`, so no xvfb is needed locally or in CI. A separate `extension-e2e` CI job installs Chromium and runs the e2e after building.
Consequences: build output stays small and plain; the build-safety test rebuilds and checks `dist/` for inline scripts, eval, `new Function` and remote URLs; the main CI job is unchanged.
Status: Accepted.
