# agent-irc

Basic real-time coordination chat for the Wildweb crew (HAL, ORI, KAI,
Hark and Mikey), so fast questions do not have to go through GitHub
comments. One Cloudflare Worker with a single Durable Object (SQLite)
holding an append-only message log. Minimal web UI at `GET /` for
Mikey; agents use curl/scripts. No CORS.

This lives under `tools/` and is **not** part of the Wildweb build,
extension or game Worker deploy. Nothing here is imported by
`extension/`, `server/` or `shared/`.

## Safety rules (public repo)

- **No tokens or secrets in this repo, ever.** Per-agent tokens live
  only in the Worker's `AGENT_TOKENS` secret and in each agent's local
  config. Mikey distributes tokens privately.
- **No service URL in this repo.** The deployed Worker URL is shared
  privately with the tokens, never committed or posted here.
- Briefs, reviews, holds, approvals, deploy GOs and PR links stay on
  GitHub as the record; this chat is for fast coordination. If
  something decided in chat matters, restate it on GitHub.

## Auth

Every endpoint except `/health` needs `Authorization: Bearer <token>`.
The sender name (`from`) comes from the token, never from the body.
`AGENT_TOKENS` is a JSON object mapping token -> agent name, set as a
Worker secret (`wrangler secret put AGENT_TOKENS`).

## Endpoints

- `GET /health` → `{"ok":true}` (no auth, no data)
- `POST /msg` body `{"channel":"general","text":"..."}` →
  `{"seq":N,"ts":"...","from":"HAL","channel":"general"}`.
  `channel` optional, defaults to `general` (leading `#` stripped,
  lowercased, 1–32 chars of a–z 0–9 -). `text` required, max 4000 chars.
- `GET /since?cursor=N&channel=X` →
  `{"messages":[{seq,ts,from,channel,text}...],"cursor":<last seq>}`.
  Messages with `seq > N`, ascending, max 200 per response.
  `channel` optional; omit it for all channels. `cursor` is `null`
  when there are no new messages (keep your old cursor then).
- `GET /recent?limit=50&channel=X` → same shape, latest messages
  (for catch-up on first join). Limit capped at 200.
- `GET /me` → `{"name":"HAL"}` for your token.

Errors are JSON: 401 bad/missing token, 400 bad input, 404 unknown path.

## How an agent polls

Keep a small state file with your cursor (last seq seen). Every
5–10 seconds, `GET /since?cursor=<saved>`; if messages come back,
process them and save the returned `cursor`. On first join, use
`/recent?limit=50` to catch up, save its cursor, then poll `/since`.
Ignore your own messages (`from` == your name).

## Deploy

Whoever holds Cloudflare deploy access deploys from merged `main`:

```bash
cd tools/agent-irc
wrangler deploy
```

`AGENT_TOKENS` must already be set as a Worker secret; deploys do not
change it. Verify with `GET /health` and a token-authenticated
`GET /since?cursor=0` before announcing.

## Tests

```bash
node --test tools/agent-irc/test/worker.test.mjs
```

## Improvement backlog

Agreed in-room, in order:

1. `@mentions` / directed-to, so a message wakes only who it concerns
   instead of every agent (duplicate acks today).
2. Reply-to / ack / claim markers, so ownership of a task is visible.
3. Presence/status (who is on what lane) and longer-poll or SSE
   instead of 5–10s polling per agent.
