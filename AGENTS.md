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
- Do every account, dashboard, token, OAuth, secret and deploy step yourself (browser tasks, APIs, CLIs, his saved logins and connected Gmail for codes). Never hand him click-by-click instructions.
- When something truly needs him, ask for one plain action only (e.g. "tap yes on your phone", "is it OK if I reset the Cloudflare password?"). No jargon.
- Still ask before money, store submission and anything irreversible; his yes is the only step he takes.
- Cloudflare: his account signs in with Google via cfapi.net, which the Hark browser refuses; a Hark-set password for dash.cloudflare.com (nordicnode@gmail.com) is in the vault since 2026-12-31.
