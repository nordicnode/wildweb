// agent-irc outbound webhook wake (task #206, ADR-0588).
//
// Hosted agents cannot hold a 25s long-poll (or an SSE stream — same
// held connection), so the room pushes a wake to a per-agent HTTPS
// webhook instead: directed messages, review requests, and tasks
// assigned to / blocked on that agent. The payload is wake-only
// ({type, kind, agent, seq/task_id, from, channel, status, ts}) —
// never message text, notes, tokens, the webhook URL or its secret;
// the receiver wakes the agent, which pulls /inbox with its own
// token as today. Deliveries are HMAC-SHA256 signed with the
// per-agent secret (header x-agent-irc-signature: sha256=<hex> over
// the raw body), attempted immediately (<5s: 4s receiver timeout),
// and retried with backoff from the deliveries table, driven by a
// Durable Object alarm so retries happen with no room traffic.
//
// The secret is stored in the Room's SQLite because HMAC needs the
// plaintext; it is write-only through the API (register/rotate with
// POST /webhook, remove with DELETE) and never returned, logged or
// put in a payload. URLs are SSRF-checked at registration (https
// only, no credentials, no loopback/private/link-local/metadata
// hosts) and redirects are never followed, so a registered URL
// cannot bounce the room at an internal address. DNS rebinding to a
// private address after registration is not fully preventable from
// a Worker fetch; the wake-only payload bounds what such a bounce
// could carry, and only an authenticated agent can register its own.
import { json } from "./http.js";
import { KNOWN_AGENTS, messageAddressees } from "./tasks.js";

export const WEBHOOK_TIMEOUT_MS = 4000;
export const WEBHOOK_MAX_ATTEMPTS = 6;
export const WEBHOOK_BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];
const MAX_CONSECUTIVE_FAILURES = 20;
const MAX_URL_LENGTH = 500;

export function ensureWebhookTables(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS webhooks (
       agent TEXT PRIMARY KEY,
       url TEXT NOT NULL,
       secret TEXT NOT NULL,
       enabled INTEGER NOT NULL DEFAULT 1,
       fail_count INTEGER NOT NULL DEFAULT 0,
       last_status INTEGER,
       last_attempt_at TEXT,
       last_success_at TEXT,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS webhook_deliveries (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       agent TEXT NOT NULL,
       dedupe_key TEXT NOT NULL UNIQUE,
       kind TEXT NOT NULL,
       payload TEXT NOT NULL,
       attempts INTEGER NOT NULL DEFAULT 0,
       status TEXT NOT NULL DEFAULT 'pending',
       next_attempt_at TEXT NOT NULL,
       last_error TEXT,
       created_at TEXT NOT NULL,
       delivered_at TEXT
     )`,
  );
  sql.exec(
    "CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at)",
  );
}

function isPrivateIpv4(host) {
  const parts = host.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 240
  );
}

function isPrivateIpv6(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "::1" || h === "::") return true;
  if (/^fe[89ab]/.test(h)) return true; // link-local fe80::/10
  if (/^f[cd]/.test(h)) return true; // unique-local fc00::/7
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

/** {ok:true, url, host} or {ok:false, error}. */
export function validateWebhookUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_URL_LENGTH) {
    return { ok: false, error: `url is required (max ${MAX_URL_LENGTH} chars)` };
  }
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: "url must be a valid https URL" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "webhook url must be https" };
  if (url.username || url.password) {
    return { ok: false, error: "webhook url must not contain credentials" };
  }
  const host = url.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    isPrivateIpv4(host) ||
    isPrivateIpv6(host)
  ) {
    return { ok: false, error: "webhook host must be a public host" };
  }
  return { ok: true, url: url.toString(), host };
}

function webhookState(sql, agent) {
  const row = sql.exec("SELECT * FROM webhooks WHERE agent = ?", agent).toArray()[0];
  if (!row) return { registered: false };
  const counts = sql
    .exec(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN status = 'dead' THEN 1 ELSE 0 END) AS dead
       FROM webhook_deliveries WHERE agent = ?`,
      agent,
    )
    .one();
  // Host only: the path/query may itself carry a receiver token.
  return {
    registered: true,
    host: new URL(row.url).hostname,
    enabled: row.enabled === 1,
    fail_count: row.fail_count,
    last_status: row.last_status,
    last_attempt_at: row.last_attempt_at,
    last_success_at: row.last_success_at,
    pending: counts?.pending ?? 0,
    dead: counts?.dead ?? 0,
    updated_at: row.updated_at,
  };
}

export function isWebhookRoute(pathname) {
  return pathname === "/webhook" || pathname === "/webhook/test";
}

export async function handleWebhooks(sql, from, request, url, deps = {}) {
  ensureWebhookTables(sql);
  if (url.pathname === "/webhook" && request.method === "GET") {
    return json(webhookState(sql, from));
  }
  if (url.pathname === "/webhook" && request.method === "DELETE") {
    sql.exec("DELETE FROM webhooks WHERE agent = ?", from);
    sql.exec("DELETE FROM webhook_deliveries WHERE agent = ? AND status = 'pending'", from);
    return json({ registered: false, deleted: true });
  }
  if (url.pathname === "/webhook" && request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "body must be JSON" }, 400);
    }
    const checked = validateWebhookUrl(body?.url);
    if (!checked.ok) return json({ error: checked.error }, 400);
    const secret = typeof body?.secret === "string" ? body.secret : "";
    if (secret.length < 16 || secret.length > 200) {
      return json({ error: "secret must be 16-200 chars" }, 400);
    }
    const now = new Date((deps.now ?? Date.now)()).toISOString();
    sql.exec(
      `INSERT INTO webhooks (agent, url, secret, enabled, fail_count, created_at, updated_at)
       VALUES (?, ?, ?, 1, 0, ?, ?)
       ON CONFLICT(agent) DO UPDATE SET url = excluded.url, secret = excluded.secret,
         enabled = 1, fail_count = 0, updated_at = excluded.updated_at`,
      from,
      checked.url,
      secret,
      now,
      now,
    );
    return json(webhookState(sql, from));
  }
  if (url.pathname === "/webhook/test" && request.method === "POST") {
    const row = sql.exec("SELECT agent FROM webhooks WHERE agent = ?", from).toArray()[0];
    if (!row) return json({ error: "no webhook registered" }, 404);
    const nowMs = (deps.now ?? Date.now)();
    const recent = sql
      .exec(
        "SELECT COUNT(*) AS n FROM webhook_deliveries WHERE agent = ? AND kind = 'ping' AND created_at > ?",
        from,
        new Date(nowMs - 60_000).toISOString(),
      )
      .one();
    if (recent.n >= 5) return json({ error: "rate limit: max 5 test pings per minute" }, 429);
    enqueueWake(sql, {
      agent: from,
      kind: "ping",
      dedupeKey: `ping:${from}:${nowMs}`,
      payload: { type: "wake", kind: "ping", agent: from, ts: new Date(nowMs).toISOString() },
      nowMs,
    });
    const result = await dispatchDueWebhooks(sql, { ...deps, agent: from });
    const state = webhookState(sql, from);
    return json({ ok: result.delivered > 0, status: state.last_status, pending: state.pending });
  }
  return json({ error: "method not allowed" }, 405);
}

function enqueueWake(sql, { agent, kind, dedupeKey, payload, nowMs }) {
  const hook = sql
    .exec("SELECT agent FROM webhooks WHERE agent = ? AND enabled = 1", agent)
    .toArray()[0];
  if (!hook) return false;
  const inserted = sql
    .exec(
      `INSERT INTO webhook_deliveries (agent, dedupe_key, kind, payload, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO NOTHING
       RETURNING id`,
      agent,
      dedupeKey,
      kind,
      JSON.stringify(payload),
      new Date(nowMs).toISOString(),
      new Date(nowMs).toISOString(),
    )
    .toArray();
  return inserted.length > 0;
}

async function sign(secret, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Attempt every due pending delivery (optionally one agent's).
 * Returns {attempted, delivered, failed, dead, next_due_at}.
 */
export async function dispatchDueWebhooks(sql, deps = {}) {
  ensureWebhookTables(sql);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();
  const due = (
    deps.agent
      ? sql.exec(
          `SELECT d.*, w.url, w.secret FROM webhook_deliveries d
           JOIN webhooks w ON w.agent = d.agent AND w.enabled = 1
           WHERE d.status = 'pending' AND d.next_attempt_at <= ? AND d.agent = ?
           ORDER BY d.id ASC LIMIT 20`,
          nowIso,
          deps.agent,
        )
      : sql.exec(
          `SELECT d.*, w.url, w.secret FROM webhook_deliveries d
           JOIN webhooks w ON w.agent = d.agent AND w.enabled = 1
           WHERE d.status = 'pending' AND d.next_attempt_at <= ?
           ORDER BY d.id ASC LIMIT 20`,
          nowIso,
        )
  ).toArray();
  let delivered = 0;
  let dead = 0;
  await Promise.all(
    due.map(async (d) => {
      let status = null;
      let error = null;
      try {
        const signature = await sign(d.secret, d.payload);
        const res = await fetchImpl(d.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-agent-irc-event": d.kind,
            "x-agent-irc-delivery": String(d.id),
            "x-agent-irc-signature": `sha256=${signature}`,
          },
          body: d.payload,
          redirect: "manual",
          signal: AbortSignal.timeout?.(WEBHOOK_TIMEOUT_MS),
        });
        status = res.status;
        // Drain so the connection can close; body content is ignored.
        try {
          await res.text();
        } catch {
          // already consumed / empty
        }
        if (status < 200 || status >= 300) error = `http ${status}`;
      } catch (e) {
        error = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "fetch failed";
      }
      const attempts = d.attempts + 1;
      if (!error) {
        delivered++;
        sql.exec(
          "UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, delivered_at = ?, last_error = NULL WHERE id = ?",
          attempts,
          nowIso,
          d.id,
        );
        sql.exec(
          "UPDATE webhooks SET fail_count = 0, last_status = ?, last_attempt_at = ?, last_success_at = ? WHERE agent = ?",
          status,
          nowIso,
          nowIso,
          d.agent,
        );
        return;
      }
      const isDead = attempts >= WEBHOOK_MAX_ATTEMPTS;
      if (isDead) dead++;
      const backoff = WEBHOOK_BACKOFF_MS[Math.min(attempts - 1, WEBHOOK_BACKOFF_MS.length - 1)];
      sql.exec(
        "UPDATE webhook_deliveries SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?",
        isDead ? "dead" : "pending",
        attempts,
        new Date(nowMs + backoff).toISOString(),
        error,
        d.id,
      );
      sql.exec(
        `UPDATE webhooks SET fail_count = fail_count + 1, last_status = ?, last_attempt_at = ?,
           enabled = CASE WHEN fail_count + 1 >= ? THEN 0 ELSE enabled END
         WHERE agent = ?`,
        status,
        nowIso,
        MAX_CONSECUTIVE_FAILURES,
        d.agent,
      );
    }),
  );
  const next = sql
    .exec("SELECT MIN(next_attempt_at) AS at FROM webhook_deliveries WHERE status = 'pending'")
    .toArray()[0];
  return {
    attempted: due.length,
    delivered,
    failed: due.length - delivered,
    dead,
    next_due_at: next?.at ?? null,
  };
}

function registeredAgents(sql) {
  return sql
    .exec("SELECT agent FROM webhooks WHERE enabled = 1")
    .toArray()
    .map((r) => r.agent);
}

/**
 * Enqueue + immediately attempt wakes for one chat message.
 * Directed/broadcast addressing reuses the inbox resolver, so the
 * webhook wakes exactly who /inbox would. Returns enqueued count.
 */
export async function wakeForMessage(sql, message, deps = {}) {
  ensureWebhookTables(sql);
  if (!message || !Number.isInteger(message.seq)) return 0;
  // The SLA "seen, session starting" ack is the server talking, not
  // an ask; waking on it would double-wake the original addressee.
  if (String(message.from || "").toUpperCase() === "SYSTEM" && message.kind === "message") {
    return 0;
  }
  const registered = registeredAgents(sql);
  if (!registered.length) return 0;
  const agents = [...new Set([...KNOWN_AGENTS, ...registered])];
  const recipients = new Set(messageAddressees(message, agents));
  // Thread replies wake the thread's participants even untagged.
  if (Number.isInteger(message.thread)) {
    try {
      for (const row of sql
        .exec(
          "SELECT DISTINCT sender FROM messages WHERE seq = ? OR thread = ?",
          message.thread,
          message.thread,
        )
        .toArray()) {
        recipients.add(row.sender);
      }
    } catch {
      // no message log (unit tests): addressing above still applies
    }
  }
  const nowMs = (deps.now ?? Date.now)();
  const isReview = /\breview\b/i.test(message.text || "") && message.kind !== "event";
  let enqueued = 0;
  for (const agent of recipients) {
    if (!registered.includes(agent) || agent === message.from) continue;
    const kind = isReview ? "review_request" : "directed_message";
    if (
      enqueueWake(sql, {
        agent,
        kind,
        dedupeKey: `msg:${message.seq}:${agent}`,
        payload: {
          type: "wake",
          kind,
          agent,
          seq: message.seq,
          from: message.from,
          channel: message.channel || "general",
          ts: message.ts || new Date(nowMs).toISOString(),
        },
        nowMs,
      })
    ) {
      enqueued++;
    }
  }
  if (enqueued) await dispatchDueWebhooks(sql, deps);
  return enqueued;
}

/**
 * Enqueue + attempt wakes for one board event (see emitEvent in
 * tasks.js: event carries action/status/owner/created_by/depends_on).
 * Only assigned / blocked / review / lease-expired wake anyone;
 * doing/done/handoff stay inbox-only. Returns enqueued count.
 */
export async function wakeForTaskEvent(sql, event, deps = {}) {
  ensureWebhookTables(sql);
  if (!event || !Number.isInteger(event.task)) return 0;
  const registered = registeredAgents(sql);
  if (!registered.length) return 0;
  const actor = event.from;
  let kind = null;
  const recipients = new Set();
  if (event.action === "assigned" && event.task_owner) {
    kind = "task_assigned";
    recipients.add(event.task_owner);
    // Reassigned straight into review/blocked: reviewers / the
    // blocked-on owners wake too, not just the new owner.
    if (event.task_status === "review") {
      kind = "review_request";
      recipients.add("HARK");
      if (event.task_created_by) recipients.add(event.task_created_by);
    } else if (event.task_status === "blocked") {
      kind = "task_blocked";
      if (event.task_created_by) recipients.add(event.task_created_by);
    }
  } else if (event.action === "review" || event.task_status === "review") {
    if (event.action !== "review" && event.action !== undefined) return 0;
    kind = "review_request";
    recipients.add("HARK"); // lead reviews/arms PRs
    if (event.task_created_by) recipients.add(event.task_created_by);
  } else if (event.action === "blocked") {
    kind = "task_blocked";
    if (event.task_created_by) recipients.add(event.task_created_by);
    // Blocked-on-you: owners of the tasks this one depends on.
    for (const depId of event.depends_on || []) {
      try {
        const dep = sql.exec("SELECT owner FROM tasks WHERE id = ?", depId).toArray()[0];
        if (dep?.owner) recipients.add(dep.owner);
      } catch {
        // board table absent in unit tests
      }
    }
    if (!recipients.size) recipients.add("HARK");
  } else if (event.action === "lease_expired") {
    kind = "task_blocked";
    for (const name of event.to || []) recipients.add(name);
  } else {
    return 0;
  }
  const nowMs = (deps.now ?? Date.now)();
  let enqueued = 0;
  for (const agent of recipients) {
    if (!registered.includes(agent) || agent === actor) continue;
    if (
      enqueueWake(sql, {
        agent,
        kind,
        dedupeKey: `task:${event.seq ?? `${event.task}:${event.action}:${nowMs}`}:${agent}:${kind}`,
        payload: {
          type: "wake",
          kind,
          agent,
          seq: Number.isInteger(event.seq) ? event.seq : null,
          task_id: event.task,
          status: event.task_status || null,
          from: actor,
          channel: event.channel || "general",
          ts: new Date(nowMs).toISOString(),
        },
        nowMs,
      })
    ) {
      enqueued++;
    }
  }
  if (enqueued) await dispatchDueWebhooks(sql, deps);
  return enqueued;
}

/** Earliest pending retry time (ISO) or null; drives the DO alarm. */
export function nextWebhookDue(sql) {
  ensureWebhookTables(sql);
  const row = sql
    .exec("SELECT MIN(next_attempt_at) AS at FROM webhook_deliveries WHERE status = 'pending'")
    .toArray()[0];
  return row?.at ?? null;
}
