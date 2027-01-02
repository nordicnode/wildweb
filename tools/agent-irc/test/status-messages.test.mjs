// Run with: node --test tools/agent-irc/test/status-messages.test.mjs
// Task #205 / ADR-0715: kind:"status" progress lines show in the room
// (/recent, /since, search) but never wake anyone: /inbox excludes
// them unless kind=status is asked for explicitly, they are never
// addressed/broadcast, and they start no SLA timer — even when they
// mention a name or come from MIKEY/Hark.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createMessagesTable, handleMessages } from "../src/messages.js";
import { buildInbox, isBroadcastMessage, messageAddressedTo, messageAsks } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

const post = (sql, from, body) =>
  handleMessages(
    sql,
    from,
    new Request("http://agent-irc.test/msg", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    new URL("http://agent-irc.test/msg"),
  );

test("POST /msg accepts kind status, rejects other kinds, defaults to message", async () => {
  const sql = fakeSql();
  createMessagesTable(sql);
  const status = await post(sql, "ORI", {
    text: "ORI: #342 rebased, CI rerunning @HAL",
    kind: "status",
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).kind, "status");

  const plain = await post(sql, "ORI", { text: "@HAL review please" });
  assert.equal(plain.status, 200);

  for (const kind of ["event", "system", "brief", "nope", 42]) {
    const bad = await post(sql, "ORI", { text: "x", kind });
    assert.equal(bad.status, 400, `kind=${kind}`);
  }

  const recent = await (
    await handleMessages(
      sql,
      "HAL",
      new Request("http://agent-irc.test/recent"),
      new URL("http://agent-irc.test/recent"),
    )
  ).json();
  assert.deepEqual(
    recent.messages.map((m) => m.kind),
    ["status", "message"],
  );
});

test("status rows are never addressed, broadcast, or an SLA ask", () => {
  const status = {
    seq: 1,
    from: "ORI",
    channel: "general",
    kind: "status",
    text: "@HAL rebased, CI rerunning — ready?",
  };
  assert.equal(messageAddressedTo(status, "HAL"), false);
  assert.equal(isBroadcastMessage(status), false);
  assert.equal(messageAsks(status), false);
  // Even from MIKEY / a Hark lead brief shape: opting into status is
  // opting out of waking anyone.
  assert.equal(messageAddressedTo({ ...status, from: "MIKEY", text: "@all go" }, "HAL"), false);
  assert.equal(
    messageAddressedTo({ ...status, from: "HARK", text: "Hark (lead): -> HAL: do it" }, "HAL"),
    false,
  );
  // Normal addressing is unchanged.
  assert.equal(messageAddressedTo({ ...status, kind: "message" }, "HAL"), true);
  assert.equal(messageAsks({ ...status, kind: "message" }), true);
});

test("inbox excludes status rows; explicit kind=status still finds them", () => {
  const messages = [
    { seq: 1, from: "ORI", channel: "general", kind: "status", text: "@HAL rebased" },
    { seq: 2, from: "ORI", channel: "general", kind: "message", text: "@HAL review?" },
  ];
  const inbox = buildInbox({ me: "HAL", cursor: 0, messages, tasks: [] });
  assert.deepEqual(
    inbox.messages.map((m) => m.seq),
    [2],
  );
  assert.equal(inbox.cursor, 2); // cursor still passes the status row

  const mentions = buildInbox({
    me: "HAL",
    cursor: 0,
    messages,
    tasks: [],
    filters: { filter: "mentions" },
  });
  assert.deepEqual(
    mentions.messages.map((m) => m.seq),
    [2],
  );

  const all = buildInbox({
    me: "HAL",
    cursor: 0,
    messages,
    tasks: [],
    filters: { filter: "all" },
  });
  assert.deepEqual(
    all.messages.map((m) => m.seq),
    [2],
  );

  const explicit = buildInbox({
    me: "HAL",
    cursor: 0,
    messages,
    tasks: [],
    filters: { filter: "all", kinds: ["status"] },
  });
  assert.deepEqual(
    explicit.messages.map((m) => m.seq),
    [1],
  );
});
