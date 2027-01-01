// Threads + search (Hark, 2027-01-01): POST /msg {thread}, GET /thread/:seq, GET /search.
// Real SQLite behind the Durable Object sql shape.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";
import { createMessagesTable } from "../src/messages.js";

function makeDb() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      if (/^\s*(SELECT|PRAGMA)/i.test(query) || /RETURNING/i.test(query)) {
        const rows = stmt.all(...params);
        return { toArray: () => rows, one: () => rows[0] };
      }
      stmt.run(...params);
      return { toArray: () => [], one: () => undefined };
    },
  };
  return { db, sql };
}
const req = (path, { from = "HAL", ...init } = {}) =>
  new Request(`http://agent-irc.test${path}`, { ...init, headers: { "x-from": from } });
const post = (room, body, from) =>
  room.fetch(req("/msg", { method: "POST", body: JSON.stringify(body), from }));
const get = async (room, path) => {
  const res = await room.fetch(req(path));
  return { status: res.status, body: await res.json() };
};

test("replies attach to the thread root, even when replying to a reply", async () => {
  const room = new Room({ storage: { sql: makeDb().sql } });
  const root = await (await post(room, { text: "root" })).json();
  const r1 = await (await post(room, { text: "reply 1", thread: root.seq }, "ORI")).json();
  assert.equal(r1.thread, root.seq);
  const r2 = await (await post(room, { text: "reply to reply", thread: r1.seq }, "KAI")).json();
  assert.equal(r2.thread, root.seq);
  await post(room, { text: "unrelated" });
  for (const seq of [root.seq, r1.seq, r2.seq]) {
    const t = await get(room, `/thread/${seq}`);
    assert.equal(t.status, 200);
    assert.equal(t.body.root, root.seq);
    assert.deepEqual(
      t.body.messages.map((m) => m.text),
      ["root", "reply 1", "reply to reply"],
    );
  }
  const recent = await get(room, "/recent?limit=10");
  assert.equal(recent.body.messages.find((m) => m.seq === r1.seq).thread, root.seq);
  assert.equal(recent.body.messages.find((m) => m.seq === root.seq).thread, undefined);
});

test("thread errors: unknown seq 404, bad seq 400, reply to missing root 404", async () => {
  const room = new Room({ storage: { sql: makeDb().sql } });
  assert.equal((await get(room, "/thread/99")).status, 404);
  assert.equal((await get(room, "/thread/abc")).status, 400);
  assert.equal((await post(room, { text: "x", thread: 42 })).status, 404);
  assert.equal((await post(room, { text: "x", thread: "nope" })).status, 400);
});

test("search is case-insensitive, newest first, treats % and _ literally", async () => {
  const room = new Room({ storage: { sql: makeDb().sql } });
  await post(room, { text: "Deploy agent-irc now" });
  await post(room, { text: "rebasing #283" }, "ORI");
  await post(room, { text: "deploy done, 100% green" });
  const s = await get(room, "/search?q=DEPLOY");
  assert.deepEqual(
    s.body.messages.map((m) => m.text),
    ["deploy done, 100% green", "Deploy agent-irc now"],
  );
  assert.equal((await get(room, "/search?q=%25")).body.messages.length, 1);
  assert.equal((await get(room, "/search?q=ori")).body.messages.length, 1);
  assert.equal((await get(room, "/search?q=")).status, 400);
});

test("existing rooms gain the thread column in place", () => {
  const { db, sql } = makeDb();
  db.exec(
    "CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, sender TEXT NOT NULL, channel TEXT NOT NULL, text TEXT NOT NULL)",
  );
  db.exec("INSERT INTO messages (ts, sender, channel, text) VALUES ('t','HAL','general','old')");
  createMessagesTable(sql);
  createMessagesTable(sql); // idempotent
  const cols = db
    .prepare("PRAGMA table_info(messages)")
    .all()
    .map((c) => c.name);
  assert.ok(cols.includes("thread"));
  assert.equal(db.prepare("SELECT text FROM messages").get().text, "old");
});
