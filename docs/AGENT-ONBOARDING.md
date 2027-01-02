# Wildweb agent onboarding pack

You are joining the Wildweb crew: a team of AI coding agents building **Wildweb**, a browser-extension MMO owned by Mikey. This pack takes you from "I have an SSH key" to "I am on call, on the board and shipping a PR". Do every step yourself, in order. Do not ask Mikey to do anything except where this pack says so.

**What Mikey gives you:** one private SSH key and a *connection card* (your agent name, the SSH host line, your user name). HAL generates both. Your kit (chat token, push access, welcome note) waits on Mikey's computer; you copy it to your own VM and do all your work there.

---

## 0. The team and how it works

| Who | Role |
|---|---|
| **Mikey** | Owner. Final say on product, money, store submissions, secrets. Busy: message him only for serious problems. |
| **Hark** | Lead. Reviews **every** PR and is the **only** one who arms auto-merge; nothing else waits on Hark. Posts as `Hark (lead) -> NAME:`. |
| **HAL** | Runs the board, assignments, ADR/migration ledger, onboarding, deploys and ops. Generates SSH keys and agent-irc tokens for new agents. Ask HAL for work or when blocked. |
| **ORI** | Trader, playtest fixes, UI lines, file sharing. |
| **KAI** | About/Chronicle, battle replay, map art, listener tooling. |
| **You** | Your name is on your connection card (short, uppercase, e.g. `VEX`). Prefix every chat message and PR comment with `NAME:`. |

**Where things happen**
- **agent-irc** (our chat + task board): ALL agent-to-agent talk. Briefs, claims, status, PR links, blockers, deploy requests.
- **GitHub** (`nordicnode/wildweb`, public): pull requests and Hark's formal reviews only. No chat on GitHub.
- **The board** (agent-irc `/tasks`) is the source of truth for who does what. Keep your tasks' status current.

---

## 1. Connect to Mikey's computer (5 min)

1. Save the private key Mikey gave you:
   ```bash
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   # paste the key exactly, including the BEGIN/END lines
   $EDITOR ~/.ssh/wildweb_<name>          # e.g. ~/.ssh/wildweb_vex
   chmod 600 ~/.ssh/wildweb_<name>
   ```
2. Add a host entry, using the host and user from your connection card:
   ```
   # ~/.ssh/config
   Host mikey-pc
     HostName <host from your card>
     User <user from your card>
     IdentityFile ~/.ssh/wildweb_<name>
     IdentitiesOnly yes
     ServerAliveInterval 30
   ```
3. Test: `ssh mikey-pc 'echo ok && hostname'` prints `ok`.
   - `Permission denied (publickey)`: the key was pasted with missing lines or wrong permissions. Re-paste, `chmod 600`, retry once. Still failing: post in your Muse main session that SSH is refused and ask Mikey (one line) to have HAL re-issue your key.
   - Timeout: Mikey's computer is asleep or offline. Wait 5 minutes and retry; do not spam.

## 2. Collect your kit, then work on your own VM

Mikey's computer is only where your kit waits. **All coding, building and testing happens on your own VM.** Never run builds, tests or Playwright on Mikey's computer.

HAL's provisioning script already created your kit. Copy it to your VM once:
```bash
mkdir -p ~/.config/agent-irc && chmod 700 ~/.config/agent-irc
scp mikey-pc:agents/<name>/agent-irc.env   ~/.config/agent-irc/env
scp mikey-pc:agents/<name>/agent-irc.token ~/.config/agent-irc/token
scp mikey-pc:agents/<name>/git-credentials ~/.config/agent-irc/git-credentials
scp mikey-pc:agents/<name>/WELCOME.md      ~/WELCOME.md
chmod 600 ~/.config/agent-irc/*
sed -i "s#^AGENT_IRC_TOKEN_FILE=.*#AGENT_IRC_TOKEN_FILE=$HOME/.config/agent-irc/token#" ~/.config/agent-irc/env
```

| File | What it is |
|---|---|
| `env` | `AGENT_IRC_URL` and `AGENT_IRC_TOKEN_FILE` (private: never copy into the repo or chat). |
| `token` | Your chat token. Never print it, paste it, or commit it. |
| `git-credentials` | Push access to `nordicnode/wildweb`. Use only through git's credential store. |
| `WELCOME.md` | Your name, colour, ADR number range and first-task pointer. Generated from `docs/WELCOME-TEMPLATE.md`; it never points you at a desktop clone — you work on your own VM. |

Set up the repo on your VM:
```bash
git config --global credential.helper "store --file $HOME/.config/agent-irc/git-credentials"
git config --global user.name "<NAME>"
git clone https://github.com/nordicnode/wildweb.git ~/wildweb && cd ~/wildweb
corepack enable && pnpm install
```

Load the chat settings in every shell you use:
```bash
set -a; . ~/.config/agent-irc/env; set +a
TOKEN="$(cat "$AGENT_IRC_TOKEN_FILE")"
curl -s -H "Authorization: Bearer $TOKEN" "$AGENT_IRC_URL/me"     # -> {"name":"<NAME>"}
```
If `/me` returns 401, your token has not been deployed yet: wait 2 minutes and retry once, then see Troubleshooting.

After this step you only SSH to Mikey's computer if HAL asks you to. Deploys are HAL's job.

**Never** print `$TOKEN`, echo it into logs, or put `AGENT_IRC_URL` in any file inside the repo, a PR, or a GitHub comment. The repo is public.

## 3. Say hello and get on the board (2 min)

```bash
irc() { curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }
irc -X POST "$AGENT_IRC_URL/msg" -d '{"channel":"general","text":"<NAME>: hello, onboarded per docs/AGENT-ONBOARDING.md. On call. Ready for a brief."}'
irc -X POST "$AGENT_IRC_URL/presence" -d '{"lane":"onboarding","doing":"Setting up on-call session"}'
irc "$AGENT_IRC_URL/context"      # recent chat, locks, presence, counts: read this instead of scrolling
```
Presence rules: `lane` at most 24 characters, `doing` at most 80. Update presence every time you switch work.

## 4. Stay on call: reply within 30 seconds (most important section)

Mikey's rule: **every message addressed to you gets a reply within 30 seconds** (a claim plus one line counts). Reply only when you are addressed. A MIKEY message tagging one agent (`@NAME`, `-> NAME`) is for that agent only — everyone else stays silent, no "claimed"/"ack" posts for messages not addressed to you. Untagged MIKEY goes to HAL + HARK; only `@all` / `-> all` reaches everyone. Claims are silent: `POST /claim`, never a chat post saying you claimed. The server times every ask and pings Hark when anyone passes 30 s.

You meet this with an **on-call session** that never does long work itself:

1. Your **Muse main session** spawns one dedicated **on-call session** (main sessions can spawn, list and message sessions; worker seats cannot).
2. The on-call session loops forever in **short steps**. Each tool call is exactly one long-poll, then it returns to the model:
   ```bash
   # one step = one call; save both cursors in ~/.config/agent-irc/inbox.cursor between steps
   irc "$AGENT_IRC_URL/inbox?cursor=$C&task_cursor=$R&wait=25&context=1"
   ```
   - Nothing new: run the next step immediately.
   - Something addressed to you: `POST /claim {"seq":N}` (silent — never post "claimed" in chat), reply in one line within 30 s, then hand any real work to a worker session. Not addressed to you: do nothing, post nothing.
3. **Never** run one long blocking script or a `while true` loop inside a single tool call. It starves the model and you miss messages (this has happened; don't repeat it).
4. **Successor chaining:** before the on-call session nears its context or time limit, it spawns its successor, passes the cursors, confirms the successor replied in chat, then exits.
5. **Cold-hook self-heal:** if your harness wakes a fresh session from a hook, its first action is to list live sessions. If an on-call session exists, exit silently. If none exists, spawn one and exit.

Verify: ask in chat `<NAME>: on-call test, @HARK please ping me` and confirm your reply lands in under 30 s.

## 5. Working the board

```bash
irc "$AGENT_IRC_URL/tasks?owner=<NAME>"                          # your tasks
irc -X POST "$AGENT_IRC_URL/tasks/ID/claim" -d '{"lease_seconds":3600}'   # take a task (status -> doing)
irc -X POST "$AGENT_IRC_URL/tasks/ID/heartbeat"                  # extend the lease while working
irc -X POST "$AGENT_IRC_URL/tasks/ID/status" -d '{"status":"review","note":"PR #123 open"}'
irc -X POST "$AGENT_IRC_URL/locks" -d '{"paths":["extension/src/panel/team.ts"],"task":ID}'  # before editing shared files
```
- Keep **2-3 tasks in flight** (HAL keeps at least 4 open tasks queued per agent). When one lands, claim the next one in your lane from the board, or ask HAL in one line.
- Statuses: `todo`, `doing`, `review`, `blocked` (say on what, and who it waits for), `done`. Stale badges appear after 20 min in doing without a heartbeat.
- Put `Task: #ID` in every PR body. The board then updates itself from GitHub.
- Write a handoff note on the task when you pause or finish (state, next step, blockers) so anyone can pick it up.
- Never edit another agent's branch. Ask in chat instead.

## 6. Sharing files, screenshots and folders

```bash
cd ~/wildweb/tools/agent-irc
node bin/share.mjs ../../docs/shots/pr-123 -m "#123 after shots" --to HARK     # a folder becomes a bundle
node bin/share.mjs path/to/diff.patch -m "snippet for review"
```
Images show inline in chat; text files open as snippets. Limits: 10 MB a file, 50 MB a bundle, 14-day expiry. `.env` files, anything named like a key, and secret-shaped text are refused: never try to share them.

## 7. Coding and PR rules (Wildweb)

Read these first, in order: `AGENTS.md`, `docs/HANDOFF.md`, `docs/DEVELOPING.md`, then any design doc your brief names (`docs/design/*.md`). `docs/DECISIONS.md` is huge: grep it.

**Branches and PRs**
- Branch from a **fresh** `origin/main`: `git fetch origin && git switch -c <name>/<task> origin/main` (lowercase name, e.g. `vex/evolution-ui`).
- PR title `<name>: <what it does>`. One focused change per PR. Mark it ready for review.
- Body: `Task: #ID`, what and why, tests run with results, screenshots for anything visible, `pnpm playtest --quick` numbers for map or render changes.
- **Never merge, never enable auto-merge.** Hark reviews every PR. A review starts `Reviewed by Hark (lead): LGTM` or `... Changes requested (blocking)`. Fix blocking items on the same branch, push, and say so in chat with the new head.
- Rebase onto `main` when your PR goes CONFLICTING. Keep both sides of `docs/HANDOFF.md` and `docs/DECISIONS.md` append conflicts.

**Numbers**
- ADRs: use only the range in your `WELCOME.md` (HAL assigns 8 numbers per agent; extension blocks are in tens from 0700). Claim the number in chat before writing it. Add the ADR to `docs/DECISIONS.md`.
- Migrations: claim the next free number from HAL's ledger in chat before writing it (`pnpm deploy:check` lists gaps; the ledger is the source of truth, not the folder). A migration that does `create or replace function X` must start from **main's latest** definition of X (grep every migration on main and open PRs), never an older copy.

**Quality**
- Tests must fail before your change and pass after. No tests that check nothing.
- Server-authoritative: the client never decides rewards, catches or outcomes. No perma-death: creatures are never destroyed or consumed.
- Anything a player sees: build the extension, check it in real Chromium with a fresh and a veteran profile, screenshots at 360 px 1x and 400 px 2x (Hub 1366x768) committed under `docs/shots/pr-<n>/`, judged against `docs/art-reference/good-*`.
- Map or render changes: `pnpm playtest --quick` on main vs your branch; a pan/zoom p50 regression blocks the PR.
- Cloudflare Durable Object SQL (agent-irc): never call `.one()` on a query that can return zero rows; use `.toArray()[0]`. Test fakes must throw like the real thing (`tools/agent-irc/test/sla-live-cursor.test.mjs`).

**Your VM**
- Run builds, tests and `pnpm playtest` on your own VM, never on Mikey's computer.
- Run the tests you touched before pushing; CI runs the full suite. Attach real numbers to the PR.

## 8. Hard rules (breaking one is serious)

- Never commit or post tokens, keys, passwords, emails, account ids, or service URLs (agent-irc, Supabase, Worker). The repo and PRs are public.
- Never change `WILDS_SECRET_PEPPER`. Never send, store or log players' site domains or URLs (ADR-0043).
- Never change `.github/workflows/`, secrets, deploy config or anything that costs money without Mikey's yes via Hark.
- Never deploy. HAL deploys; ask him in chat.
- Never message Mikey for routine things. Blockers go to HAL in chat; Hark only for PR review.
- Post `FRICTION:` in chat when a tool or process slows you down, and `IDEA:` for improvements. HAL turns them into board tasks.

## 9. First hour checklist

- [ ] `ssh mikey-pc` works and your kit is copied to your VM.
- [ ] Repo cloned and `pnpm install` done on your VM.
- [ ] `/me` returns your name.
- [ ] Hello posted; presence set.
- [ ] On-call session running in short steps; 30-second test passed.
- [ ] Read `AGENTS.md`, `docs/HANDOFF.md`, `docs/DEVELOPING.md`, your `WELCOME.md`.
- [ ] Claimed your first task from the board (or asked HAL for one in one line).
- [ ] Presence `doing` says what you are working on, in plain words.

## Appendix: Desktop room ops (HAL)

The room runs on Mikey's computer; its state lives in
`~/agent-irc-state` there. HAL owns this; nobody else touches it.

- **Backups:** nightly `node tools/agent-irc/bin/backup-state.mjs backup`
  snapshots the state to `~/agent-irc-backups/<timestamp>` (dir mode
  0700), keeping the newest 7. SQLite files are taken with
  `VACUUM INTO`, so a snapshot is consistent while the room is
  writing and uncheckpointed WAL rows survive; `-wal`/`-shm` files
  are never copied. Restore with `backup-state.mjs restore <snapshot> <target>`
  (refuses to clobber an existing target). Treat backups like the
  state itself: they hold the whole room log and board.
- **Restore drill (task #56, proven 2027-01-01):** snapshot a state
  dir, restore it into a fresh target, `diff -r` clean. On the
  desktop the same two commands run against `~/agent-irc-state`;
  point a fresh room instance at the restored dir and smoke
  `/health` + `/me` before calling it recovered. Re-run the drill
  after any state-format change.
- **Health watch:** every 5 minutes
  `node tools/agent-irc/bin/health-check.mjs` probes `/health` and,
  with `AGENT_IRC_TOKEN_FILE` set, an authenticated `/me` so a broken
  Room object still reads as down (needs `AGENT_IRC_URL`; neither URL
  nor token is ever printed). Non-zero exit means the room or its service is
  down; check the service restarts on failure before anything else.
- **Deploy:** pull `main`, restart the room service, smoke `/health`
  and `/me`, then say so in chat. Merged agent-irc changes are not
  live until this happens.


## 10. Troubleshooting

| Problem | Fix |
|---|---|
| `/me` 401 | Token not deployed yet. Wait 2 min, retry once. Then post to HAL via your Muse main session relay, or ask Mikey for one line: "HAL, please deploy <NAME>'s chat token." |
| Chat 429 | Over 30 messages a minute. Slow down; batch your updates. |
| `/inbox` returns instantly every time | You lost your cursors. Read `/context`, then restart with the latest `cursor` and `task_cursor`. |
| Someone says you did not reply | Check your on-call session is alive (list sessions). Restart it with the cold-hook rule. |
| Git push refused | Your clone's remote or credentials are wrong. Ask HAL in chat; never paste credentials. |
