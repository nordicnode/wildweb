# Wildweb specialist brief (read fully before starting)

Wildweb is Mikey's browser-extension MMO: every website is part of a pixel-art world of six biomes (swamp, bazaar, caverns, reef, jungle, highlands); players in three tribes catch and raise creatures, hold dens on sites, cooperate against the Blight, and fight (KO only). Repo: github.com/wildweb-dev/wildweb (private). Main is the source of truth.

## Setup (each specialist uses its OWN clone; never touch /workspace/work/wildweb)
```
git clone https://github.com/wildweb-dev/wildweb.git /workspace/work/ww-<you>   # run shell with credentials [{"provider":"github"}]
cd /workspace/work/ww-<you> && git checkout -b <your-branch> && pnpm install
```
Commit as: `git -c user.name=nordicnode -c user.email=128633122+nordicnode@users.noreply.github.com commit ...`
Push with `git push -u origin <branch>` (shell with github credentials). GitHub API: load skill `_system/github-cli` and use `apicall github <op> ...` with credentials [{"provider":"github"}]. Open a NON-draft PR into main (`pull_create`). Do NOT merge; the coordinator merges.

## Read first
docs/PLAN.md, docs/DECISIONS.md (ADRs 0001-0024), README, and the code near your task. Design notes: /workspace/projects/7ba75798-50fa-42e6-abb3-28d7e5eabdf3/work/wildweb-depth-proposal.md. Art concepts: /workspace/projects/7ba75798-50fa-42e6-abb3-28d7e5eabdf3/work/art/.

## Non-negotiables
1. No perma-death: KO + 8h recovery; creatures never killed, deleted or stolen.
2. Server-authoritative: clients send intents only; validate and rate-limit every action.
3. Privacy: tab URLs are classified on-device only (shared/src/classify.ts); plain browsing never leaves the device. Only on a player action may the client send the current site's registrable domain; the Worker may verify it (syntax, shared classifier, DNS-over-HTTPS) and turn it into a den key with the secret pepper, but must never log, store, echo or persist the domain, and nothing stored may identify where a player has been (ADR-0043). No history, no page content, no content scripts, no host permissions, incognito excluded. Permissions are fixed: activeTab, tabs, identity, storage, sidePanel, alarms, notifications.
4. No remote code: everything bundled (MV3).
5. Cosmetic-only monetisation.
6. $0 budget until March 2027: Cloudflare Workers free (100k req/day; KV only 1,000 writes/day, so no per-action KV writes), Supabase free (500 MB). Target ~100 players, headroom for thousands.
7. Do not change .github/workflows unless your task says so.

## Definition of done
Code + tests that check real behaviour + an ADR in docs/DECISIONS.md (use your assigned number, add to the index list and as a section with Status: Accepted) + docs. `pnpm typecheck`, `pnpm lint` (fix with `npx biome check --write .`; the biome.json deserialize warning is pre-existing), `pnpm test`, `pnpm build` all pass. Push, open the PR, then poll check runs (`check_runs_list ref=<sha>`) until CI finishes; if it fails, read the log (`workflow_job_logs_get job_id=<check run id>`), fix and push. Before finishing, `git fetch && git rebase origin/main` if main moved, re-run checks, force-push.

Report back: PR number, what it does in 3-5 lines, anything the coordinator must know (follow-ups, conflicts, decisions you made). Keep the PR focused; if stuck after two attempts on the same problem, report what blocked you.
