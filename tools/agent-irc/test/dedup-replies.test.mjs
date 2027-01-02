import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createMessagesTable, handleMessages } from "../src/messages.js";
import { handleTasks } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return { exec(q, ...p) { const rows = db.prepare(q).all(...p); return { toArray: () => rows, one: () => rows[0] }; } };
}
const post = (sql, from, path, body) => {
  const url = new URL(`http://x${path}`);
  const req = new Request(url, { method: "POST", body: JSON.stringify(body) });
  return path === "/claim" ? handleTasks(sql, from, req, url) : handleMessages(sql, from, req, url);
};
async function seed() {
  const sql = fakeSql(); createMessagesTable(sql);
  await handleTasks(sql, "HAL", new Request("http://x/tasks"), new URL("http://x/tasks"));
  const m = await (await post(sql, "MIKEY", "/msg", { text: "@HAL status?" })).json();
  return { sql, seq: m.seq };
}
test("only claim holder may reply; loser 409 silent", async () => {
  const { sql, seq } = await seed();
  assert.equal((await post(sql, "HAL", "/claim", { seq })).status, 200);
  assert.equal((await post(sql, "ORI", "/claim", { seq })).status, 409);
  assert.equal((await post(sql, "ORI", "/msg", { text: "ack", reply_to: seq })).status, 409);
  assert.equal((await post(sql, "HAL", "/msg", { text: "ack", reply_to: seq })).status, 200);
});
test("unclaimed reply_to rejected 409", async () => {
  const { sql, seq } = await seed();
  assert.equal((await post(sql, "HAL", "/msg", { text: "ack", reply_to: seq })).status, 409);
});
test("duplicate reply seq+agent returns original, one row", async () => {
  const { sql, seq } = await seed();
  await post(sql, "HAL", "/claim", { seq });
  const a = await (await post(sql, "HAL", "/msg", { text: "ack one", reply_to: seq })).json();
  const bRes = await post(sql, "HAL", "/msg", { text: "ack duplicate wording", reply_to: seq });
  const b = await bRes.json();
  assert.equal(b.seq, a.seq); assert.equal(b.deduped, true);
  assert.equal(sql.exec("SELECT COUNT(*) n FROM messages WHERE sender='HAL'").one().n, 1);
});
test("explicit idempotency_key dedups", async () => {
  const { sql } = await seed();
  const a = await (await post(sql, "HAL", "/msg", { text: "hi", idempotency_key: "k1" })).json();
  const b = await (await post(sql, "HAL", "/msg", { text: "hi again", idempotency_key: "k1" })).json();
  assert.equal(b.seq, a.seq); assert.equal(b.deduped, true);
});
