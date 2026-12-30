# Wildweb

A browser-extension MMO: every website is a biome, three tribes fight for dens across the web, and your creatures guard them. The game lives where you already browse.

Plan and non-negotiable rules: [docs/PLAN.md](docs/PLAN.md). Architecture decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Privacy policy draft: [docs/privacy-policy-draft.md](docs/privacy-policy-draft.md).

## Workspaces

| Path | What it is |
|---|---|
| `extension/` | Chrome MV3 extension: Vite build, side panel UI, service worker for badge, alarms and notifications |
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

## Load the extension in Chrome

1. `pnpm --filter @wildweb/extension build`
2. Open `chrome://extensions`, turn on **Developer mode**.
3. **Load unpacked** → select `extension/dist`.
4. Click the Wildweb toolbar icon to open the side panel.

## Environment variables and secrets

Copy `.env.example` to `.env` (or `server/.dev.vars` for local `wrangler dev`) and fill in real values. Names only — never commit real keys. None are needed for lint, typecheck, test or build.

| Name | Used for |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Supabase anon key (client auth) |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker-only Supabase write key — Worker secret, never in the extension |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile server-side verification at signup |
| `CLOUDFLARE_ACCOUNT_ID` | Wrangler deploys |
| `CLOUDFLARE_API_TOKEN` | Wrangler deploys |

Worker configuration (`server/wrangler.toml` and Worker secrets):

| Name | Kind | Used for |
|---|---|---|
| `EXTENSION_ORIGIN` | var | Packed extension origin allowed by CORS; unset means no cross-origin request is allowed |
| `SUPABASE_URL` | secret | Supabase project URL |
| `SUPABASE_JWT_SECRET` | secret | Verifies Supabase access tokens |
| `RATE_LIMIT_KV` | KV namespace binding | Per-account fixed-window rate limiting (create with `wrangler kv namespace create RATE_LIMIT_KV` and replace the placeholder id) |

## Local checks

Before opening a PR, run:

- `pnpm lint`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `pnpm --filter @wildweb/extension e2e` (after building the extension)

CI runs the same lint/typecheck/test/build job plus a separate `extension-e2e` job on every PR.
