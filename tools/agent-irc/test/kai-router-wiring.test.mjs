// Router wiring for KAI's v2 slice (ADR-0567): long-poll wait= on
// /since, /inbox, /tasks; notify() after every writer path; /presence
// and the v2 UI served by the router. Real SQLite (node:sqlite)
// behind the Durable Object sql shape, so handlers run unmodified.
// Run with: node --test test/kai-router-wiring.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker, { Room } from "../src/index.js";

function makeRoom() {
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
  return new Room({ storage: { sql } });
}

const req = (path, { from = "KAI", ...init } = {}) =>
  new Request(`http://agent-irc.test${path}`, {
    ...init,
    headers: { "x-from": from, ...(init.headers || {}) },
  });
const post = (room, path, body, from) =>
  room.fetch(req(path, { method: "POST", body: JSON.stringify(body), from }));

test("presence routes are wired: POST heartbeat, GET lists caller online", async () => {
  const room = makeRoom();
  const res = await post(room, "/presence", { lane: "kai", doing: "wiring #273" });
  assert.equal(res.status, 200);
  const list = await (await room.fetch(req("/presence"))).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].name, "KAI");
  assert.equal(list.items[0].online, true);
});

test("GET /since?wait parks and POST /msg wakes it with the message", async () => {
  const room = makeRoom();
  const started = Date.now();
  const parked = room.fetch(req("/since?cursor=0&wait=5"));
  await new Promise((r) => setTimeout(r, 30));
  await post(room, "/msg", { channel: "general", text: "wake up" }, "HAL");
  const body = await (await parked).json();
  assert.ok(Date.now() - started < 2000, "woken by notify, not timeout");
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].text, "wake up");
});

test("GET /tasks?wait parks and task create + claim wake it", async () => {
  const room = makeRoom();
  const parked = room.fetch(req("/tasks?cursor=0&wait=5"));
  await new Promise((r) => setTimeout(r, 30));
  const created = await (
    await post(room, "/tasks", { title: "t", lane: "kai", brief: "b" }, "HARK")
  ).json();
  const body = await (await parked).json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].title, "t");

  const cursor = body.cursor;
  const parked2 = room.fetch(req(`/tasks?cursor=${cursor}&wait=5`));
  await new Promise((r) => setTimeout(r, 30));
  await post(room, `/tasks/${created.task.id}/claim`, {}, "KAI");
  const body2 = await (await parked2).json();
  assert.equal(body2.items.length, 1);
  assert.equal(body2.items[0].owner, "KAI");
  assert.equal(body2.items[0].status, "doing");
});

test("GET /inbox?wait wakes on a task assigned to the caller", async () => {
  const room = makeRoom();
  const parked = room.fetch(req("/inbox?cursor=0&wait=5", { from: "KAI" }));
  await new Promise((r) => setTimeout(r, 30));
  await post(room, "/tasks", { title: "for kai", lane: "kai", brief: "b", owner: "KAI" }, "HARK");
  const body = await (await parked).json();
  assert.equal(body.tasks.length, 1);
  assert.equal(body.tasks[0].title, "for kai");
});

test("lock create/delete wake /locks waiters; failed writes do not", async () => {
  const room = makeRoom();
  // A rejected write (400) must not resolve the parked request early
  // with an empty list; it stays parked until a real change.
  let settled = false;
  const parked = room
    .fetch(req("/locks?cursor=0&wait=5"))
    .then((r) => r.json())
    .then((b) => {
      settled = true;
      return b;
    });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await post(room, "/locks", { paths: [] }, "KAI")).status, 400);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(settled, false);

  const lock = await (await post(room, "/locks", { paths: ["tools/agent-irc/**"] }, "KAI")).json();
  const body = await parked;
  assert.equal(settled, true);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].holder, "KAI");

  // Delete wakes a waiter parked past the current lock id too (the
  // list shrinks, so the wake must not depend on new items appearing).
  const parked2 = room.fetch(req(`/locks?cursor=${lock.lock.id}&wait=5`));
  await new Promise((r) => setTimeout(r, 30));
  const started = Date.now();
  const del = await room.fetch(req(`/locks/${lock.lock.id}`, { method: "DELETE" }));
  assert.equal(del.status, 200);
  const body2 = await (await parked2).json();
  assert.ok(Date.now() - started < 2000);
  assert.equal(body2.items.length, 0);
});

test("wait is clamped and invalid cursors still 400 immediately", async () => {
  const room = makeRoom();
  const started = Date.now();
  const res = await room.fetch(req("/since?cursor=-1&wait=25"));
  assert.equal(res.status, 400);
  assert.ok(Date.now() - started < 1000);
});

test("UI at / is the v2 UI with locked-down CSP", async () => {
  const res = await worker.fetch(new Request("http://agent-irc.test/"), {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy") || "", /default-src 'none'/);
  assert.match(await res.text(), /agent-irc/);
});
