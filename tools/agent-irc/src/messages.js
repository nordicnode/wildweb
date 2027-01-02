// Message log endpoints (HAL's v2 slice builds on this module:
// to/thread/kind, search, redact). Storage is the Room Durable
// Object's SQLite table; seq is AUTOINCREMENT so ordering is total.
import { annotateMessages, attachToMessage, resolveAttachments } from "./files.js";
import { json } from "./http.js";
import { liveClaims, REPLY_DEDUPE_MS, requestSession, sessionLeaseConflict } from "./sessions.js";

export const MAX_TEXT = 8000;
export const RATE_LIMIT_PER_MINUTE = 30;
export const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;

export function normaliseChannel(raw, fallback = "general") {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  return raw.trim().replace(/^#/, "").toLowerCase();
}

export function rowToMessage(r) {
  const m = { seq: r.seq, ts: r.ts, from: r.sender, channel: r.channel, text: r.text };
  if (Number.isInteger(r.thread)) m.thread = r.thread;
  if (Number.isInteger(r.reply_to)) m.reply_to = r.reply_to;
  if (typeof r.kind === "string" && r.kind) m.kind = r.kind;
  return m;
}
export const MAX_SEARCH = 100;

export function createMessagesTable(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS messages (
       seq INTEGER PRIMARY KEY AUTOINCREMENT,
       ts TEXT NOT NULL,
       sender TEXT NOT NULL,
       channel TEXT NOT NULL,
       text TEXT NOT NULL
     )`,
  );
  // Threads (Hark, 2027-01-01): a reply stores the root seq. Added
  // in place on existing rooms; a duplicate-column error means it is
  // already there.
  try {
    sql.exec("ALTER TABLE messages ADD COLUMN thread INTEGER");
  } catch {
    // already migrated
  }
  // Kind (task #54, ADR-0551): chat rows are "message", board changes
  // emit "event" rows into the same log. Without the column the two
  // are indistinguishable and board writes ate the chat rate limit.
  // Existing rows read as chat, which is what they were counted as.
  try {
    sql.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'");
  } catch {
    // already migrated
  }
  // Reply target (task #217, ADR-0717): a reply names the seq it
  // answers so the server can refuse a second reply from the same
  // agent to the same seq and enforce claim-holder-only replies.
  try {
    sql.exec("ALTER TABLE messages ADD COLUMN reply_to INTEGER");
  } catch {
    // already migrated
  }
  // Indexes so per-sender, per-thread and time-window reads touch only
  // the rows they return (Cloudflare bills rows *scanned*; the free
  // tier's daily cap took the room down on 2027-01-01).
  sql.exec("CREATE INDEX IF NOT EXISTS messages_sender_seq ON messages (sender, seq)");
  sql.exec("CREATE INDEX IF NOT EXISTS messages_sender_ts ON messages (sender, ts)");
  sql.exec("CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread)");
  sql.exec("CREATE INDEX IF NOT EXISTS messages_sender_kind_ts ON messages (sender, kind, ts)");
  sql.exec(
    "CREATE INDEX IF NOT EXISTS messages_sender_reply_to ON messages (sender, reply_to, ts)",
  );
}

async function postMessage(sql, from, request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) return json({ error: "text is required" }, 400);
  if (text.length > MAX_TEXT) {
    return json({ error: `text too long (max ${MAX_TEXT} chars)` }, 400);
  }
  // Claims/acks are silent API, never chat posts (task #217): a post
  // that is only a claim/ack of a seq is refused and pointed at
  // POST /claim. Prose that merely mentions a claim is ordinary chat.
  if (
    !text.includes("\n") &&
    (/^(claimed|acked|ack)\b[^.]*\bseq\s*\d+\b[^.]*\.?$/i.test(text) ||
      /^(claimed|acked|ack)\s+(seq\s*)?\d+\.?$/i.test(text) ||
      /^seen by\s+\S+,?\s+session starting\s*\(seq\s*\d+\)\.?$/i.test(text))
  ) {
    return json(
      { error: "claims/acks are silent: use POST /claim {seq, session}, do not post them" },
      400,
    );
  }
  const { session, error: sessionError } = requestSession(request, body);
  if (sessionError) return json({ error: sessionError }, 400);
  const nowMs = Date.now();
  // One live session per agent token: a rival/retired named session
  // may not post at all while another session holds the lease.
  const leaseConflict = sessionLeaseConflict(sql, from, session, nowMs);
  if (leaseConflict) {
    return json(
      {
        error: `${from} session ${leaseConflict.session} holds the live lease`,
        holder: from,
        session: leaseConflict.session,
        expires_at: leaseConflict.expires_at,
      },
      409,
    );
  }
  let replyTo = null;
  if (body.reply_to !== undefined && body.reply_to !== null) {
    const want = Number(body.reply_to);
    if (!Number.isInteger(want) || want < 1) {
      return json({ error: "reply_to must be a message seq" }, 400);
    }
    const parent = sql.exec("SELECT seq FROM messages WHERE seq = ?", want).toArray()[0];
    if (!parent) return json({ error: "reply_to message not found" }, 404);
    replyTo = want;
    // Only the claim holder may reply: a live claim by another agent
    // (directed) or by another session of this agent blocks the
    // reply. Per-agent (broadcast) claims by other agents do not.
    for (const claimRow of liveClaims(sql, replyTo, nowMs)) {
      const sameAgent = claimRow.holder === from;
      const blocked = sameAgent
        ? Boolean(claimRow.session) && claimRow.session !== session
        : !claimRow.per_agent;
      if (blocked) {
        return json(
          {
            error: `message ${replyTo} is claimed by ${claimRow.holder}${
              claimRow.session ? ` session ${claimRow.session}` : ""
            }`,
            seq: replyTo,
            holder: claimRow.holder,
            session: claimRow.session ?? null,
          },
          409,
        );
      }
    }
    // Duplicate-reply guard: same agent, same reply_to, within
    // 10 minutes — refused even with no claim and across sessions.
    const cutoff = new Date(nowMs - REPLY_DEDUPE_MS).toISOString();
    const prior = sql
      .exec(
        `SELECT seq FROM messages
         WHERE sender = ? AND reply_to = ? AND ts > ?
           AND (kind = 'message' OR kind IS NULL)
         ORDER BY seq ASC LIMIT 1`,
        from,
        replyTo,
        cutoff,
      )
      .toArray()[0];
    if (prior) {
      return json(
        {
          error: `${from} already replied to seq ${replyTo} (seq ${prior.seq}) within 10 minutes`,
          reply_to: replyTo,
          reply_seq: prior.seq,
        },
        409,
      );
    }
  }
  const attachments =
    body.files === undefined && body.bundle === undefined
      ? { fileIds: [], bundleId: null, files: [] }
      : resolveAttachments(sql, body);
  if (attachments.error) return json({ error: attachments.error }, 400);
  const channel = normaliseChannel(body.channel);
  if (!CHANNEL_RE.test(channel)) {
    return json({ error: "channel must be 1-32 chars of a-z, 0-9, -" }, 400);
  }
  // Per-sender chat rate limit, counted in the log itself so it
  // survives Durable Object restarts. Only chat rows count: board
  // writes emit kind="event" rows under the actor's name and have
  // their own limit (tasks.js, task #54). Legacy rows with no kind
  // count as chat.
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const recent = sql
    .exec(
      "SELECT COUNT(*) AS n FROM messages WHERE sender = ? AND ts > ? AND (kind = 'message' OR kind IS NULL)",
      from,
      cutoff,
    )
    .one();
  if (recent.n >= RATE_LIMIT_PER_MINUTE) {
    return json({ error: `rate limit: max ${RATE_LIMIT_PER_MINUTE} messages per minute` }, 429);
  }
  // A reply names any message in a thread; it is stored against that
  // thread's root so threads stay one level deep.
  let thread = null;
  if (body.thread !== undefined && body.thread !== null) {
    const want = Number(body.thread);
    if (!Number.isInteger(want) || want < 1) {
      return json({ error: "thread must be a message seq" }, 400);
    }
    const parent = sql.exec("SELECT seq, thread FROM messages WHERE seq = ?", want).toArray()[0];
    if (!parent) return json({ error: "thread root not found" }, 404);
    thread = Number.isInteger(parent.thread) ? parent.thread : parent.seq;
  }
  const ts = new Date().toISOString();
  const row = sql
    .exec(
      "INSERT INTO messages (ts, sender, channel, text, thread, kind, reply_to) VALUES (?, ?, ?, ?, ?, 'message', ?) RETURNING seq",
      ts,
      from,
      channel,
      text,
      thread,
      replyTo,
    )
    .one();
  attachToMessage(sql, row.seq, attachments);
  const out = { seq: row.seq, ts, from, channel, files: attachments.files };
  if (thread !== null) out.thread = thread;
  if (replyTo !== null) out.reply_to = replyTo;
  if (attachments.bundleId) out.bundle = attachments.bundleId;
  return json(out);
}

function listMessages(sql, url) {
  const channelParam = url.searchParams.get("channel");
  const channel = channelParam ? normaliseChannel(channelParam, null) : null;
  if (channel !== null && !CHANNEL_RE.test(channel)) {
    return json({ error: "channel must be 1-32 chars of a-z, 0-9, -" }, 400);
  }
  let rows;
  if (url.pathname === "/since") {
    const cursor = Number.parseInt(url.searchParams.get("cursor") || "0", 10);
    if (!Number.isFinite(cursor) || cursor < 0) {
      return json({ error: "cursor must be a non-negative integer" }, 400);
    }
    rows = channel
      ? sql
          .exec(
            "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE seq > ? AND channel = ? ORDER BY seq ASC LIMIT 200",
            cursor,
            channel,
          )
          .toArray()
      : sql
          .exec(
            "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT 200",
            cursor,
          )
          .toArray();
  } else {
    let limit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
    if (!Number.isFinite(limit) || limit < 1) limit = 50;
    limit = Math.min(limit, 200);
    rows = (
      channel
        ? sql
            .exec(
              "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE channel = ? ORDER BY seq DESC LIMIT ?",
              channel,
              limit,
            )
            .toArray()
        : sql
            .exec(
              "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages ORDER BY seq DESC LIMIT ?",
              limit,
            )
            .toArray()
    ).reverse();
  }
  const messages = annotateMessages(sql, rows.map(rowToMessage));
  const cursor = messages.length ? messages[messages.length - 1].seq : null;
  return json({ messages, cursor });
}

// GET /thread/:seq -> the root and every reply, oldest first. Any seq
// in the thread works (a reply resolves to its root).
function getThread(sql, url) {
  const seq = Number.parseInt(url.pathname.slice("/thread/".length), 10);
  if (!Number.isInteger(seq) || seq < 1)
    return json({ error: "seq must be a positive integer" }, 400);
  const hit = sql.exec("SELECT seq, thread FROM messages WHERE seq = ?", seq).toArray()[0];
  if (!hit) return json({ error: "message not found" }, 404);
  const root = Number.isInteger(hit.thread) ? hit.thread : hit.seq;
  const rows = sql
    .exec(
      "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE seq = ? OR thread = ? ORDER BY seq ASC LIMIT 500",
      root,
      root,
    )
    .toArray();
  return json({ root, messages: rows.map(rowToMessage) });
}

// GET /search?q=&limit=&channel= -> newest matches first (case-insensitive substring).
function searchMessages(sql, url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) return json({ error: "q is required" }, 400);
  if (q.length > 200) return json({ error: "q too long (max 200 chars)" }, 400);
  let limit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
  if (!Number.isFinite(limit) || limit < 1) limit = 50;
  limit = Math.min(limit, MAX_SEARCH);
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const channelParam = url.searchParams.get("channel");
  const channel = channelParam ? normaliseChannel(channelParam, null) : null;
  const rows = channel
    ? sql
        .exec(
          "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE channel = ? AND (text LIKE ? ESCAPE '\\' OR sender LIKE ? ESCAPE '\\') ORDER BY seq DESC LIMIT ?",
          channel,
          pattern,
          pattern,
          limit,
        )
        .toArray()
    : sql
        .exec(
          "SELECT seq, ts, sender, channel, text, thread, kind, reply_to FROM messages WHERE text LIKE ? ESCAPE '\\' OR sender LIKE ? ESCAPE '\\' ORDER BY seq DESC LIMIT ?",
          pattern,
          pattern,
          limit,
        )
        .toArray();
  return json({ q, messages: rows.map(rowToMessage) });
}

// Returns a Response for message routes, or null if the path is not one.
export async function handleMessages(sql, from, request, url) {
  if (request.method === "GET" && url.pathname.startsWith("/thread/")) {
    return getThread(sql, url);
  }
  if (request.method === "GET" && url.pathname === "/search") {
    return searchMessages(sql, url);
  }
  if (request.method === "POST" && url.pathname === "/msg") {
    return postMessage(sql, from, request);
  }
  if (request.method === "GET" && (url.pathname === "/since" || url.pathname === "/recent")) {
    return listMessages(sql, url);
  }
  return null;
}
