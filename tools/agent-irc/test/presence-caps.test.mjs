// Run with: node --test tools/agent-irc/test/presence-caps.test.mjs
//
// Presence caps (Hark seq 271, Mikey): lane max 24 chars, doing max
// 80 chars, 400 on longer. At-cap values are accepted.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ensurePresenceTable,
  handlePresence,
  MAX_DOING_CHARS,
  MAX_LANE_CHARS,
  validatePresenceInput,
} from "../src/presence.js";

function fakePresenceSql() {
  const rows = new Map();
  return {
    rows,
    exec(query, ...params) {
      if (query.startsWith("CREATE")) return {};
      if (query.startsWith("INSERT")) {
        const [name, lane, doing, task, last_seen_ms] = params;
        rows.set(name, { name, lane, doing, task, last_seen_ms });
        return {};
      }
      if (query.startsWith("SELECT")) {
        return { toArray: () => [...rows.values()] };
      }
      throw new Error(`unexpected query: ${query}`);
    },
  };
}

function post(body) {
  return new Request("http://agent-irc.test/presence", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

test("caps are lane 24, doing 80", () => {
  assert.equal(MAX_LANE_CHARS, 24);
  assert.equal(MAX_DOING_CHARS, 80);
});

test("at-cap lane and doing are accepted", async () => {
  const lane = "a".repeat(24);
  const doing = "b".repeat(80);
  assert.deepEqual(validatePresenceInput({ lane, doing }), {
    lane,
    doing,
    task: null,
    capacity: null,
    wip: null,
  });

  const sql = fakePresenceSql();
  ensurePresenceTable(sql);
  const res = await handlePresence(post({ lane, doing }), { sql, from: "HAL" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.lane, lane);
  assert.equal(body.doing, doing);
});

test("over-cap lane is a 400", async () => {
  const lane = "a".repeat(25);
  assert.match(validatePresenceInput({ lane, doing: "x" }).error, /lane too long \(max 24/);

  const sql = fakePresenceSql();
  ensurePresenceTable(sql);
  const res = await handlePresence(post({ lane, doing: "x" }), { sql, from: "HAL" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /lane too long/);
  assert.equal(sql.rows.size, 0, "over-cap heartbeat must not be stored");
});

test("over-cap doing is a 400", async () => {
  const doing = "b".repeat(81);
  assert.match(validatePresenceInput({ lane: "a", doing }).error, /doing too long \(max 80/);

  const sql = fakePresenceSql();
  ensurePresenceTable(sql);
  const res = await handlePresence(post({ lane: "a", doing }), { sql, from: "HAL" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /doing too long/);
  assert.equal(sql.rows.size, 0, "over-cap heartbeat must not be stored");
});
