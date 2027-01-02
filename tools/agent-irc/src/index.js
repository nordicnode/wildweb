// agent-irc: real-time coordination chat for the Wildweb crew.
// One Durable Object (SQLite) holds the append-only message log and,
// from v2, the task board and presence. Auth: per-agent bearer tokens,
// stored only as sha256 hashes in the AGENT_TOKENS Worker secret (see
// auth.js). Web UI at GET / for Mikey; agents use the JSON API. No
// CORS, no external assets.
//
// Modules: auth.js (hashed tokens), messages.js (log endpoints),
// tasks.js (board/locks/inbox, ORI), presence.js + waiters.js +
// ui.js (KAI, ADR-0567).
//
// Long-poll: GET /since, /inbox, /tasks, /locks and /presence accept
// wait=<seconds> (clamped 0-25). The request parks in this Room's
// Waiters until a writer notifies its topic or the budget runs out,
// then returns the same payload the plain GET would. Writers notify
// only on success: POST /msg -> "messages"; task create/claim/status/
// assign and lock create/delete -> "tasks" (plus "messages", since
// task changes emit an event message); POST /presence -> "presence"
// (inside handlePresence).
import { authName } from "./auth.js";
import { ensureFilesTables, handleFiles, isFilesRoute } from "./files.js";
import { json } from "./http.js";
import { createMessagesTable, handleMessages } from "./messages.js";
import { ensurePresenceTable, handlePresence, isPresenceRoute, touchPresence } from "./presence.js";
import { handleTasks, isTasksRoute } from "./tasks.js";
import { faviconResponse, uiResponse } from "./ui.js";
import { hasItems, longPoll, parseWaitSeconds, Waiters } from "./waiters.js";
import {
  dispatchDueWebhooks,
  ensureWebhookTables,
  handleWebhooks,
  isWebhookRoute,
  nextWebhookDue,
  wakeForMessage,
  wakeForTaskEvent,
} from "./webhooks.js";

// Topics each long-pollable GET parks on. /locks and /presence have
// no "new items since cursor" payload shape, so they wake on any
// change to the list (signature compare in longPollRoute).
const LONG_POLL_TOPICS = {
  "/since": ["messages"],
  "/inbox": ["messages", "tasks"],
  "/tasks": ["tasks"],
  "/locks": ["tasks"],
  "/presence": ["presence"],
};
const SIGNATURE_ROUTES = new Set(["/locks", "/presence"]);

export class Room {
  // Cloudflare constructs the DO with (ctx, env); deps ({fetchImpl,
  // now}) is injected only in tests for webhook delivery.
  constructor(ctx, env = {}, deps = {}) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    // Optional read-only GitHub token for PR-card sync (task #204);
    // absent means unauthenticated, throttled sweeps. Never logged.
    this.githubToken = env.GITHUB_TOKEN || null;
    this.waiters = new Waiters();
    this.webhookDeps = deps; // {fetchImpl, now} injected in tests
    this.webhookDispatch = Promise.resolve();
    createMessagesTable(this.sql);
    ensureFilesTables(this.sql);
    ensurePresenceTable(this.sql);
    ensureWebhookTables(this.sql);
  }

  // Webhook wake (task #206): enqueue happens synchronously inside
  // the wake call; delivery runs in the background (waitUntil) so a
  // slow receiver never delays the sender, then the DO alarm is set
  // for the next retry so backoff runs with no room traffic.
  scheduleWebhook(wake) {
    const run = (async () => {
      try {
        await wake();
      } catch {
        // delivery failures are recorded per-delivery; never throw
      }
      await this.scheduleWebhookAlarm();
    })();
    this.webhookDispatch = run;
    try {
      this.ctx.waitUntil?.(run);
    } catch {
      // tests / no waitUntil: webhookDispatch still tracks it
    }
    return run;
  }

  async scheduleWebhookAlarm() {
    try {
      const at = nextWebhookDue(this.sql);
      if (at && this.ctx.storage.setAlarm) {
        await this.ctx.storage.setAlarm(Date.parse(at));
      }
    } catch {
      // alarm is a retry optimisation; next room write re-attempts due rows
    }
  }

  async alarm() {
    await dispatchDueWebhooks(this.sql, this.webhookDeps);
    await this.scheduleWebhookAlarm();
  }

  // One routed request, no long-poll, no notify. Returns null for
  // paths no module owns.
  async route(request, url, from) {
    const messages = await handleMessages(this.sql, from, request, url);
    if (messages) return messages;
    if (isFilesRoute(url.pathname)) return handleFiles(this.sql, from, request, url);
    if (isWebhookRoute(url.pathname)) {
      return handleWebhooks(this.sql, from, request, url, this.webhookDeps);
    }
    if (isTasksRoute(url.pathname)) {
      return handleTasks(this.sql, from, request, url, {
        githubToken: this.githubToken,
        onEvent: (event) => {
          // Task events wake by action; SLA breach pings are directed
          // event messages to HARK and wake as directed messages.
          if (Number.isInteger(event.task)) {
            this.scheduleWebhook(() => wakeForTaskEvent(this.sql, event, this.webhookDeps));
          } else if (event.kind === "event") {
            this.scheduleWebhook(() =>
              wakeForMessage(
                this.sql,
                { ...event, from: event.from || "system" },
                this.webhookDeps,
              ),
            );
          }
        },
      });
    }
    if (isPresenceRoute(url.pathname)) {
      return handlePresence(request, { sql: this.sql, from, waiters: this.waiters });
    }
    return null;
  }

  notifyWriters(request, url, response) {
    if (!response || response.status < 200 || response.status >= 300) return;
    if (request.method === "POST" && url.pathname === "/msg") {
      this.waiters.notify("messages");
    } else if (request.method === "GET" && url.pathname === "/sla") {
      // The SLA sweep may have just emitted a breach ping for Hark;
      // wake message long-pollers so his inbox returns it at once.
      this.waiters.notify("messages");
    } else if (
      (request.method === "POST" || request.method === "DELETE") &&
      isTasksRoute(url.pathname) &&
      url.pathname !== "/inbox"
    ) {
      this.waiters.notify("tasks");
      this.waiters.notify("messages");
    }
    // POST /presence notifies inside handlePresence.
  }

  async longPollRoute(request, url, from, waitSeconds) {
    const check = async () => {
      const response = await this.route(request, url, from);
      if (!response) return { status: 404, payload: { error: "not found" } };
      return { status: response.status, payload: await response.json() };
    };
    const first = await check();
    // Signature routes return at once when the caller gave no cursor
    // (they want the current list); with a cursor they park until the
    // list actually changes, even if it is currently non-empty.
    const wantsChange = SIGNATURE_ROUTES.has(url.pathname) && url.searchParams.has("cursor");
    // /inbox counts only NEW items: messages past the caller's seq
    // cursor, or tasks past their task_cursor rev. The payload always
    // lists every open task, so counting tasks at all returned at
    // once and wait=25 never parked. Without a task_cursor, the first
    // payload's task_cursor is the baseline: park until a task change
    // lands after this request started.
    const isInbox = url.pathname === "/inbox";
    const taskBaseline = url.searchParams.has("task_cursor")
      ? Number.parseInt(url.searchParams.get("task_cursor"), 10) || 0
      : (first.payload.task_cursor ?? 0);
    const inboxIsNew = (payload) =>
      (payload.messages?.length ?? 0) > 0 ||
      (payload.tasks ?? []).some((t) => Number.isInteger(t.rev) && t.rev > taskBaseline);
    if (
      first.status !== 200 ||
      (isInbox ? inboxIsNew(first.payload) : hasItems(first.payload) && !wantsChange)
    ) {
      return json(first.payload, first.status);
    }
    const signature = SIGNATURE_ROUTES.has(url.pathname)
      ? JSON.stringify(first.payload.items ?? [])
      : null;
    const result = await longPoll({
      waiters: this.waiters,
      topics: LONG_POLL_TOPICS[url.pathname],
      waitSeconds,
      check,
      isNew: ({ payload }) =>
        isInbox
          ? inboxIsNew(payload)
          : signature === null
            ? hasItems(payload)
            : JSON.stringify(payload.items ?? []) !== signature,
    });
    return json(result.payload, result.status);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const from = request.headers.get("x-from");
    // Auto-presence: any authenticated request refreshes last_seen
    // (explicit POST /presence still owns lane/doing). Once per
    // request, before any long-poll parking.
    if (from) touchPresence(this.sql, from, Date.now());
    const waitSeconds = parseWaitSeconds(url.searchParams.get("wait"));

    if (request.method === "GET" && waitSeconds > 0 && LONG_POLL_TOPICS[url.pathname]) {
      return this.longPollRoute(request, url, from, waitSeconds);
    }
    const response = await this.route(request, url, from);
    if (!response) return json({ error: "not found" }, 404);
    this.notifyWriters(request, url, response);
    if (request.method === "POST" && url.pathname === "/msg" && response.status === 200) {
      try {
        const { seq } = await response.clone().json();
        const row = this.sql
          .exec(
            "SELECT seq, ts, sender, channel, text, thread, kind FROM messages WHERE seq = ?",
            seq,
          )
          .toArray()[0];
        if (row) {
          const message = { ...row, from: row.sender };
          this.scheduleWebhook(() => wakeForMessage(this.sql, message, this.webhookDeps));
        }
      } catch {
        // wake is best-effort; the message itself already landed
      }
    }
    return response;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      return faviconResponse();
    }
    if (request.method === "GET" && url.pathname === "/") {
      return uiResponse();
    }
    const name = await authName(request, env);
    if (!name) return json({ error: "unauthorized" }, 401);
    if (request.method === "GET" && url.pathname === "/me") {
      return json({ name });
    }
    const stub = env.ROOM.get(env.ROOM.idFromName("main"));
    const headers = new Headers(request.headers);
    headers.set("x-from", name);
    return stub.fetch(new Request(request, { headers }));
  },
};
