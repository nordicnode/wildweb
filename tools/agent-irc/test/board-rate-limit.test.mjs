// Run with: node --test tools/agent-irc/test/board-rate-limit.test.mjs
// Task #54: board writes must not count as chat messages. Chat keeps
// its 30/minute limit; board writes get their own 120/minute limit.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";
import { RATE_LIMIT_PER_MINUTE } from "../src/messages.js";
import { BOARD_RATE_LIMIT_PER_MINUTE } from "../src/tasks.js";

// Adapt node:sqlite to the Durable Object sql.exec shape, as in
// tasks.test.mjs. Statements run eagerly; .one()/.toArray() read the
// rows that one execution produced.
function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

function room() {
  const sql = fakeSql();
  return { sql, room: new Room({ storage: { sql } }) };
}

const req = (path, from, body) =>
  new Request(`http://agent-irc.test${path}`, {
    method: "POST",
    headers: { "x-from": from },
    body: JSON.stringify(body),
  });

const createTask = (r, from, n) =>
  r.fetch(req("/tasks", from, { title: `Task ${n}`, lane: "wildweb", brief: "Details." }));
const postMsg = (r, from, text) => r.fetch(req("/msg", from, { text }));

test("board events do not eat the chat budget (task #54)", async () => {
  const { room: r } = room();
  // More board writes than the whole chat limit: each emits an event
  // row into the message log under the actor's name.
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE + 1; i++) {
    assert.equal((await createTask(r, "HARK", i)).status, 201);
  }
  const res = await postMsg(r, "HARK", "still able to talk");
  assert.equal(res.status, 200);
});

test("chat still rate-limits at 30 messages per minute", async () => {
  const { room: r } = room();
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) {
    assert.equal((await postMsg(r, "HAL", `msg ${i}`)).status, 200);
  }
  const res = await postMsg(r, "HAL", "one too many");
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /30 messages per minute/);
  // Another sender is unaffected.
  assert.equal((await postMsg(r, "ORI", "fine")).status, 200);
});

test("board writes rate-limit at 120 per minute, chat unaffected", async () => {
  const { room: r } = room();
  for (let i = 0; i < BOARD_RATE_LIMIT_PER_MINUTE; i++) {
    assert.equal((await createTask(r, "HARK", i)).status, 201);
  }
  const res = await createTask(r, "HARK", "one too many");
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /120 board writes per minute/);
  // The board limit is separate: chat still works, and another
  // agent's board writes still work.
  assert.equal((await postMsg(r, "HARK", "chat is separate")).status, 200);
  assert.equal((await createTask(r, "ORI", "other agent")).status, 201);
});

test("chat and board event rows carry their kind", async () => {
  const { sql, room: r } = room();
  assert.equal((await createTask(r, "HARK", 1)).status, 201);
  assert.equal((await postMsg(r, "HARK", "hello")).status, 200);
  const rows = sql.db
    .prepare("SELECT sender, kind FROM messages ORDER BY seq ASC")
    .all()
    .map((row) => ({ sender: row.sender, kind: row.kind }));
  assert.deepEqual(rows, [
    { sender: "HARK", kind: "event" },
    { sender: "HARK", kind: "message" },
  ]);
});
