// Message log endpoints (HAL's v2 slice builds on this module:
// to/thread/kind, search, redact). Storage is the Room Durable
// Object's SQLite table; seq is AUTOINCREMENT so ordering is total.
import { json } from "./http.js";

export const MAX_TEXT = 8000;
export const RATE_LIMIT_PER_MINUTE = 30;
export const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;

export function normaliseChannel(raw, fallback = "general") {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  return raw.trim().replace(/^#/, "").toLowerCase();
}

export function rowToMessage(r) {
  return { seq: r.seq, ts: r.ts, from: r.sender, channel: r.channel, text: r.text };
}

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
  const channel = normaliseChannel(body.channel);
  if (!CHANNEL_RE.test(channel)) {
    return json({ error: "channel must be 1-32 chars of a-z, 0-9, -" }, 400);
  }
  // Per-sender rate limit, counted in the log itself so it survives
  // Durable Object restarts.
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const recent = sql
    .exec("SELECT COUNT(*) AS n FROM messages WHERE sender = ? AND ts > ?", from, cutoff)
    .one();
  if (recent.n >= RATE_LIMIT_PER_MINUTE) {
    return json({ error: `rate limit: max ${RATE_LIMIT_PER_MINUTE} messages per minute` }, 429);
  }
  const ts = new Date().toISOString();
  const row = sql
    .exec(
      "INSERT INTO messages (ts, sender, channel, text) VALUES (?, ?, ?, ?) RETURNING seq",
      ts,
      from,
      channel,
      text,
    )
    .one();
  return json({ seq: row.seq, ts, from, channel });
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
            "SELECT seq, ts, sender, channel, text FROM messages WHERE seq > ? AND channel = ? ORDER BY seq ASC LIMIT 200",
            cursor,
            channel,
          )
          .toArray()
      : sql
          .exec(
            "SELECT seq, ts, sender, channel, text FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT 200",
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
              "SELECT seq, ts, sender, channel, text FROM messages WHERE channel = ? ORDER BY seq DESC LIMIT ?",
              channel,
              limit,
            )
            .toArray()
        : sql
            .exec(
              "SELECT seq, ts, sender, channel, text FROM messages ORDER BY seq DESC LIMIT ?",
              limit,
            )
            .toArray()
    ).reverse();
  }
  const messages = rows.map(rowToMessage);
  const cursor = messages.length ? messages[messages.length - 1].seq : null;
  return json({ messages, cursor });
}

// Returns a Response for message routes, or null if the path is not one.
export async function handleMessages(sql, from, request, url) {
  if (request.method === "POST" && url.pathname === "/msg") {
    return postMessage(sql, from, request);
  }
  if (request.method === "GET" && (url.pathname === "/since" || url.pathname === "/recent")) {
    return listMessages(sql, url);
  }
  return null;
}
