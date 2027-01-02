# AGENTS.md — rules for coding agents on Wildweb

Start with `docs/HANDOFF.md`, then your brief (`docs/CODE-AGENT-BRIEF.md` or `docs/GRAPHICS-AGENT-BRIEF.md`).

## Merge rule (Mikey, 2026-12-31 23:39 — replaces the earlier self-merge rule)

**Agents never merge and never enable auto-merge.** Hark (the lead) reviews every pull request and is the only one who arms auto-merge.

- Code crews (Capy/DeepSeek): open one focused PR per crew, with an ADR and tests, rebased on `main`, marked ready. Then keep coding locally on your next task; do not wait. While 15 or more PRs are open, open no new PRs.
- Muse (graphics/UI): opens **draft** PRs on `ui/muse-*` branches titled `muse: ...`. Code crews never touch `ui/muse-*` branches, UI, CSS, art or markup.
- Hark posts a COMMENT review starting "Reviewed by Hark (lead): LGTM" or "Reviewed by Hark (lead): Changes requested (blocking)". Fix blocking findings on the same branch and push; Hark re-reviews. Never re-arm or merge around a blocking review.
- `main` is protected: `ci` and `extension-e2e` must pass on an up-to-date branch. Anything players can see merges only after Mikey approves Hark's screenshots.
- Before pushing, rebase onto `main` (keep both sides of `docs/HANDOFF.md` append conflicts; ADRs are one file each in `docs/decisions/` and `docs/DECISIONS.md` is a generated index — regenerate with `pnpm decisions:index`, never hand-edit (ADR-0731)). Locally run only the unit tests you touched, under `flock /tmp/wildweb-heavy.lock nice -n 19` with `vitest --maxWorkers=2`; full checks run on Actions.

**Never, in any PR, without Mikey:** changes to `.github/workflows/`, secrets, deploy config, `wrangler` environments, anything that costs money, deploys, migrations applied to a live database, store submissions. Never reuse an ADR or migration number already on `main`. Never send or store site domains or URLs (ADR-0043).

## Quality standard: real-browser playtest and performance (Mikey, 2026-12-31)
Every change that touches anything a player sees (map at any zoom, Hub tabs, side panel, cards, creatures, animations) must be checked **in the real built extension in Chromium**, not only by unit tests or static screenshots:
- Load `extension/dist` as an unpacked extension (Playwright persistent context), with a **fresh profile** and a **veteran profile**.
- Play it like a player: zoom World → Region → Close → max and back (wheel, +/- buttons, double-click, keyboard, minimap), pan to the world edges, toggle every map chip at every level, search, use "you are here", open the den card, visit every Hub tab and the side panel, at 1920x1080, 1366x768 and 800x600, DPR 1 and 2.
- Look at every screenshot at full size. No half-painted chunks, popping LOD, overlapping or cut-off labels, hidden pins, off-screen UI, console errors.
- **Performance is part of the game:** report p50/p95 frame time while panning and zooming, chunk settle time per level, and heap growth over three zoom cycles, against `main`. No regressions. Never trade away game features for speed; find the faster way.
- Once `pnpm playtest` exists on main (ADR-0075), run `pnpm playtest --quick` before every visual merge and paste its numbers in the PR body. Full `pnpm playtest` before releases.
- Post finished screenshots to Mikey as FYI.

## Quality bar: cohesion, depth, fun (Mikey, 2026-12-31)

Mikey: "Every system must be cohesive, everything must integrate nicely, and the player flow must be intuitive and fun." The full standard and the current scores are in `docs/design/cohesion-audit.md` (ADR-0125). Every PR must meet all of these, and its description says how:

- **Integrates.** The change takes input from at least one other system and feeds at least one other (a reward that can be spent, an action that moves the map, quests or the Log). No islands: no new currency without a sink, no item without a source, no stat nothing raises, no Hub tab that only points elsewhere.
- **Closes its loop.** A way in, a reward that matters, and a reason to come back today, this week and this season. If part of the loop is missing, the PR names the follow-up that closes it.
- **Has feedback and polish.** Every action shows a visible result (burst, number, plain-words line); every empty state says what to do next; copy follows the onboarding-v2 glossary (no ids, JSON, UTC or internal names).
- **Is intuitive for a new player.** A fresh profile can find it, understand it in two short sentences, and see why it matters. Power-user controls sit behind presets or "Advanced".
- **Is checked in the real built extension** with a fresh and a veteran profile (the playtest standard above), with screenshots in the PR.
- **Keeps the docs honest.** README and in-game copy match what is live (e.g. do not list live features as "coming").

## Working with Mikey: setup and dashboards (Mikey, 2026-12-31)

Mikey finds dashboard and account setup overwhelming (technical terms, buried settings, too many options). Do this work for him:
- Do every account, dashboard, token, OAuth, secret and deploy step yourself (browser tasks, APIs, CLIs). Never hand him click-by-click instructions.
- When something truly needs him, ask for one plain action only (e.g. "tap yes on your phone", "is it OK if I reset the Cloudflare password?"). No jargon.
- Still ask before money, store submission and anything irreversible; his yes is the only step he takes.
- Cloudflare: the account belongs to the maintainer; ask him for access when a task needs it. Do not write sign-in methods, account details or credentials into the repo.
