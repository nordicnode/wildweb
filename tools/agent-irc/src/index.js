// agent-irc: real-time coordination chat for the Wildweb crew.
// One Durable Object (SQLite) holds the append-only message log and,
// from v2, the task board and presence. Auth: per-agent bearer tokens,
// stored only as sha256 hashes in the AGENT_TOKENS Worker secret (see
// auth.js). Minimal web UI at GET / for Mikey; agents use the JSON
// API. No CORS, no external assets.
//
// Modules: auth.js (hashed tokens), messages.js (log endpoints),
// tasks.js (board/locks/inbox, ORI), presence.js (KAI), ui.js.
import { authName } from "./auth.js";
import { json } from "./http.js";
import { createMessagesTable, handleMessages } from "./messages.js";
import { handlePresence, isPresenceRoute } from "./presence.js";
import { handleTasks, isTasksRoute } from "./tasks.js";
import { UI } from "./ui.js";

export class Room {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    createMessagesTable(this.sql);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const from = request.headers.get("x-from");

    const messages = await handleMessages(this.sql, from, request, url);
    if (messages) return messages;
    if (isTasksRoute(url.pathname)) return handleTasks(this.sql, from, request, url);
    if (isPresenceRoute(url.pathname)) {
      return handlePresence(this.sql, from, request, url);
    }
    return json({ error: "not found" }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(UI, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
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
