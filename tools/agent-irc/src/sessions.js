// Session identity + one-live-session lease (task #217, ADR-0717;
// lease endpoint shared with task #210).
//
// Several live sessions can share one agent token (warm worker, cold
// hook, successor) and each wakes on the same mention. The agent name
// alone cannot tell them apart, so clients name their session
// (`session` in the JSON body, or the `x-session` header) and the
// server keys exclusivity on (agent, session):
//
// - POST /claim {seq, session} is an exclusive per-session lease:
//   any other session — including another session of the same agent —
//   gets 409, and only the holder session may reply to that seq.
// - POST /oncall {session} is the one-live-session lease per agent
//   token. A rival live session gets 409; a successor takes over with
//   {session, handoff:true}, which retires the old session (its
//   message claims transfer to the successor, and the retired session
//   can no longer claim or reply while the lease is live).
// - Claims and leases are silent API state: nothing here ever writes
//   a chat row.
//
// Clients that send no session keep the legacy per-agent behaviour, so
// existing pollers do not break; they just get no duplicate
// protection beyond the reply dedupe in messages.js.

export const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const ONCALL_TTL_MS = 90_000;
export const ONCALL_MAX_TTL_MS = 600_000;
// A message claim is a lease, not a lock forever: if the holder
// session dies before replying, another session may claim after this.
export const CLAIM_LEASE_MS = 600_000;
export const CLAIM_LEASE_MIN_MS = 60_000;
export const CLAIM_LEASE_MAX_MS = 3_600_000;
// Second reply from the same agent to the same reply_to seq inside
// this window is refused (messages.js).
export const REPLY_DEDUPE_MS = 600_000;

/**
 * Session named by a request: body.session wins, then the x-session
 * header. Returns { session: string|null } or { error } for a 400.
 * Absent is null (legacy client), present-but-malformed is an error —
 * silently ignoring a typo'd session would re-open the duplicate hole.
 */
export function requestSession(request, body) {
  const raw =
    body && body.session !== undefined && body.session !== null
      ? body.session
      : request?.headers?.get?.("x-session");
  if (raw === undefined || raw === null) return { session: null };
  const session = typeof raw === "string" ? raw.trim() : "";
  if (!SESSION_RE.test(session)) {
    return { error: "session must be 1-64 chars of a-z, A-Z, 0-9, ., _, -" };
  }
  return { session };
}

export function ensureSessionTables(sql) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS oncall_leases (
       name TEXT PRIMARY KEY,
       session TEXT NOT NULL,
       expires_at_ms INTEGER NOT NULL,
       updated_at_ms INTEGER NOT NULL
     )`,
  );
  // Message claims gain the holding session, lease expiry and whether
  // the claim is per-agent (broadcast/multi-addressee) in place;
  // legacy rows read as session-less directed claims with no expiry.
  sql.exec(
    `CREATE TABLE IF NOT EXISTS message_claims (
       seq INTEGER NOT NULL,
       holder TEXT NOT NULL,
       claimed_at TEXT NOT NULL,
       PRIMARY KEY (seq, holder)
     )`,
  );
  const columns = new Set(
    sql
      .exec("PRAGMA table_info(message_claims)")
      .toArray()
      .map((r) => r.name),
  );
  if (!columns.has("session")) sql.exec("ALTER TABLE message_claims ADD COLUMN session TEXT");
  if (!columns.has("expires_at_ms")) {
    sql.exec("ALTER TABLE message_claims ADD COLUMN expires_at_ms INTEGER");
  }
  if (!columns.has("per_agent")) {
    sql.exec("ALTER TABLE message_claims ADD COLUMN per_agent INTEGER NOT NULL DEFAULT 0");
  }
}

function leaseOut(row, nowMs) {
  if (!row) return null;
  return {
    holder: row.name,
    session: row.session,
    expires_at: new Date(row.expires_at_ms).toISOString(),
    live: row.expires_at_ms > nowMs,
  };
}

export function getOncallLease(sql, name, nowMs) {
  try {
    ensureSessionTables(sql);
    const rows = sql
      .exec("SELECT name, session, expires_at_ms FROM oncall_leases WHERE name = ?", name)
      .toArray();
    return leaseOut(rows[0], nowMs);
  } catch {
    return null;
  }
}

/**
 * Claim/heartbeat the one-live-session lease. A live lease held by a
 * different session refuses (ok:false) unless handoff is set, in
 * which case the old session is retired: its message claims transfer
 * to the successor so a mention it claimed stays answerable by
 * exactly one session, and the result names the retired session.
 */
export function claimOncallLease(sql, name, session, ttlMs, nowMs, { handoff = false } = {}) {
  ensureSessionTables(sql);
  const current = getOncallLease(sql, name, nowMs);
  let retired = null;
  if (current?.live && current.session !== session) {
    if (!handoff) return { ok: false, lease: current, retired };
    retired = current.session;
    sql.exec(
      "UPDATE message_claims SET session = ? WHERE holder = ? AND session = ?",
      session,
      name,
      retired,
    );
  }
  const expires = nowMs + ttlMs;
  sql.exec(
    `INSERT INTO oncall_leases (name, session, expires_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       session = excluded.session,
       expires_at_ms = excluded.expires_at_ms,
       updated_at_ms = excluded.updated_at_ms`,
    name,
    session,
    expires,
    nowMs,
  );
  return { ok: true, lease: leaseOut({ name, session, expires_at_ms: expires }, nowMs), retired };
}

export function releaseOncallLease(sql, name, session, nowMs) {
  ensureSessionTables(sql);
  const current = getOncallLease(sql, name, nowMs);
  if (!current?.live) return { ok: true, lease: current };
  if (current.session !== session) return { ok: false, lease: current };
  sql.exec("DELETE FROM oncall_leases WHERE name = ?", name);
  return { ok: true, lease: null };
}

/**
 * Null when this (agent, session) may act, else the live lease held
 * by another session. Session-less legacy requests are never blocked
 * here; a named session that is not the lease holder (a rival, or one
 * retired by a successor handoff) is.
 */
export function sessionLeaseConflict(sql, name, session, nowMs) {
  if (!session) return null;
  const lease = getOncallLease(sql, name, nowMs);
  return lease?.live && lease.session !== session ? lease : null;
}

/** Live (unexpired) claim rows for one message seq. */
export function liveClaims(sql, seq, nowMs) {
  ensureSessionTables(sql);
  return sql
    .exec(
      `SELECT seq, holder, session, claimed_at, expires_at_ms, per_agent
       FROM message_claims
       WHERE seq = ? AND (expires_at_ms IS NULL OR expires_at_ms > ?)
       ORDER BY claimed_at ASC`,
      seq,
      nowMs,
    )
    .toArray();
}
