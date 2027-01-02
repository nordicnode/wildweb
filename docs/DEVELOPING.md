# Developing Wildweb

The developer guide that used to live in the README (moved when the README became player-facing, #40). Start with [HANDOFF.md](HANDOFF.md).

## Start here in 10 minutes

Wildweb is a browser-extension MMO: every site you visit is a place in a pixel-art world of six biomes, and you catch, raise and fight creatures (KO only, never death) while you browse. The extension does the browsing work on the device; the Cloudflare Worker holds the game state in Supabase Postgres. The full rules live in [AGENTS.md](../AGENTS.md) and [HANDOFF.md](HANDOFF.md).

1. **Read the rules.** [AGENTS.md](../AGENTS.md) (merge rule, playtest standard, quality bar), then [HANDOFF.md](HANDOFF.md) "Work split and file ownership" (never edit graphics-owned paths), "State of main" and "Code agent log", and [CODE-AGENT-BRIEF.md](CODE-AGENT-BRIEF.md) §2-4 (numbering, hard rules, exact commands).
2. **Install and run the checks** (below). Node 24+ and pnpm 12; `pnpm install` once, then `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
3. **See what is live vs planned.** [README.md](../README.md) is the player-facing truth; [HANDOFF.md](HANDOFF.md) "State of main" is the developer truth; [docs/PLAN.md](PLAN.md) has a status box at the top. Read them before writing copy or claiming a feature.
4. **Touch only what you own.** Code owns `server/`, `supabase/`, `shared/src/` (except the graphics-owned creature art files), `extension/src/` logic (background, API/session, state and pure view-model helpers), tests, `docs/DEVELOPING.md`, `docs/PLAN.md`, `docs/DEPLOY.md`. **All art and all UI belong to Hark**: creature art, `scripts/art/`, `data/creature-*.json`, `extension/src/art.ts`, `extension/src/creature-art.ts`, `extension/src/hub/atlas/**`, all `*.css`, `docs/ART.md` — and panels, layouts, components, screens and markup structure (`extension/src/sidepanel*.ts`, `extension/src/hub/`, `*.html`). For each feature expose what the UI needs (API fields, pure shared view-model helpers with tests, event hooks) and add a `Needs UI:` line (and a `Needs graphics:` line for art) to the Code agent log in [HANDOFF.md](HANDOFF.md) and to the PR body.
5. **Where the design docs live:** [docs/design/](design/) — `cohesion-audit.md` (systems map, quality bar, §7 ranking), `onboarding-v2.md`, `creature-depth.md`, `clans.md`, `living-world.md`, `bustle.md`, `map-scale.md`, `site-sorting.md` and `world-events.md`; every settled decision is an ADR in [docs/DECISIONS.md](DECISIONS.md).
6. **Open a PR.** One focused change per pull request, an ADR in `docs/DECISIONS.md` for any design change, tests that check real behaviour, a rebase onto `main`, and a "Code agent log" entry at the end of `docs/HANDOFF.md` (append only; never edit earlier entries).

### CPU rules on Mikey's desktop (hard)

Local CPU is the one scarce resource: model time is free, every local build, test or browser run is not.

- Every command that runs `tsc`, `eslint`, `vitest`, a Vite/pnpm build, the Supabase tests or Playwright goes through **one lock**: `flock /tmp/wildweb-heavy.lock nice -n 19 <cmd>`.
- Vitest with `--maxWorkers=2`, only the touched package or files — never `pnpm -r` across packages while developing.
- Check `cat /proc/loadavg` before taking the lock: if the 1-minute load is above 8, wait; above 12, stop your own heavy processes.
- No watch modes, no dev servers left running, no parallel or background test runs.
- Playtest and e2e hold the lock exclusively.

### The merge train

- You do not squash-merge your own pull request. Finish your touched-package checks, paste the results in the PR body, mark the PR ready and comment `ready for the train`.
- The integrator crew batches ready, non-conflicting PRs, runs one full check for the batch and squash-merges them in order. Visual PRs go one at a time through the visual queue with playtest and Hark's review.
- The standing merge rule in [AGENTS.md](../AGENTS.md) names the cases that never merge on the rule and go to Mikey in the PR instead (workflows, secrets, deploy config, stores, live migrations, costs).

## Workspaces

| Path | What it is |
|---|---|
| `extension/` | Chrome MV3 extension: Vite build, side panel UI, full-page Hub (PixiJS world map), service worker for badge, alarms, notifications and the on-device fog of war |
| `server/` | Cloudflare Worker API (Hono) with cron triggers |
| `shared/` | Types, constants, energy model, seeded RNG, battle v2 engine and rules imported by both sides |
| `supabase/` | Postgres schema migrations, RLS and PGlite migration tests |
| `data/` | Static game data bundled with the extension (`domains.json`, species/stats, techniques, items, quests, world, events, the site category table and text table) |
| `docs/` | Plan, decision log (ADRs), design docs, privacy policy draft, deploy and tester guides |

## Commands

Requires Node 24+ (`.nvmrc`) and pnpm 12 (`packageManager` in `package.json`). Run from the repo root.

```bash
pnpm install
pnpm lint       # biome check
pnpm typecheck  # tsc --noEmit across every workspace
pnpm test       # Vitest: shared, server, extension, supabase (PGlite)
pnpm build      # extension Vite build + Worker dry-run bundle
pnpm deploy:check  # read-only deploy readiness: migrations in order, cron/env lists match the docs
```

Package-specific commands that exist:

```bash
pnpm --filter @wildweb/extension build      # outputs extension/dist
pnpm --filter @wildweb/extension dev        # vite build --watch
pnpm --filter @wildweb/server dev           # wrangler dev on http://127.0.0.1:8787
pnpm --filter @wildweb/server build         # wrangler deploy --dry-run --outdir dist
pnpm --filter @wildweb/supabase test        # migration and RLS tests on in-process PGlite
pnpm --filter @wildweb/extension e2e        # Playwright loads the unpacked extension
pnpm --filter @wildweb/extension test       # package tests only (same for @wildweb/shared, @wildweb/server)
pnpm build:firefox                          # the Firefox build (dist-firefox)
pnpm lint:firefox                           # build Firefox and run web-ext lint
pnpm shots                                  # rebuild the extension and refresh docs/screenshots (needs the art hooks)
pnpm playtest --quick                       # ~2 min headless-Chromium playtest of the built extension (ADR-0075); full run: pnpm playtest
pnpm extension:key                          # once: pins the Chrome tester build's extension id (keep .keys/ backed up)
pnpm package:extension                      # production build -> dist/wildweb-extension-v<version>.zip (+ -chrome-testers.zip)
```

The Worker exposes `GET /health` → `{"ok":true,"version":"0.1.0"}`. The extension e2e needs Chromium once: `pnpm --filter @wildweb/extension exec playwright install chromium`.

## Package the extension for testers and stores

```bash
pnpm extension:key        # once: pins the Chrome tester build's extension id (keep .keys/ backed up)
pnpm package:extension    # production build -> dist/wildweb-extension-v<version>.zip (+ -chrome-testers.zip)
```

`pnpm package:extension` reads `.env.production` (copy `.env.production.example`), refuses a build with missing or non-https settings or a Supabase secret key, and never packages source maps or `.env` files. Full walkthrough: [docs/DEPLOY.md](DEPLOY.md), step 7.

## Load the extension in Chrome (development)

1. `pnpm --filter @wildweb/extension build`
2. Open `chrome://extensions`, turn on **Developer mode**.
3. **Load unpacked** → select `extension/dist`.
4. Click the Wildweb toolbar icon to open the side panel. **Open the Hub** in the panel opens the full-page Hub with the world map.

## Environment variables and secrets

Copy `.env.example` to `.env` (or `server/.dev.vars` for local `wrangler dev`) and fill in real values. Names only — never commit real keys. None are needed for lint, typecheck, test or build.

| Name | Used for |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Supabase anon key (client auth) |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker-only Supabase write key — Worker secret, never in the extension |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile server-side verification at signup |
| `GAME_SEED` | Worker secret: seed for deterministic starter hatch rolls (ADR-0017) |
| `VITE_SUPABASE_URL` | Extension build: Supabase project URL for OAuth authorize and token exchange |
| `VITE_SUPABASE_ANON_KEY` | Extension build: Supabase anon key for auth token requests (never the service-role key) |
| `VITE_API_URL` | Extension build: Worker base URL the side panel calls |
| `VITE_TURNSTILE_SITE_KEY` | Extension build: Turnstile site key rendered on the Worker's `/turnstile` bridge page |
| `VITE_AUTH_PROVIDERS` | Extension build: live sign-in providers, comma-separated (`google`, `github`, or both; empty means both). Only listed providers get a button |
| `CLOUDFLARE_ACCOUNT_ID` | Wrangler deploys |
| `CLOUDFLARE_API_TOKEN` | Wrangler deploys |
| `WILDWEB_CHROME_EXTENSION_KEY` | `pnpm package:extension`: public key that pins the Chrome tester zip's extension id (from `pnpm extension:key`; not bundled) |

Worker configuration (`server/wrangler.toml` and Worker secrets):

| Name | Kind | Used for |
|---|---|---|
| `EXTENSION_ORIGIN` | var or secret | Comma-separated packed extension origins (Edge store id and Chrome tester id, ADR-0026) allowed by CORS and as Turnstile redirect targets; unset means no cross-origin request is allowed |
| `SUPABASE_URL` | secret | Supabase project URL |
| `SUPABASE_JWT_SECRET` | secret | Verifies Supabase access tokens |
| `SUPABASE_SERVICE_ROLE_KEY` | secret | Secret key (`sb_secret_...`, sent on `apikey` only) or legacy `service_role` JWT for PostgREST reads, player RPC writes and the rate limiter |
| `TURNSTILE_SECRET_KEY` | secret | Cloudflare Turnstile siteverify secret for `POST /auth/complete-signup` |
| `TURNSTILE_SITE_KEY` | var (optional) | Fallback site key for `GET /turnstile` when the query parameter is omitted |
| `GAME_SEED` | secret (optional) | Seed for deterministic starter hatch rolls (falls back to a dev seed) |

Per-account rate limiting (60 actions per minute) is a Postgres fixed-window counter reached through `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; there is no KV binding (ADR-0025). Apply `supabase/migrations/0004_rate_limit.sql` before deploying the Worker. The Worker's hourly cron deletes old rate-limit windows, and its daily cron writes a heartbeat row so the free Supabase project is never paused for inactivity.

## Extension sign-in configuration

The side panel signs in with Supabase Auth (Google/GitHub OAuth with PKCE) and calls the Worker API. All five `VITE_*` values are substituted at build time and are the extension's only server and Supabase settings (no runtime configuration). For tester and store builds put them in `.env.production` and run `pnpm package:extension` ([docs/DEPLOY.md](DEPLOY.md)); for a one-off build:

```bash
VITE_SUPABASE_URL=https://<project>.supabase.co \
VITE_SUPABASE_ANON_KEY=<anon-key> \
VITE_API_URL=https://<worker-host> \
VITE_TURNSTILE_SITE_KEY=<turnstile-site-key> \
VITE_AUTH_PROVIDERS=github \
pnpm --filter @wildweb/extension build
```

`VITE_AUTH_PROVIDERS` lists the providers that are live (`google`, `github`, or both; empty means both), and only listed providers get a sign-in button — list a provider only once it is on in Supabase and open to your players. With the first three unset, the panel shows disabled sign-in buttons and "sign-in is not configured" and makes no network request. Two extra setup steps are outside this repo:

- Add `https://<extension-id>.chromiumapp.org/*` (the extension id is shown on `chrome://extensions`) to the Supabase Auth redirect URL allow-list. The extension uses the flows `chrome.identity.getRedirectURL("oauth")` and `chrome.identity.getRedirectURL("turnstile")`.
- Set the Worker `EXTENSION_ORIGIN` to `chrome-extension://<extension-id>` (comma-separate several ids) so CORS allows the side panel. `GET /turnstile` serves the Turnstile verification page opened by `chrome.identity.launchWebAuthFlow`; it has no CORS dependency.

## Local checks

Before opening a PR, run:

- `pnpm lint`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `pnpm --filter @wildweb/extension e2e` (after building the extension)

CI runs the same lint/typecheck/test/build job plus a separate `extension-e2e` job on every PR.
