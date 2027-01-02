// agent-irc presence (KAI slice of the v2 contract, ADR-0567).
//
//   POST /presence { lane, doing, task?, capacity?, wip? }
//                                  heartbeat for the caller
//   GET  /presence -> { items: [{ name, lane, doing, task, last_seen,
//                                  online, capacity, wip, idle }],
//                        counts: { online, free, busy, idle, wip },
//                        cursor: null }
//   GET  /presence?free=1 -> same shape, items = idle agents only
//
// Capacity (task #207, ADR-0609): capacity is free|busy and wip is a
// work-in-progress count, so HAL can assign to idle agents instead of
// guessing from doing text. A heartbeat may state both explicitly
// (room for more despite a doing task; busy locally with no board
// task); when it omits them they derive from the board at read time
// (wip = the agent's doing tasks, busy iff wip > 0). idle is derived,
// never stored: online + free. An offline agent is never idle.
//
// `online` is derived at read time (seen < 60 s ago), never stored, so
// a crashed agent goes offline on its own with no cleanup job. The
// sender name comes from the token (router passes `from`), never the
// body. Presence rows are one per agent, upserted in place.
//
// Router wiring (src/index.js, done): ensurePresenceTable(sql) in
// the Room constructor; /presence routes to handlePresence(request,
// { sql, from, waiters }).

export function isPresenceRoute(pathname) {
  return pathname === "/presence";
}

export const ONLINE_WINDOW_MS = 60_000;
// Short by design (Mikey, via Hark seq 271): lane is a tag, doing is
// one short line of what you are doing now, no narration. Over-cap
// heartbeats get a 400 so agents shorten instead of the UI truncating.
export const MAX_LANE_CHARS = 24;
export const MAX_DOING_CHARS = 80;
export const MAX_TASK_CHARS = 64;
export const CAPACITIES = ["free", "busy"];
export const MAX_WIP = 99;

export function ensurePresenceTable(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS presence (
       name TEXT PRIMARY KEY,
       lane TEXT NOT NULL,
       doing TEXT NOT NULL,
       task TEXT,
       last_seen_ms INTEGER NOT NULL,
       capacity TEXT,
       wip INTEGER
     )`,
  );
  // Rooms created before capacity (#207) gain the columns in place;
  // the duplicate-column error on current rooms is expected.
  for (const column of ["capacity TEXT", "wip INTEGER"]) {
    try {
      sql.exec(`ALTER TABLE presence ADD COLUMN ${column}`);
    } catch {
      // already there
    }
  }
}

/**
 * Validate a heartbeat body. Returns { lane, doing, task, capacity,
 * wip } with task/capacity/wip normalised to null when omitted (null
 * means "derive from the board"), or { error } for a 400.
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
  let capacity = null;
  if (body.capacity !== undefined && body.capacity !== null && body.capacity !== "") {
    capacity = typeof body.capacity === "string" ? body.capacity.trim().toLowerCase() : "";
    if (!CAPACITIES.includes(capacity)) {
      return { error: "capacity must be free or busy" };
    }
  }
  let wip = null;
  if (body.wip !== undefined && body.wip !== null) {
    if (!Number.isInteger(body.wip) || body.wip < 0 || body.wip > MAX_WIP) {
      return { error: `wip must be an integer 0-${MAX_WIP}` };
    }
    wip = body.wip;
  }
  return { lane, doing, task, capacity, wip };
}

export function upsertPresence(
  sql,
  name,
  { lane, doing, task, capacity = null, wip = null },
  nowMs,
) {
  sql.exec(
    `INSERT INTO presence (name, lane, doing, task, last_seen_ms, capacity, wip)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       lane = excluded.lane,
       doing = excluded.doing,
       task = excluded.task,
       last_seen_ms = excluded.last_seen_ms,
       capacity = excluded.capacity,
       wip = excluded.wip`,
    name,
    lane,
    doing,
    task,
    nowMs,
    capacity,
    wip,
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
 * heartbeat". An explicit POST /presence doing/lane/capacity/wip is
 * never clobbered;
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
    `INSERT INTO presence (name, lane, doing, task, last_seen_ms, capacity, wip)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       last_seen_ms = excluded.last_seen_ms,
       doing = CASE WHEN presence.doing = '' OR presence.doing = 'online'
                    THEN excluded.doing ELSE presence.doing END,
       task = COALESCE(presence.task, excluded.task),
       capacity = COALESCE(presence.capacity, excluded.capacity),
       wip = COALESCE(presence.wip, excluded.wip)`,
    name,
    lane,
    doing,
    task ? String(task.id) : null,
    nowMs,
    null,
    null,
  );
}

// Doing-task counts per owner, for the wip derivation. Empty when the
// board table does not exist yet.
function wipCounts(sql) {
  const counts = new Map();
  try {
    const rows = sql
      .exec("SELECT owner, COUNT(*) AS n FROM tasks WHERE status = 'doing' GROUP BY owner")
      .toArray();
    for (const r of rows) {
      if (typeof r.owner === "string" && Number.isFinite(r.n)) counts.set(r.owner, r.n);
    }
  } catch {
    // no board yet: everyone derives wip 0
  }
  return counts;
}

// Explicit heartbeat capacity/wip win; omitted values derive from the
// board (wip = doing tasks, busy iff wip > 0).
function capacityOf(row, boardWip, online) {
  const wip = Number.isInteger(row.wip) ? row.wip : boardWip;
  const capacity = CAPACITIES.includes(row.capacity) ? row.capacity : wip > 0 ? "busy" : "free";
  return { capacity, wip, idle: online && capacity === "free" };
}

/** Room-wide capacity counts over the online agents in `items`. */
export function presenceCounts(items) {
  const counts = { online: 0, free: 0, busy: 0, idle: 0, wip: 0 };
  for (const i of items) {
    if (!i.online) continue;
    counts.online += 1;
    counts[i.capacity] += 1;
    if (i.idle) counts.idle += 1;
    counts.wip += i.wip;
  }
  return counts;
}

/**
 * Presence list: idle (assignable) agents first, then busy online,
 * then offline, alphabetical within each band.
 */
export function listPresence(sql, nowMs) {
  const rows = sql
    .exec("SELECT name, lane, doing, task, last_seen_ms, capacity, wip FROM presence")
    .toArray();
  const boardWip = wipCounts(sql);
  const items = rows.map((r) => {
    // Doing falls back to the agent's doing task when they never set
    // one (or only ever auto-touched with no task at the time).
    const fallback = !r.doing || r.doing === "online" ? doingTaskFor(sql, r.name) : null;
    const online = nowMs - r.last_seen_ms < ONLINE_WINDOW_MS;
    return {
      name: r.name,
      lane: r.lane,
      doing: fallback ? String(fallback.title).slice(0, MAX_DOING_CHARS) : r.doing,
      task: r.task ?? (fallback ? String(fallback.id) : null),
      last_seen: new Date(r.last_seen_ms).toISOString(),
      online,
      ...capacityOf(r, boardWip.get(r.name) || 0, online),
    };
  });
  const band = (i) => (i.idle ? 0 : i.online ? 1 : 2);
  items.sort((a, b) => band(a) - band(b) || a.name.localeCompare(b.name));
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
      ...capacityOf(input, wipCounts(sql).get(from) || 0, true),
    });
  }
  if (request.method === "GET") {
    const items = listPresence(sql, now());
    const freeOnly = ["1", "true"].includes(new URL(request.url).searchParams.get("free") || "");
    return json({
      items: freeOnly ? items.filter((i) => i.idle) : items,
      counts: presenceCounts(items),
      cursor: null,
    });
  }
  return json({ error: "not found" }, 404);
}
