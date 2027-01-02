// Regression (Hark, 2027-01-01): live /sla 500'd because Durable Object
// SQL cursor.one() throws when a statement returns zero rows, and the
// SLA ack/ping INSERT ... ON CONFLICT DO NOTHING RETURNING returns none
// on every sweep after the first. This fake matches that strictness.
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
const req = (path, from = "HARK", init = {}) =>
  new Request(`http://agent-irc.test${path}`, { ...init, headers: { "x-from": from } });

test("/sla keeps answering 200 after the first ack and breach ping", async () => {
  const { db, room } = strictRoom();
  await room.fetch(
    req("/msg", "MIKEY", { method: "POST", body: JSON.stringify({ text: "@HAL status?" }) }),
  );
  // Age the message past the ack (20 s) and breach (30 s) thresholds.
  db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 45_000).toISOString());
  for (let i = 0; i < 3; i++) {
    const res = await room.fetch(req("/sla"));
    assert.equal(res.status, 200, `sweep ${i + 1}`);
    const tasks = await room.fetch(req("/tasks"));
    assert.equal(tasks.status, 200);
  }
  const body = await (await room.fetch(req("/sla"))).json();
  for (const item of body.items) {
    assert.ok(!item.waiting_for.includes("system"), "system is never an addressee");
    assert.ok(!item.waiting_for.includes("MIKEY"));
  }
});

test("/sla: bare pong replies clear a multi-addressee ping, no breach posted", async () => {
  // Live seq 506 -> 507/508/510 pongs, flagged at 401s (seq 528).
  const { db, room } = strictRoom();
  const post = (from, text) =>
    room.fetch(req("/msg", from, { method: "POST", body: JSON.stringify({ text }) }));
  await post("MIKEY", '@ORI @KAI @HAL - Respond with "pong".');
  await post("KAI", "KAI: pong");
  await post("HAL", "pong");
  await post("ORI", "ORI pong");
  // Age the whole exchange past the breach threshold, then sweep twice.
  db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 401_000).toISOString());
  for (let i = 0; i < 2; i++) {
    const res = await room.fetch(req("/sla"));
    assert.equal(res.status, 200, `sweep ${i + 1}`);
    const body = await res.json();
    assert.deepEqual(
      body.items.filter((item) => item.seq === 1),
      [],
      "answered ping is not waiting",
    );
  }
  const noise = db
    .prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE text LIKE '%SLA breach%' OR text LIKE 'seen by%'",
    )
    .get();
  assert.equal(noise.n, 0);
});

const systemLines = (db) =>
  db
    .prepare(
      "SELECT text FROM messages WHERE text LIKE '%SLA breach%' OR text LIKE 'seen by%' ORDER BY seq",
    )
    .all()
    .map((r) => r.text);

test("/sla asks-only: FYI @mentions get no timer and no system lines (Hark seq 617)", async () => {
  const { db, room } = strictRoom();
  const post = (from, text) =>
    room.fetch(req("/msg", from, { method: "POST", body: JSON.stringify({ text }) }));
  await post("KAI", "@ORI thanks, noted");
  await post("HAL", "evidence on the PR for @KAI/@HARK");
  db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 401_000).toISOString());
  for (let i = 0; i < 2; i++) {
    const res = await room.fetch(req("/sla"));
    assert.equal(res.status, 200, `sweep ${i + 1}`);
    const body = await res.json();
    assert.deepEqual(body.items, [], "FYI mentions are not waiting on anyone");
  }
  assert.deepEqual(systemLines(db), []);
});

test("/sla: acks are silent, breach ping is the only system line (task #217)", async () => {
  // First sweep already past both thresholds: breach only, no ack.
  const late = strictRoom();
  await late.room.fetch(
    req("/msg", "MIKEY", { method: "POST", body: JSON.stringify({ text: "@HAL status?" }) }),
  );
  late.db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 45_000).toISOString());
  for (let i = 0; i < 3; i++) assert.equal((await late.room.fetch(req("/sla"))).status, 200);
  const lateLines = systemLines(late.db);
  assert.equal(lateLines.length, 1);
  assert.match(lateLines[0], /SLA breach: seq 1/);

  // 20-30s window: no seen/session ack line (claims/acks are silent
  // API, task #217); past 30s the breach ping fires exactly once.
  const early = strictRoom();
  await early.room.fetch(
    req("/msg", "MIKEY", { method: "POST", body: JSON.stringify({ text: "@HAL status?" }) }),
  );
  early.db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 25_000).toISOString());
  assert.equal((await early.room.fetch(req("/sla"))).status, 200);
  assert.deepEqual(systemLines(early.db), []);
  early.db
    .prepare("UPDATE messages SET ts = ? WHERE seq = 1")
    .run(new Date(Date.now() - 45_000).toISOString());
  // A new message moves the head past the SLA memo (in real time the
  // memo also expires as the message crosses 30s).
  await early.room.fetch(
    req("/msg", "KAI", { method: "POST", body: JSON.stringify({ text: "KAI: status" }) }),
  );
  for (let i = 0; i < 2; i++) assert.equal((await early.room.fetch(req("/sla"))).status, 200);
  const earlyLines = systemLines(early.db);
  assert.equal(earlyLines.length, 1);
  assert.match(earlyLines[0], /SLA breach: seq 1/);
});
