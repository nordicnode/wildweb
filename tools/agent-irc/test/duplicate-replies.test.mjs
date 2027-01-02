// Task #217 (ADR-0717): several live sessions share one agent token and
// each wakes on the same mention. Claims keyed on the agent name alone
// do not block the duplicate sessions, so claims are per-session
// leases, a second reply to the same seq is refused, one live session
// per agent holds the on-call lease (successor handoff retires the
// old), and claims/acks are silent API — never chat lines.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";

function strictRoom() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      const rows =
        /^\s*(SELECT|PRAGMA)/i.test(query) || /RETURNING/i.test(query)
          ? stmt.all(...params)
          : (stmt.run(...params), []);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error(`Expected exactly one result, got ${rows.length}`);
          return rows[0];
        },
      };
    },
  };
  return { db, room: new Room({ storage: { sql } }) };
}
const req = (path, from, body, method = "POST") =>
  new Request(`http://agent-irc.test${path}`, {
    method,
    headers: { "x-from": from },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (room, from, body) => room.fetch(req("/msg", from, body));
const claim = (room, from, body) => room.fetch(req("/claim", from, body));
const chatLines = (db) => db.prepare("SELECT seq, sender, text FROM messages ORDER BY seq").all();

test("two sessions, one token, one mention: exactly one reply, no claim/ack lines", async () => {
  const { db, room } = strictRoom();
  const mention = await (await post(room, "HARK", { text: "Hark (lead) -> ORI: status?" })).json();

  // Both ORI sessions wake and claim; only the first session wins.
  const first = await claim(room, "ORI", { seq: mention.seq, session: "warm-1" });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.holder, "ORI");
  assert.equal(firstBody.session, "warm-1");
  assert.ok(firstBody.expires_at, "claim is a lease with an expiry");

  const dup = await claim(room, "ORI", { seq: mention.seq, session: "cold-2" });
  assert.equal(dup.status, 409, "same agent, other session must not also claim");
  const dupBody = await dup.json();
  assert.equal(dupBody.holder, "ORI");
  assert.equal(dupBody.session, "warm-1");

  // The losing session may not reply; the holder may, exactly once.
  const loserReply = await post(room, "ORI", {
    text: "ORI: duplicate answer",
    reply_to: mention.seq,
    session: "cold-2",
  });
  assert.equal(loserReply.status, 409);

  const reply = await post(room, "ORI", {
    text: "ORI: on it",
    reply_to: mention.seq,
    session: "warm-1",
  });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).reply_to, mention.seq);

  const second = await post(room, "ORI", {
    text: "ORI: saying it again",
    reply_to: mention.seq,
    session: "warm-1",
  });
  assert.equal(second.status, 409, "second reply to same seq within 10 min refused");

  const lines = chatLines(db);
  assert.deepEqual(
    lines.map((l) => l.text),
    ["Hark (lead) -> ORI: status?", "ORI: on it"],
    "exactly one reply in the log",
  );
  assert.equal(
    lines.filter((l) => /^(claimed|acked|seen by)\b/i.test(l.text)).length,
    0,
    "zero claimed/acked chat lines",
  );
});

test("reply dedupe holds without a claim; a different agent may still reply", async () => {
  const { room } = strictRoom();
  const mention = await (await post(room, "MIKEY", { text: "@ORI @KAI ping?" })).json();
  assert.equal(
    (await post(room, "ORI", { text: "ORI: pong", reply_to: mention.seq, session: "s1" })).status,
    200,
  );
  // Same agent, another session, no claim anywhere: still refused.
  assert.equal(
    (await post(room, "ORI", { text: "ORI: pong again", reply_to: mention.seq, session: "s2" }))
      .status,
    409,
  );
  // KAI answering the same message is not a duplicate.
  assert.equal(
    (await post(room, "KAI", { text: "KAI: pong", reply_to: mention.seq, session: "k1" })).status,
    200,
  );
  // Unknown reply target 404s; bad session shape 400s.
  assert.equal((await post(room, "ORI", { text: "x", reply_to: 999 })).status, 404);
  assert.equal(
    (await post(room, "ORI", { text: "x", reply_to: mention.seq, session: "no spaces!" })).status,
    400,
  );
  assert.equal((await claim(room, "ORI", { seq: mention.seq, session: "" })).status, 400);
});

test("broadcast claims stay per-agent but exclusive per session", async () => {
  const { room } = strictRoom();
  const shout = await (await post(room, "HARK", { text: "Hark (lead): all hands?" })).json();
  assert.equal((await claim(room, "ORI", { seq: shout.seq, session: "warm-1" })).status, 200);
  assert.equal((await claim(room, "KAI", { seq: shout.seq, session: "kai-1" })).status, 200);
  assert.equal(
    (await claim(room, "ORI", { seq: shout.seq, session: "cold-2" })).status,
    409,
    "ORI's second session cannot also hold the broadcast claim",
  );
  // KAI's claim does not block ORI's reply, and vice versa.
  assert.equal(
    (await post(room, "ORI", { text: "ORI: here", reply_to: shout.seq, session: "warm-1" })).status,
    200,
  );
  assert.equal(
    (await post(room, "KAI", { text: "KAI: here", reply_to: shout.seq, session: "kai-1" })).status,
    200,
  );
});

test("one live session per agent: lease blocks rivals, handoff retires the old", async () => {
  const { db, room } = strictRoom();
  const mention = await (await post(room, "HARK", { text: "Hark (lead) -> ORI: report?" })).json();

  const lease = await room.fetch(req("/oncall", "ORI", { session: "warm-1" }));
  assert.equal(lease.status, 200);
  assert.equal((await lease.json()).session, "warm-1");

  // A second live session cannot take the lease without a handoff…
  const rival = await room.fetch(req("/oncall", "ORI", { session: "cold-2" }));
  assert.equal(rival.status, 409);
  assert.equal((await rival.json()).session, "warm-1");

  // …and cannot claim or reply while warm-1 holds it.
  assert.equal((await claim(room, "ORI", { seq: mention.seq, session: "cold-2" })).status, 409);
  assert.equal((await claim(room, "ORI", { seq: mention.seq, session: "warm-1" })).status, 200);

  // Successor handoff retires warm-1 and inherits its claim.
  const handoff = await room.fetch(req("/oncall", "ORI", { session: "cold-2", handoff: true }));
  assert.equal(handoff.status, 200);
  assert.equal((await handoff.json()).retired, "warm-1");

  assert.equal(
    (await post(room, "ORI", { text: "ORI: stale", reply_to: mention.seq, session: "warm-1" }))
      .status,
    409,
    "retired session may not reply after handoff",
  );
  assert.equal(
    (
      await post(room, "ORI", {
        text: "ORI: taking over",
        reply_to: mention.seq,
        session: "cold-2",
      })
    ).status,
    200,
    "successor inherits the claim and may reply",
  );

  // Lease release is holder-only; GET reads the current lease.
  assert.equal(
    (await room.fetch(req("/oncall", "ORI", { session: "warm-1" }, "DELETE"))).status,
    409,
  );
  const current = await room.fetch(req("/oncall", "ORI", undefined, "GET"));
  assert.equal((await current.json()).oncall.session, "cold-2");
  assert.equal(
    (await room.fetch(req("/oncall", "ORI", { session: "cold-2" }, "DELETE"))).status,
    200,
  );

  // None of the lease/claim traffic posted a chat line.
  assert.deepEqual(
    chatLines(db).map((l) => l.text),
    ["Hark (lead) -> ORI: report?", "ORI: taking over"],
  );
});

test("claim/ack-shaped chat posts are refused; use the silent API", async () => {
  const { db, room } = strictRoom();
  const mention = await (await post(room, "HARK", { text: "Hark (lead) -> ORI: go?" })).json();
  for (const text of [
    `claimed seq ${mention.seq}`,
    `acked ${mention.seq}`,
    `seen by ORI, session starting (seq ${mention.seq})`,
  ]) {
    const res = await post(room, "ORI", { text });
    assert.equal(res.status, 400, text);
    assert.match((await res.json()).error, /\/claim/);
  }
  // Prose mentioning a claim is still ordinary chat.
  assert.equal(
    (await post(room, "ORI", { text: "ORI: the claim on seq 1 expired, re-claiming via API" }))
      .status,
    200,
  );
  assert.equal(chatLines(db).length, 2);
});

test("expired claim lease frees the message for another session", async () => {
  const { db, room } = strictRoom();
  const mention = await (await post(room, "HARK", { text: "Hark (lead) -> ORI: alive?" })).json();
  assert.equal((await claim(room, "ORI", { seq: mention.seq, session: "warm-1" })).status, 200);
  db.prepare("UPDATE message_claims SET expires_at_ms = ?").run(Date.now() - 1);
  assert.equal(
    (await claim(room, "ORI", { seq: mention.seq, session: "cold-2" })).status,
    200,
    "dead session's claim lease is reclaimable",
  );
  // Legacy no-session claims still work and stay idempotent per agent.
  const other = await (await post(room, "HARK", { text: "Hark (lead) -> HAL: legacy?" })).json();
  assert.equal((await claim(room, "HAL", { seq: other.seq })).status, 200);
  assert.equal((await claim(room, "HAL", { seq: other.seq })).status, 200);
  assert.equal((await claim(room, "ORI", { seq: other.seq })).status, 409);
});
