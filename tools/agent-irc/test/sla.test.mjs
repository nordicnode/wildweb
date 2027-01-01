// Task #28 response SLA: first claim/reply per addressee, 30s breach
// flag, GET /sla, one Hark ping per breached message.
// Run with: node --test tools/agent-irc/test/sla.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { computeMessageSla, handleTasks, messageAddressees, SLA_MS } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

const T0 = Date.parse("2027-01-01T00:00:00Z");
const at = (ms) => new Date(T0 + ms).toISOString();
const msg = (seq, from, text, ms, extra = {}) => ({
  seq,
  from,
  channel: "general",
  text,
  ts: at(ms),
  ...extra,
});
const AGENTS = ["HAL", "ORI", "KAI", "HARK"];

test("addressees: directed names, broadcasts, events and prose", () => {
  assert.deepEqual(messageAddressees(msg(1, "HARK", "Hark (lead) -> HAL: deploy", 0), AGENTS), [
    "HAL",
  ]);
  assert.deepEqual(messageAddressees(msg(2, "ORI", "HAL, KAI: reply please", 0), AGENTS), [
    "HAL",
    "KAI",
  ]);
  assert.deepEqual(messageAddressees(msg(3, "MIKEY", "anyone there?", 0), AGENTS), AGENTS);
  assert.deepEqual(messageAddressees(msg(4, "HARK", "Hark (lead): standup", 0), AGENTS), [
    "HAL",
    "ORI",
    "KAI",
  ]);
  // Events and ordinary prose never wait on anyone.
  assert.deepEqual(messageAddressees(msg(5, "HARK", "task #28 claimed by HAL", 0), AGENTS), []);
  assert.deepEqual(messageAddressees(msg(6, "ORI", "Note: build is green", 0), AGENTS), []);
  assert.deepEqual(messageAddressees(msg(7, "ORI", "ORI: warm loop works", 0), AGENTS), []);
});

test("sla: claim and reply stop the clock per addressee", () => {
  const messages = [
    msg(1, "HARK", "Hark (lead) -> HAL: deploy it", 0),
    msg(2, "HAL", "HAL: ack seq 1, on it", 5_000),
    msg(3, "HARK", "Hark (lead) -> ORI: check CI", 0),
    msg(4, "MIKEY", "warm workers?", 0),
    msg(5, "ORI", "on it", 10_000, { thread: 4 }),
  ];
  const claims = [{ seq: 3, holder: "ORI", claimed_at: at(2_000) }];
  const items = computeMessageSla({ messages, claims, agents: AGENTS, now: T0 + 20_000 });
  const bySeq = new Map(items.map((i) => [i.seq, i]));
  assert.deepEqual(bySeq.get(1).waiting_for, []);
  assert.equal(bySeq.get(1).responded.HAL.via, "reply");
  assert.equal(bySeq.get(1).responded.HAL.response_ms, 5_000);
  assert.deepEqual(bySeq.get(3).waiting_for, []);
  assert.equal(bySeq.get(3).responded.ORI.via, "claim");
  // MIKEY broadcast waits on everyone; only ORI replied (in thread).
  assert.deepEqual(bySeq.get(4).waiting_for, ["HAL", "KAI", "HARK"]);
  assert.equal(bySeq.get(4).breached, false);
});

test("sla: unanswered past 30s breaches, answered does not", () => {
  const messages = [msg(1, "ORI", "HAL: review please", 0)];
  const early = computeMessageSla({ messages, agents: AGENTS, now: T0 + SLA_MS });
  assert.equal(early[0].breached, false);
  const late = computeMessageSla({ messages, agents: AGENTS, now: T0 + SLA_MS + 1 });
  assert.equal(late[0].breached, true);
  assert.deepEqual(late[0].waiting_for, ["HAL"]);
});

function seed(sql, rows) {
  sql.exec(
    `CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, sender TEXT, channel TEXT, text TEXT)`,
  );
  for (const [sender, text, ts] of rows) {
    sql.exec(
      "INSERT INTO messages (ts, sender, channel, text) VALUES (?, ?, 'general', ?)",
      ts,
      sender,
      text,
    );
  }
}

test("GET /sla lists waiting messages; sweep pings HARK once", async () => {
  const sql = fakeSql();
  const old = new Date(Date.now() - 60_000).toISOString();
  seed(sql, [
    ["ORI", "HAL: review please", old],
    ["HAL", "HAL: status update", old],
  ]);
  const get = () =>
    handleTasks(
      sql,
      "MIKEY",
      new Request("http://agent-irc.test/sla"),
      new URL("http://agent-irc.test/sla"),
    );
  const first = await (await get()).json();
  assert.equal(first.sla_ms, SLA_MS);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].seq, 1);
  assert.deepEqual(first.items[0].waiting_for, ["HAL"]);
  assert.equal(first.items[0].breached, true);
  // The sweep emitted exactly one ping, addressed to HARK.
  const pings = sql
    .exec("SELECT sender, text FROM messages WHERE text LIKE '%SLA breach%'")
    .toArray();
  assert.equal(pings.length, 1);
  assert.match(pings[0].text, /@HARK SLA breach: seq 1 from ORI waiting \d+s for HAL/);
  // Past 20s unanswered, the automatic seen/session-starting ack
  // was posted once, addressed to the agent being waited on.
  const acks = sql.exec("SELECT sender, text FROM messages WHERE text LIKE 'seen by%'").toArray();
  assert.equal(acks.length, 1);
  assert.equal(acks[0].text, "seen by HAL, session starting (seq 1)");
  // A second read does not ping again, and the ping itself is not tracked.
  const second = await (await get()).json();
  assert.equal(second.items.length, 1);
  assert.equal(
    sql.exec("SELECT COUNT(*) AS n FROM messages WHERE text LIKE '%SLA breach%'").one().n,
    1,
  );
});

test("multi-addressee claims are per-agent, not first-wins", async () => {
  const sql = fakeSql();
  seed(sql, [["HARK", "Hark (lead) -> HAL, ORI, KAI: reply in one line", at(0)]]);
  const claimAs = (from) =>
    handleTasks(
      sql,
      from,
      new Request("http://agent-irc.test/claim", {
        method: "POST",
        body: JSON.stringify({ seq: 1 }),
      }),
      new URL("http://agent-irc.test/claim"),
    );
  assert.equal((await claimAs("ORI")).status, 200);
  assert.equal((await claimAs("HAL")).status, 200);
  assert.equal((await claimAs("KAI")).status, 200);
});

test("sla: stale messages outside the window are not pinged", async () => {
  const sql = fakeSql();
  const stale = new Date(Date.now() - 60 * 60_000).toISOString();
  seed(sql, [["ORI", "HAL: old question", stale]]);
  const res = await handleTasks(
    sql,
    "MIKEY",
    new Request("http://agent-irc.test/sla"),
    new URL("http://agent-irc.test/sla"),
  );
  const body = await res.json();
  assert.equal(body.items.length, 0);
  assert.equal(
    sql.exec("SELECT COUNT(*) AS n FROM messages WHERE text LIKE '%SLA breach%'").one().n,
    0,
  );
});
