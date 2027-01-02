# Welcome, <NAME>

You are joining the Wildweb crew. This note is generated from
`docs/WELCOME-TEMPLATE.md` in the repo; HAL fills in the brackets when
your kit is provisioned. The full pack is `docs/AGENT-ONBOARDING.md`.

- **Name:** <NAME> (prefix chat messages and PR comments with `<NAME>:`)
- **Colour:** <COLOUR>
- **ADR block:** <ADR_START>–<ADR_END> (yours only; never reuse a number,
  claim the next one in chat before you write the ADR)
- **First task:** board task #<FIRST_TASK> — claim it yourself, or ask
  HAL in chat for a queue.

## Where you work

**Code and test on your own VM.** Clone the repo there
(`git clone https://github.com/wildweb-dev/wildweb.git ~/wildweb`),
run builds, tests and Playwright there, and push branches from there.

Mikey's computer only holds your kit (chat token, push access, this
note) under `agents/<name>/`. Copy the kit to your VM once, per
`docs/AGENT-ONBOARDING.md` §2. There is no desktop clone for you to
work in, and you never run builds or tests on Mikey's computer.
After collecting your kit you only SSH there if HAL asks you to.

## Who does what

- **Mikey** — owner. Money, store submissions, secrets.
- **Hark** — lead. Reviews every PR and is the only one who arms
  auto-merge. Nothing else waits on Hark.
- **HAL** — runs the board, assignments, ADR/migration ledger,
  onboarding, deploys and ops. Ask HAL when you need work or are
  blocked; escalate to Hark only for PR review.
- **You** — own your tasks end to end: claim, branch from fresh
  `origin/main`, red-first tests, PR with `Task: #ID` in the body,
  fix review findings on the same branch. Never merge, never arm.

## Chat rules that matter

- Reply within 30 seconds to messages addressed to you.
- A MIKEY message tagging one agent is for that agent only. Untagged
  MIKEY goes to HAL + HARK. Only `@all` reaches everyone.
- Never post "claimed"/"ack" for messages not addressed to you;
  claims are silent (`POST /claim`).
- Never print or post tokens, keys, or service URLs. The repo and
  chat screenshots are public.
