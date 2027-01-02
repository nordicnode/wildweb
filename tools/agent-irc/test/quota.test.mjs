// Free-tier quota guard (Hark, 2027-01-01): the room hit Cloudflare's
// daily rows-read cap because every board/inbox read rescanned the log.
// These tests pin the fixes: SLA reads are memoised and throttled, and
// the hot queries have indexes.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";

function countingRoom() {
  const db = new DatabaseSync(":memory:");
  const counts = { slaScan: 0 };
  const sql = {
    exec(query, ...params) {
      if (/FROM messages WHERE seq > \? AND ts >= \?/.test(query)) counts.slaScan++;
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
  return { db, counts, room: new Room({ storage: { sql } }) };
}
const req = (path, from = "HARK", init = {}) =>
  new Request(`http://agent-irc.test${path}`, { ...init, headers: { "x-from": from } });

test("repeated board/inbox/sla reads reuse one SLA scan until a message lands", async () => {
  const { counts, room } = countingRoom();
  await room.fetch(
    req("/msg", "MIKEY", { method: "POST", body: JSON.stringify({ text: "@HAL status?" }) }),
  );
  const before = counts.slaScan;
  for (let i = 0; i < 10; i++) {
    assert.equal((await room.fetch(req("/tasks"))).status, 200);
    assert.equal((await room.fetch(req("/sla"))).status, 200);
    assert.equal((await room.fetch(req("/inbox?cursor=0", "HAL"))).status, 200);
  }
  assert.ok(
    counts.slaScan - before <= 1,
    `expected at most 1 SLA scan, got ${counts.slaScan - before}`,
  );
  await room.fetch(req("/msg", "HAL", { method: "POST", body: JSON.stringify({ text: "on it" }) }));
  await room.fetch(req("/sla"));
  assert.ok(counts.slaScan - before <= 2, "a new message invalidates the memo once");
});

test("hot message queries are indexed", () => {
  const { db } = countingRoom();
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((r) => r.name);
  for (const n of ["messages_sender_seq", "messages_sender_ts", "messages_thread"]) {
    assert.ok(names.includes(n), `missing index ${n}`);
  }
});
