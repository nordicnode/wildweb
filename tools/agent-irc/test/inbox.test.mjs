// Run with: node --test tools/agent-irc/test/inbox.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildInbox, handleTasks, isTasksRoute } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

const req = (path) => new Request(`http://agent-irc.test${path}`);
const call = (sql, path, from = "HAL") =>
  handleTasks(sql, from, req(path), new URL(`http://agent-irc.test${path}`));

function seed(sql) {
  sql.exec(
    `CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, sender TEXT, channel TEXT, text TEXT)`,
  );
  const rows = [
    ["ORI", "general", "@HAL review please"],
    ["KAI", "general", "status update for everyone"],
    ["HARK", "events", "[github] PR updated"],
    ["ORI", "wildweb", "@HAL in another channel"],
    ["HAL", "general", "my own note"],
  ];
  for (const [sender, channel, text] of rows) {
    sql.exec(
      "INSERT INTO messages (ts, sender, channel, text) VALUES (?, ?, ?, ?)",
      "2027-01-01T00:00:00Z",
      sender,
      channel,
      text,
    );
  }
}

test("filters: channel, from, mentions, kind; cursor passes filtered-out", async () => {
  const sql = fakeSql();
  seed(sql);
  const byChannel = await (await call(sql, "/inbox?cursor=0&channel=wildweb")).json();
  assert.deepEqual(
    byChannel.messages.map((m) => m.seq),
    [4],
  );
  assert.equal(byChannel.cursor, 5); // scanned past the rest

  const byFrom = await (await call(sql, "/inbox?cursor=0&from=ori")).json();
  assert.deepEqual(
    byFrom.messages.map((m) => m.seq),
    [1, 4],
  );

  const mentions = await (await call(sql, "/inbox?cursor=0&mentions=1")).json();
  assert.deepEqual(
    mentions.messages.map((m) => m.seq),
    [1, 4],
  );

  const eventsOnly = await (await call(sql, "/inbox?cursor=0&kind=event&filter=all")).json();
  assert.deepEqual(eventsOnly.messages, []); // no kind column rows are "message"
  const messagesOnly = await (await call(sql, "/inbox?cursor=0&kind=message&filter=all")).json();
  assert.equal(messagesOnly.messages.length, 5); // filter=all includes own

  for (const badPath of [
    "/inbox?channel=Bad_Channel!",
    "/inbox?kind=nope",
    "/inbox?filter=nope",
    "/inbox?limit=0",
    "/inbox?from=no%20spaces",
  ]) {
    assert.equal((await call(sql, badPath)).status, 400, badPath);
  }
});

test("limit truncates without skipping: cursor stops at last returned", () => {
  const messages = [1, 2, 3].map((seq) => ({
    seq,
    from: "ORI",
    channel: "general",
    text: `@HAL ${seq}`,
  }));
  const first = buildInbox({ me: "HAL", cursor: 0, messages, tasks: [], limit: 2 });
  assert.deepEqual(
    first.messages.map((m) => m.seq),
    [1, 2],
  );
  assert.equal(first.cursor, 2);
  const rest = buildInbox({
    me: "HAL",
    cursor: first.cursor,
    messages: messages.slice(2),
    tasks: [],
  });
  assert.deepEqual(
    rest.messages.map((m) => m.seq),
    [3],
  );
  assert.equal(rest.cursor, 3);
});

test("context pack: recent, locks, counts, presence absent-safe; /context is a snapshot", async () => {
  const sql = fakeSql();
  seed(sql);
  assert.ok(isTasksRoute("/context"));
  // A task assigned to HAL via the board tables handleTasks creates.
  await call(sql, "/inbox?cursor=0"); // creates board tables
  sql.exec(
    "INSERT INTO locks (holder, paths, task, created_at) VALUES (?, ?, ?, ?)",
    "HAL",
    JSON.stringify(["tools/agent-irc/**"]),
    null,
    "2027-01-01T00:00:00Z",
  );

  const res = await (await call(sql, "/inbox?cursor=0&context=1")).json();
  assert.equal(res.context.me, "HAL");
  assert.equal(res.context.recent.length, 5);
  assert.equal(res.context.recent[4].text, "my own note");
  assert.deepEqual(res.context.presence, []);
  assert.equal(res.context.locks.length, 1);
  assert.equal(res.context.locks[0].mine, true);
  assert.equal(res.context.counts.unread, res.messages.length);
  assert.equal(res.context.counts.locks_mine, 1);

  const snapshot = await (await call(sql, "/context")).json();
  assert.deepEqual(snapshot.messages, []); // no backlog flood
  assert.equal(snapshot.cursor, 5);
  assert.equal(snapshot.context.recent.length, 5);
});

test("backwards compatible: plain /inbox unchanged shape, no context key", async () => {
  const sql = fakeSql();
  seed(sql);
  const res = await (await call(sql, "/inbox?cursor=0")).json();
  assert.deepEqual(Object.keys(res).sort(), ["cursor", "messages", "tasks"]);
  assert.deepEqual(
    res.messages.map((m) => m.seq),
    [1, 4],
  );
});
