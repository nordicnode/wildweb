# Wildweb

A browser-extension MMO: every website is a biome, three tribes fight for dens across the web, and your creatures guard them. The game lives where you already browse.

**Deploying the closed alpha (Supabase, Cloudflare Worker, Turnstile, extension zips): follow [docs/DEPLOY.md](docs/DEPLOY.md).** Testers install with [docs/TESTERS.md](docs/TESTERS.md); the Edge Add-ons listing draft is [docs/store/edge-listing.md](docs/store/edge-listing.md).

Plan and non-negotiable rules: [docs/PLAN.md](docs/PLAN.md). Architecture decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Privacy policy draft: [docs/privacy-policy-draft.md](docs/privacy-policy-draft.md).

New here? Start with [docs/HANDOFF.md](docs/HANDOFF.md).

## Workspaces

| Path | What it is |
|---|---|
| `extension/` | Chrome MV3 extension: Vite build, side panel UI, full-page Hub (PixiJS world map), service worker for badge, alarms, notifications and the on-device fog of war |
| `server/` | Cloudflare Worker API (Hono) with cron triggers |
| `shared/` | Types, constants, energy model, seeded RNG and rules imported by both sides |
| `supabase/` | Postgres schema migrations, RLS and PGlite migration tests |
| `data/` | Static game data bundled with the extension (`domains.json`, `species.json`) |
| `docs/` | Plan, decision log (ADRs), privacy policy draft |

## Commands

Requires Node 24+ (`.nvmrc`) and pnpm 12 (`packageManager` in `package.json`). Run from the repo root.

```bash
pnpm install
pnpm lint       # biome check
pnpm typecheck  # tsc --noEmit across every workspace
pnpm test       # Vitest: shared, server, extension, supabase (PGlite)
pnpm build      # extension Vite build + Worker dry-run bundle
```

Package-specific commands that exist:

```bash
pnpm --filter @wildweb/extension build      # outputs extension/dist
pnpm --filter @wildweb/extension dev        # vite build --watch
pnpm --filter @wildweb/server dev           # wrangler dev on http://127.0.0.1:8787
pnpm --filter @wildweb/server build         # wrangler deploy --dry-run --outdir dist
pnpm --filter @wildweb/supabase test        # migration and RLS tests on in-process PGlite
pnpm --filter @wildweb/extension e2e        # Playwright loads the unpacked extension
```

The Worker exposes `GET /health` → `{"ok":true,"version":"0.1.0"}`. The extension e2e needs Chromium once: `pnpm --filter @wildweb/extension exec playwright install chromium`.

## Package the extension for testers and stores

```bash
pnpm extension:key        # once: pins the Chrome tester build's extension id (keep .keys/ backed up)
pnpm package:extension    # production build -> dist/wildweb-extension-v<version>.zip (+ -chrome-testers.zip)
```

`pnpm package:extension` reads `.env.production` (copy `.env.production.example`), refuses a build with missing or non-https settings or a Supabase secret key, and never packages source maps or `.env` files. Full walkthrough: [docs/DEPLOY.md](docs/DEPLOY.md), step 7.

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

The side panel signs in with Supabase Auth (Google/GitHub OAuth with PKCE) and calls the Worker API. All four `VITE_*` values are substituted at build time and are the extension's only server and Supabase settings (no runtime configuration). For tester and store builds put them in `.env.production` and run `pnpm package:extension` ([docs/DEPLOY.md](docs/DEPLOY.md)); for a one-off build:

```bash
VITE_SUPABASE_URL=https://<project>.supabase.co \
VITE_SUPABASE_ANON_KEY=<anon-key> \
VITE_API_URL=https://<worker-host> \
VITE_TURNSTILE_SITE_KEY=<turnstile-site-key> \
pnpm --filter @wildweb/extension build
```

With the first three unset, the panel shows disabled sign-in buttons and "sign-in is not configured" and makes no network request. Two extra setup steps are outside this repo:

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
