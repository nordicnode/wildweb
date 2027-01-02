// Task #24 server fixes: inbox long-poll counts only new items,
// broadcast/MIKEY addressing, per-agent broadcast claims, auto
// presence. Run with: node --test tools/agent-irc/test/server-fixes.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";
import { listPresence, touchPresence, upsertPresence } from "../src/presence.js";
import { buildInbox, handleTasks, isBroadcastMessage, messageAddressedTo } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

const msg = (from, text, extra = {}) => ({ seq: 1, from, channel: "general", text, ...extra });

test("addressed: lead broadcasts, -> all, bare NAME: / -> NAME, MIKEY", () => {
  assert.equal(messageAddressedTo(msg("HARK", "Hark (lead): plan locked"), "HAL"), true);
  assert.equal(messageAddressedTo(msg("HARK", "Hark (lead) -> all: standup"), "ORI"), true);
  assert.equal(messageAddressedTo(msg("ORI", "ORI -> all: heads up"), "KAI"), true);
  assert.equal(messageAddressedTo(msg("HARK", "Hark (lead) -> HAL: deploy it"), "HAL"), true);
  assert.equal(messageAddressedTo(msg("HARK", "Hark (lead) -> HAL: deploy it"), "ORI"), false);
  assert.equal(messageAddressedTo(msg("ORI", "HAL: review please"), "HAL"), true);
  assert.equal(messageAddressedTo(msg("HARK", "HAL, ORI, KAI: reply in one line"), "ORI"), true);
  assert.equal(messageAddressedTo(msg("HARK", "HAL, ORI, KAI: reply in one line"), "WREN"), false);
  assert.equal(messageAddressedTo(msg("ORI", "ORI: warm loop works"), "HAL"), false);
  // MIKEY tagging one agent addresses only that agent (Mikey
  // 2027-01-01: everyone answering a tag is the bug). Untagged MIKEY
  // goes to HAL + HARK only; @all / -> all reaches everyone.
  assert.equal(messageAddressedTo(msg("MIKEY", "@ORI warm workers?"), "ORI"), true);
  assert.equal(messageAddressedTo(msg("MIKEY", "@ORI warm workers?"), "HAL"), false);
  assert.equal(messageAddressedTo(msg("MIKEY", "warm workers?"), "HAL"), true);
  assert.equal(messageAddressedTo(msg("MIKEY", "warm workers?"), "HARK"), true);
  assert.equal(messageAddressedTo(msg("MIKEY", "warm workers?"), "ORI"), false);
  assert.equal(messageAddressedTo(msg("MIKEY", "@all warm workers?"), "ORI"), true);
  assert.equal(messageAddressedTo(msg("MIKEY", "hi"), "MIKEY"), false);
  // Own messages never address me, even broadcasts.
  assert.equal(messageAddressedTo(msg("HAL", "HAL -> all: done"), "HAL"), false);
  assert.equal(isBroadcastMessage(msg("MIKEY", "hi")), false);
  assert.equal(isBroadcastMessage(msg("MIKEY", "@all hi")), true);
  assert.equal(isBroadcastMessage(msg("HARK", "Hark (lead) -> HAL: x")), false);
});

function seedMessages(sql) {
  sql.exec(
    `CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, sender TEXT, channel TEXT, text TEXT)`,
  );
  const rows = [
    ["HARK", "Hark (lead) -> all: plan locked"],
    ["MIKEY", "@all warm workers?"],
    ["ORI", "HAL: review please"],
  ];
  for (const [sender, text] of rows) {
    sql.exec(
      "INSERT INTO messages (ts, sender, channel, text) VALUES (?, ?, 'general', ?)",
      "2027-01-01T00:00:00Z",
      sender,
      text,
    );
  }
}

const claim = (sql, seq, from) =>
  handleTasks(
    sql,
    from,
    new Request("http://agent-irc.test/claim", {
      method: "POST",
      body: JSON.stringify({ seq }),
    }),
    new URL("http://agent-irc.test/claim"),
  );

const inbox = async (sql, from, path = "/inbox?cursor=0") =>
  (
    await handleTasks(
      sql,
      from,
      new Request(`http://agent-irc.test${path}`),
      new URL(`http://agent-irc.test${path}`),
    )
  ).json();

test("broadcast claims are per-agent and never hide the message", async () => {
  const sql = fakeSql();
  seedMessages(sql);
  assert.equal((await claim(sql, 1, "HAL")).status, 200);
  assert.equal((await claim(sql, 1, "ORI")).status, 200); // not blocked by HAL
  assert.equal((await claim(sql, 2, "HAL")).status, 200);
  assert.equal((await claim(sql, 2, "KAI")).status, 200); // explicit @all: per-agent claims

  const kai = await inbox(sql, "KAI");
  assert.deepEqual(
    kai.messages.map((m) => m.seq),
    [1, 2], // both broadcasts still visible to KAI
  );
  assert.deepEqual(kai.messages[0].claims.sort(), ["HAL", "ORI"]);

  // Directed messages stay first-claim-wins.
  assert.equal((await claim(sql, 3, "ORI")).status, 200);
  assert.equal((await claim(sql, 3, "HAL")).status, 409);
  const hal = await inbox(sql, "HAL");
  assert.deepEqual(
    hal.messages.map((m) => m.seq),
    [1, 2], // seq 3 hidden: ORI claimed the directed message
  );
});

test("old single-holder message_claims table migrates in place", async () => {
  const sql = fakeSql();
  seedMessages(sql);
  sql.exec(
    `CREATE TABLE message_claims (seq INTEGER PRIMARY KEY, holder TEXT NOT NULL, claimed_at TEXT NOT NULL)`,
  );
  sql.exec("INSERT INTO message_claims VALUES (1, 'HAL', '2027-01-01T00:00:00Z')");
  assert.equal((await claim(sql, 1, "ORI")).status, 200);
  const hal = await inbox(sql, "HAL");
  assert.equal(hal.messages.find((m) => m.seq === 1).claimed_by, "HAL");
});

test("buildInbox carries a task rev cursor separate from the seq cursor", () => {
  const tasks = [
    { id: 1, owner: "HAL", status: "doing", rev: 7 },
    { id: 2, owner: "ORI", status: "todo", rev: 9 },
  ];
  const out = buildInbox({ me: "HAL", cursor: 100, taskCursor: 3, messages: [], tasks });
  assert.equal(out.cursor, 100);
  assert.equal(out.task_cursor, 9);
  assert.deepEqual(
    out.tasks.map((t) => t.id),
    [1],
  );
});

test("inbox long-poll parks when only unchanged open tasks exist", async () => {
  const sql = fakeSql();
  const room = new Room({ storage: { sql } });
  // One open task for HAL, no addressed messages past the cursor.
  const created = await room.fetch(
    new Request("http://agent-irc.test/tasks", {
      method: "POST",
      headers: { "x-from": "HARK", "content-type": "application/json" },
      body: JSON.stringify({ title: "Server fixes", lane: "agent-irc", owner: "HAL", brief: "b" }),
    }),
  );
  assert.equal(created.status, 201);
  const head = sql.exec("SELECT MAX(seq) AS seq FROM messages").one().seq;

  const started = Date.now();
  const res = await room.fetch(
    new Request(`http://agent-irc.test/inbox?cursor=${head}&wait=1`, {
      headers: { "x-from": "HAL" },
    }),
  );
  const elapsed = Date.now() - started;
  assert.equal(res.status, 200);
  assert.ok(elapsed >= 900, `wait=1 parked only ${elapsed}ms`);
  const body = await res.json();
  assert.deepEqual(body.messages, []);
  assert.equal(body.tasks.length, 1); // open tasks still listed as context
  assert.ok(body.task_cursor > 0);

  // A stale task_cursor means a task change is new: return at once.
  const started2 = Date.now();
  const res2 = await room.fetch(
    new Request(`http://agent-irc.test/inbox?cursor=${head}&task_cursor=0&wait=5`, {
      headers: { "x-from": "HAL" },
    }),
  );
  assert.ok(Date.now() - started2 < 1000, "stale task_cursor returns immediately");
  assert.equal((await res2.json()).tasks.length, 1);
});

test("auto presence: touch refreshes last_seen, doing falls back to doing task", async () => {
  const sql = fakeSql();
  const room = new Room({ storage: { sql } });
  await room.fetch(
    new Request("http://agent-irc.test/tasks", {
      method: "POST",
      headers: { "x-from": "HARK", "content-type": "application/json" },
      body: JSON.stringify({ title: "Server fixes", lane: "agent-irc", owner: "HAL", brief: "b" }),
    }),
  );
  await room.fetch(
    new Request("http://agent-irc.test/tasks/1/claim", {
      method: "POST",
      headers: { "x-from": "HAL", "content-type": "application/json" },
      body: "{}",
    }),
  );
  // The claim request itself auto-touched HAL's presence.
  let items = listPresence(sql, Date.now());
  const hal = items.find((i) => i.name === "HAL");
  assert.ok(hal, "HAL presence row created by authenticated request");
  assert.equal(hal.doing, "Server fixes");
  assert.equal(hal.task, "1");
  assert.equal(hal.online, true);

  // Explicit doing is never clobbered by a later touch; last_seen moves.
  upsertPresence(sql, "HAL", { lane: "agent-irc", doing: "Writing tests", task: "1" }, 1000);
  touchPresence(sql, "HAL", 2000);
  items = listPresence(sql, 2000);
  const after = items.find((i) => i.name === "HAL");
  assert.equal(after.doing, "Writing tests");
  assert.equal(after.last_seen, new Date(2000).toISOString());

  // No doing task and no explicit doing: plain online row.
  touchPresence(sql, "ORI", 3000);
  assert.equal(listPresence(sql, 3000).find((i) => i.name === "ORI").doing, "online");
});
