# Wildweb

A browser-extension MMO: every website is a biome, three tribes fight for dens across the web, and your creatures guard them. The game lives where you already browse.

Plan and non-negotiable rules: [docs/PLAN.md](docs/PLAN.md). Architecture decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

## Layout

| Path | What it is |
|---|---|
| `extension/` | Chrome MV3 extension (Vite build, side panel UI, service worker) |
| `server/` | Cloudflare Worker API (Hono) with cron triggers |
| `shared/` | Types, constants, rules and the deterministic battle sim used by both sides |
| `data/` | Static game data (domains, species) bundled with the extension |
| `docs/` | Plan, decision log (ADRs), privacy policy draft |

## Quickstart

Requires Node 24+ and pnpm.

```bash
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

- Build the extension: `pnpm --filter @wildweb/extension build` then load `extension/dist` as an unpacked extension in Chrome.
- Run the Worker API locally: `pnpm --filter @wildweb/server dev`.
- Copy `.env.example` and fill in values before touching Supabase or Cloudflare.
