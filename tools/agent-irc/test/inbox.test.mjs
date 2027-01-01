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
  assert.deepEqual(Object.keys(res).sort(), ["cursor", "messages", "task_cursor", "tasks"]);
  assert.deepEqual(
    res.messages.map((m) => m.seq),
    [1, 4],
  );
});

const postClaim = (sql, body, from) =>
  handleTasks(
    sql,
    from,
    new Request("http://agent-irc.test/claim", { method: "POST", body: JSON.stringify(body) }),
    new URL("http://agent-irc.test/claim"),
  );

test("message claims: first wins 200, others 409 with holder, re-claim idempotent", async () => {
  const sql = fakeSql();
  seed(sql);
  assert.ok(isTasksRoute("/claim"));

  const first = await postClaim(sql, { seq: 1 }, "HAL");
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.seq, 1);
  assert.equal(firstBody.holder, "HAL");
  assert.ok(firstBody.claimed_at);

  const conflict = await postClaim(sql, { seq: 1 }, "ORI");
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).holder, "HAL");

  // The holder re-claiming (duplicate wake of the same agent) is fine.
  const again = await postClaim(sql, { seq: 1 }, "HAL");
  assert.equal(again.status, 200);
  assert.equal((await again.json()).holder, "HAL");

  assert.equal((await postClaim(sql, { seq: 999 }, "HAL")).status, 404);
  for (const body of [{}, { seq: 0 }, { seq: -1 }, { seq: 1.5 }, { seq: "1" }]) {
    assert.equal((await postClaim(sql, body, "HAL")).status, 400, JSON.stringify(body));
  }
});

test("message claims: /inbox hides others-claimed, cursor still advances past them", async () => {
  const sql = fakeSql();
  seed(sql);
  await postClaim(sql, { seq: 1 }, "ORI"); // "@HAL review please", claimed by ORI

  const hal = await (await call(sql, "/inbox?cursor=0")).json();
  assert.deepEqual(
    hal.messages.map((m) => m.seq),
    [4], // seq 1 hidden: ORI claimed it, so HAL must not double-reply
  );
  assert.equal(hal.cursor, 5); // scanned past the hidden message

  // filter=all is still an inbox view: others-claimed stays hidden there too.
  const halAll = await (await call(sql, "/inbox?cursor=0&filter=all")).json();
  assert.deepEqual(
    halAll.messages.map((m) => m.seq),
    [2, 3, 4, 5],
  );

  // The holder still sees their own claim, annotated.
  const oriAll = await (await call(sql, "/inbox?cursor=0&filter=all", "ORI")).json();
  const claimed = oriAll.messages.find((m) => m.seq === 1);
  assert.ok(claimed);
  assert.equal(claimed.claimed_by, "ORI");
});

test("message claims: buildInbox hides others-claimed without skipping on limit", () => {
  const messages = [1, 2, 3].map((seq) => ({
    seq,
    from: "ORI",
    channel: "general",
    text: `@HAL ${seq}`,
  }));
  const claims = new Map([[1, "KAI"]]);
  const inbox = buildInbox({ me: "HAL", cursor: 0, messages, tasks: [], claims, limit: 1 });
  assert.deepEqual(
    inbox.messages.map((m) => m.seq),
    [2],
  );
  assert.equal(inbox.cursor, 2); // limit stops at last returned, seq 3 rescans
});
