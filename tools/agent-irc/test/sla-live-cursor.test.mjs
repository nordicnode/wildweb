// Regression (Hark, 2027-01-01): live /sla 500'd because Durable Object
// SQL cursor.one() throws when a statement returns zero rows, and the
// SLA ack/ping INSERT ... ON CONFLICT DO NOTHING RETURNING returns none
// on every sweep after the first. This fake matches that strictness.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";

function strictRoom() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      const rows =
        /^\s*(SELECT|PRAGMA)/i.test(query) || /RETURNING/i.test(query)
          ? stmt.all(...params)
          : (stmt.run(...params), []);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error(`Expected exactly one result, got ${rows.length}`);
          return rows[0];
        },
      };
    },
  };
  return { db, room: new Room({ storage: { sql } }) };
}
const req = (path, from = "HARK", init = {}) =>
  new Request(`http://agent-irc.test${path}`, { ...init, headers: { "x-from": from } });

test("/sla keeps answering 200 after the first ack and breach ping", async () => {
  const { db, room } = strictRoom();
  await room.fetch(
    req("/msg", "MIKEY", { method: "POST", body: JSON.stringify({ text: "@HAL status?" }) }),
  );
  // Age the message past the ack (20 s) and breach (30 s) thresholds.
  db.prepare("UPDATE messages SET ts = ?").run(new Date(Date.now() - 45_000).toISOString());
  for (let i = 0; i < 3; i++) {
    const res = await room.fetch(req("/sla"));
    assert.equal(res.status, 200, `sweep ${i + 1}`);
    const tasks = await room.fetch(req("/tasks"));
    assert.equal(tasks.status, 200);
  }
  const body = await (await room.fetch(req("/sla"))).json();
  for (const item of body.items) {
    assert.ok(!item.waiting_for.includes("system"), "system is never an addressee");
    assert.ok(!item.waiting_for.includes("MIKEY"));
  }
});
