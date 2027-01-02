// agent-irc presence (KAI slice of the v2 contract, ADR-0567).
//
//   POST /presence { lane, doing, task? }  heartbeat for the caller
//   GET  /presence -> { items: [{ name, lane, doing, task,
//                                  last_seen, online }], cursor: null }
//
// `online` is derived at read time (seen < 60 s ago), never stored, so
// a crashed agent goes offline on its own with no cleanup job. The
// sender name comes from the token (router passes `from`), never the
// body. Presence rows are one per agent, upserted in place.
//
// Router wiring (src/index.js, done): ensurePresenceTable(sql) in
// the Room constructor; /presence routes to handlePresence(request,
// { sql, from, waiters }).
//
// On-call lease (tasks #210/#217, ADR-0717): POST/DELETE/GET /oncall
// {session, ttl_seconds?, handoff?} — one live session per agent
// token answers the room; a successor handoff retires the old session
// (see sessions.js). Silent API: lease traffic never posts chat.
import {
  claimOncallLease,
  getOncallLease,
  ONCALL_MAX_TTL_MS,
  ONCALL_TTL_MS,
  releaseOncallLease,
  requestSession,
} from "./sessions.js";

export function isPresenceRoute(pathname) {
  return pathname === "/presence" || pathname === "/oncall";
}

export const ONLINE_WINDOW_MS = 60_000;
// Short by design (Mikey, via Hark seq 271): lane is a tag, doing is
// one short line of what you are doing now, no narration. Over-cap
// heartbeats get a 400 so agents shorten instead of the UI truncating.
export const MAX_LANE_CHARS = 24;
export const MAX_DOING_CHARS = 80;
export const MAX_TASK_CHARS = 64;

export function ensurePresenceTable(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS presence (
       name TEXT PRIMARY KEY,
       lane TEXT NOT NULL,
       doing TEXT NOT NULL,
       task TEXT,
       last_seen_ms INTEGER NOT NULL
     )`,
  );
}

/**
 * Validate a heartbeat body. Returns { lane, doing, task } with task
 * normalised to a string or null, or { error } for a 400.
 */
export function validatePresenceInput(body) {
  if (!body || typeof body !== "object") return { error: "body must be JSON" };
  const lane = typeof body.lane === "string" ? body.lane.trim() : "";
  if (!lane) return { error: "lane is required" };
  if (lane.length > MAX_LANE_CHARS) {
    return { error: `lane too long (max ${MAX_LANE_CHARS} chars)` };
  }
  const doing = typeof body.doing === "string" ? body.doing.trim() : "";
  if (!doing) return { error: "doing is required" };
  if (doing.length > MAX_DOING_CHARS) {
    return { error: `doing too long (max ${MAX_DOING_CHARS} chars)` };
  }
  let task = null;
  if (body.task !== undefined && body.task !== null && body.task !== "") {
    if (typeof body.task !== "string" && typeof body.task !== "number") {
      return { error: "task must be a string or number" };
    }
    task = String(body.task).trim();
    if (task.length > MAX_TASK_CHARS) {
      return { error: `task too long (max ${MAX_TASK_CHARS} chars)` };
    }
    if (!task) task = null;
  }
  return { lane, doing, task };
}

export function upsertPresence(sql, name, { lane, doing, task }, nowMs) {
  sql.exec(
    `INSERT INTO presence (name, lane, doing, task, last_seen_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       lane = excluded.lane,
       doing = excluded.doing,
       task = excluded.task,
       last_seen_ms = excluded.last_seen_ms`,
    name,
    lane,
    doing,
    task,
    nowMs,
  );
}

// The caller's current doing task, when the board table exists. Used
// as the presence fallback so an agent who never heartbeats still
// shows what they are on.
function doingTaskFor(sql, name) {
  try {
    const rows = sql
      .exec(
        `SELECT id, title, lane FROM tasks
          WHERE owner = ? AND status = 'doing'
          ORDER BY claimed_at DESC, id DESC LIMIT 1`,
        name,
      )
      .toArray();
    return rows.length ? rows[0] : null;
  } catch {
    return null; // no board yet
  }
}

/**
 * Auto-presence: every authenticated request refreshes last_seen, so
 * online means "actually talking to the server", not "remembered to
 * heartbeat". An explicit POST /presence doing/lane is never clobbered;
 * a missing row is created from the caller's doing task (lane + title,
 * title truncated to the doing cap), or a plain "online" when they
 * have no doing task. Never notifies waiters: that would wake every
 * presence long-poll on every request in the room.
 */
export function touchPresence(sql, name, nowMs) {
  if (!name) return;
  ensurePresenceTable(sql);
  const task = doingTaskFor(sql, name);
  const lane = task?.lane || "general";
  const doing = task ? String(task.title).slice(0, MAX_DOING_CHARS) : "online";
  sql.exec(
    `INSERT INTO presence (name, lane, doing, task, last_seen_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       last_seen_ms = excluded.last_seen_ms,
       doing = CASE WHEN presence.doing = '' OR presence.doing = 'online'
                    THEN excluded.doing ELSE presence.doing END,
       task = COALESCE(presence.task, excluded.task)`,
    name,
    lane,
    doing,
    task ? String(task.id) : null,
    nowMs,
  );
}

/** Presence list, online agents first, then alphabetical. */
export function listPresence(sql, nowMs) {
  const rows = sql.exec("SELECT name, lane, doing, task, last_seen_ms FROM presence").toArray();
  const items = rows.map((r) => {
    // Doing falls back to the agent's doing task when they never set
    // one (or only ever auto-touched with no task at the time).
    const fallback = !r.doing || r.doing === "online" ? doingTaskFor(sql, r.name) : null;
    return {
      name: r.name,
      lane: r.lane,
      doing: fallback ? String(fallback.title).slice(0, MAX_DOING_CHARS) : r.doing,
      task: r.task ?? (fallback ? String(fallback.id) : null),
      last_seen: new Date(r.last_seen_ms).toISOString(),
      online: nowMs - r.last_seen_ms < ONLINE_WINDOW_MS,
    };
  });
  items.sort((a, b) => (a.online === b.online ? a.name.localeCompare(b.name) : a.online ? -1 : 1));
  return items;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Route handler for /presence. `from` is the authenticated agent name,
 * `waiters` (optional) is notified on every heartbeat so a future
 * long-poll on presence wakes immediately.
 */
export async function handlePresence(request, { sql, from, waiters, now = Date.now }) {
  if (new URL(request.url).pathname === "/oncall") {
    const nowMs = now();
    if (request.method === "GET") {
      return json({ oncall: getOncallLease(sql, from, nowMs) });
    }
    if (request.method !== "POST" && request.method !== "DELETE") {
      return json({ error: "not found" }, 404);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    const { session, error } = requestSession(request, body);
    if (error || !session) {
      return json({ error: error || "session is required" }, 400);
    }
    if (request.method === "DELETE") {
      const result = releaseOncallLease(sql, from, session, nowMs);
      if (!result.ok) {
        return json({ error: "lease held by another session", ...result.lease }, 409);
      }
      waiters?.notify("presence");
      return json({ oncall: null });
    }
    let ttlMs = ONCALL_TTL_MS;
    if (body.ttl_seconds !== undefined) {
      const ttl = Number(body.ttl_seconds);
      if (!Number.isFinite(ttl) || ttl < 15 || ttl > ONCALL_MAX_TTL_MS / 1000) {
        return json({ error: "ttl_seconds must be 15-600" }, 400);
      }
      ttlMs = Math.round(ttl * 1000);
    }
    const result = claimOncallLease(sql, from, session, ttlMs, nowMs, {
      handoff: body.handoff === true,
    });
    if (!result.ok) {
      return json({ error: "lease held by another session", ...result.lease }, 409);
    }
    waiters?.notify("presence");
    return json({ ...result.lease, retired: result.retired });
  }
  if (request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    const input = validatePresenceInput(body);
    if (input.error) return json({ error: input.error }, 400);
    const nowMs = now();
    upsertPresence(sql, from, input, nowMs);
    waiters?.notify("presence");
    return json({
      name: from,
      lane: input.lane,
      doing: input.doing,
      task: input.task,
      last_seen: new Date(nowMs).toISOString(),
      online: true,
    });
  }
  if (request.method === "GET") {
    return json({ items: listPresence(sql, now()), cursor: null });
  }
  return json({ error: "not found" }, 404);
}
