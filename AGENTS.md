# AGENTS.md — rules for coding agents on Wildweb

Start with `docs/HANDOFF.md`, then your brief (`docs/CODE-AGENT-BRIEF.md` or `docs/GRAPHICS-AGENT-BRIEF.md`).

## Standing merge rule (Mikey, 2026-12-31)

Agents squash-merge their **own** pull requests as soon as they are green. Do not wait for a person or for Hark (the lead) to merge, and do not wait for a merge to "clear": once you have merged, pull `main` and start your next task straight away.

A pull request is green when either:

- GitHub checks `ci` and `extension-e2e` (when it runs) pass on the head commit, or
- GitHub Actions minutes are exhausted (checks never start), and on a branch rebased onto the current `main` you ran `pnpm lint`, `pnpm -r typecheck`, `pnpm test`, `pnpm build`, and `pnpm --filter @wildweb/extension e2e` when `extension/` or `shared/` changed, all passing, with the results pasted in the PR body.

Before merging, rebase onto `main` (keep both sides of `docs/HANDOFF.md` and `docs/DECISIONS.md` append conflicts) and re-run anything the rebase touched.

**Never merge on this rule — ask Mikey in the PR instead — when the PR:**

- touches `.github/workflows/`, secrets, deploy config, `wrangler` environments, or anything that costs money;
- deploys, applies migrations to a live database, or submits to a browser store;
- reuses an ADR or migration number already on `main`;
- sends or stores site domains or URLs (ADR-0043 privacy rule);
- would leave `main` red.

Visual changes by the graphics lead (Hark) follow the same rule; Hark posts screenshots to Mikey as it goes. Hark reviews every merged PR after the fact and opens fixes where needed.
