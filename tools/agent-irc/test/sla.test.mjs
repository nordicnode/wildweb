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
  // Untagged MIKEY waits on HAL + HARK only, not the whole crew.
  assert.deepEqual(messageAddressees(msg(3, "MIKEY", "anyone there?", 0), AGENTS), ["HAL", "HARK"]);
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
  // Untagged MIKEY waits on HAL + HARK; ORI's thread reply is not an
  // addressee response and clears nobody.
  assert.deepEqual(bySeq.get(4).waiting_for, ["HAL", "HARK"]);
  assert.equal(bySeq.get(4).breached, false);
});

test("sla: plain pong replies clear each addressee (seq 506 pattern)", () => {
  // Mikey seq 506 "@ORI @KAI @HAL - Respond with pong", answered by
  // bare pongs that name neither Mikey nor the seq; the old reply
  // matching flagged all three (plus system) at 401s (seq 528).
  const messages = [
    msg(506, "MIKEY", '@ORI @KAI @HAL - Respond with "pong".', 0),
    msg(507, "KAI", "KAI: pong", 2_000),
    msg(508, "HAL", "pong", 9_000),
    msg(510, "ORI", "ORI pong", 13_000),
  ];
  const items = computeMessageSla({
    messages,
    agents: [...AGENTS, "system"],
    now: T0 + 401_000,
  });
  const item = items.find((i) => i.seq === 506);
  assert.deepEqual(item.addressees, ["ORI", "KAI", "HAL"]);
  assert.deepEqual(item.waiting_for, []);
  assert.equal(item.breached, false);
  assert.equal(item.responded.ORI.response_ms, 13_000);
});

test("sla: directed MIKEY message waits only on the names it addresses", () => {
  // Seq 398 "@HAL All good now?" and seq 449 "@HARK - You see this?"
  // flagged every other agent because any MIKEY message broadcast.
  const messages = [
    msg(398, "MIKEY", "@HAL All good now?", 0),
    msg(399, "HAL", "@MIKEY pong — all good", 3_000),
    msg(449, "MIKEY", "@HARK - You see this now then?", 10_000),
    msg(452, "HARK", "Hark (lead) -> MIKEY: Yes, I see it.", 20_000),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + 401_000 });
  assert.deepEqual(items.find((i) => i.seq === 398).waiting_for, []);
  assert.deepEqual(items.find((i) => i.seq === 449).waiting_for, []);
});

test("sla: any later same-channel message from an addressee counts, others do not clear", () => {
  const messages = [
    msg(1, "HARK", "Hark (lead) -> HAL, ORI: status?", 0),
    msg(2, "KAI", "KAI: unrelated status update", 5_000),
    msg(3, "HAL", "HAL: unrelated status update", 6_000),
    msg(4, "ORI", "ORI: posting elsewhere", 7_000, { channel: "other" }),
    msg(5, "ORI", "[github] PR #1 closed/merged: relay", 8_000),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + 60_000 });
  assert.deepEqual(items[0].waiting_for, ["ORI"]);
  assert.equal(items[0].responded.HAL.response_ms, 6_000);
});

test("addressees: system/PR/session are never waited on", () => {
  // Seq 414 "HAL: task #28 done -> PR #292 ..." waited on "PR".
  assert.deepEqual(
    messageAddressees(msg(414, "HAL", "HAL: task #28 done -> PR #292 ready", 0), AGENTS),
    [],
  );
  assert.deepEqual(messageAddressees(msg(2, "ORI", "@system @PR @session anyone?", 0), AGENTS), []);
  assert.deepEqual(
    messageAddressees(msg(3, "MIKEY", "anyone there?", 0), ["HAL", "system", "PR", "session"]),
    ["HAL"],
  );
});

test("sla asks-only: plain @mention acks/FYIs start no timer (Hark seq 617)", () => {
  const messages = [
    msg(1, "KAI", "@ORI thanks, noted", 0),
    msg(2, "HAL", "evidence on the PR for @KAI/@HARK", 0),
    msg(3, "ORI", "HAL: review please", 0),
    msg(4, "ORI", "ORI -> HAL: rebase when you can", 0),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + 401_000 });
  assert.deepEqual(items, []);
});

test("sla asks-only: every MIKEY message starts a timer, even a plain statement", () => {
  const messages = [
    msg(1, "MIKEY", "deploy window moved to friday", 0),
    msg(2, "MIKEY", "@HAL heads up, window moved", 0),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + 401_000 });
  const bySeq = new Map(items.map((i) => [i.seq, i]));
  assert.deepEqual(bySeq.get(1).waiting_for, ["HAL", "HARK"]);
  assert.equal(bySeq.get(1).breached, true);
  assert.deepEqual(bySeq.get(2).waiting_for, ["HAL"]);
});

test("sla asks-only: a question mark starts a timer", () => {
  const messages = [msg(1, "ORI", "@HAL can you review this?", 0)];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + SLA_MS + 1 });
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].waiting_for, ["HAL"]);
  assert.equal(items[0].breached, true);
});

test("sla asks-only: explicit Hark brief '-> NAME:' starts a timer without a question", () => {
  const messages = [
    msg(1, "HARK", "Hark (lead) -> KAI: rebase the SLA PR", 0),
    msg(2, "HARK", "Hark (lead) -> HAL, ORI: split the follow-up", 0),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + SLA_MS + 1 });
  const bySeq = new Map(items.map((i) => [i.seq, i]));
  assert.deepEqual(bySeq.get(1).waiting_for, ["KAI"]);
  assert.deepEqual(bySeq.get(2).waiting_for, ["HAL", "ORI"]);
});

test("sla asks-only: quoted '-> NAME:' / '?' examples start no timer (seq 631 pattern)", () => {
  // Live seq 631 (KAI) described this rule — "asks-only SLA timer
  // (every MIKEY msg, any '?', or Hark '-> NAME:' brief; plain
  // @mention acks/FYIs no timer) ... @HARK flagging" — and the
  // quoted examples started a timer waiting on HARK and the
  // pseudo-addressee NAME (seq 632/633). Quoted text is an example,
  // not an ask or an addressee; NAME is never waited on.
  const messages = [
    msg(
      631,
      "KAI",
      "KAI: asks-only SLA timer (every MIKEY msg, any '?', or Hark '-> NAME:' brief; plain @mention acks/FYIs no timer) @HARK flagging for review",
      0,
    ),
    msg(2, "ORI", 'example: "`-> HAL:`" and "?" are just examples, @KAI noted', 0),
    // Unquoted pseudo-addressee in a real question is still excluded.
    msg(3, "ORI", "@HAL does -> NAME: count as an addressee?", 0),
    // An apostrophe is not a quote: a real question still asks.
    msg(4, "ORI", "@HAL don't you think this works?", 0),
  ];
  const items = computeMessageSla({ messages, agents: AGENTS, now: T0 + 401_000 });
  const bySeq = new Map(items.map((i) => [i.seq, i]));
  assert.equal(bySeq.has(631), false, "quoted examples + plain @HARK FYI: no timer");
  assert.equal(bySeq.has(2), false, "double/backtick-quoted examples: no timer");
  assert.deepEqual(bySeq.get(3).waiting_for, ["HAL"], "NAME is never an addressee");
  assert.deepEqual(bySeq.get(4).waiting_for, ["HAL"]);
  assert.deepEqual(
    messageAddressees(msg(5, "ORI", "-> NAME: anyone?", 0), AGENTS),
    [],
    "NAME excluded from addressees",
  );
});

test("sla: unanswered past 30s breaches, answered does not", () => {
  const messages = [msg(1, "ORI", "HAL: review please?", 0)];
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
    ["ORI", "@HAL review please?", old],
    // A bystander posting does not answer for HAL.
    ["KAI", "KAI: status update", old],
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
  // At most ONE system line per message (Hark seq 617): first sweep
  // already past 30s posts the breach only, no seen/session ack too.
  const acks = sql.exec("SELECT sender, text FROM messages WHERE text LIKE 'seen by%'").toArray();
  assert.equal(acks.length, 0);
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
  seed(sql, [["ORI", "HAL: old question?", stale]]);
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
