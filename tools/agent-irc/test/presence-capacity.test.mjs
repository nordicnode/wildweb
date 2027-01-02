// Run with: node --test tools/agent-irc/test/presence-capacity.test.mjs
//
// Presence capacity (task #207, ADR-0609): each agent carries
// capacity free|busy plus a wip count (explicit in the heartbeat, else
// derived from their doing board tasks), idle = online + free, and
// GET /presence?free=1 lists only idle agents so HAL can assign work.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ensurePresenceTable,
  handlePresence,
  listPresence,
  touchPresence,
  upsertPresence,
  validatePresenceInput,
} from "../src/presence.js";
import { UI_HTML } from "../src/ui.js";

function fakeSql(tasks = []) {
  const rows = new Map();
  return {
    rows,
    exec(query, ...params) {
      if (query.startsWith("CREATE") || query.startsWith("ALTER")) return {};
      if (query.startsWith("INSERT")) {
        const [name, lane, doing, task, last_seen_ms, capacity, wip] = params;
        const prev = rows.get(name);
        // touchPresence keeps an explicit capacity/wip (no clobber);
        // a heartbeat upsert replaces them. The fake mirrors the SQL:
        // touch is the insert whose conflict clause keeps capacity.
        const keep = query.includes("COALESCE(presence.capacity");
        rows.set(name, {
          name,
          lane: keep && prev ? prev.lane : lane,
          doing: keep && prev && prev.doing && prev.doing !== "online" ? prev.doing : doing,
          task: keep && prev ? (prev.task ?? task) : task,
          last_seen_ms,
          capacity: keep && prev ? (prev.capacity ?? capacity) : (capacity ?? null),
          wip: keep && prev ? (prev.wip ?? wip) : (wip ?? null),
        });
        return {};
      }
      if (query.includes("COUNT(*)")) {
        const byOwner = new Map();
        for (const t of tasks) {
          if (t.status === "doing") byOwner.set(t.owner, (byOwner.get(t.owner) || 0) + 1);
        }
        return {
          toArray: () => [...byOwner].map(([owner, n]) => ({ owner, n })),
        };
      }
      if (query.includes("FROM tasks")) {
        const [owner] = params;
        const mine = tasks
          .filter((t) => t.owner === owner && t.status === "doing")
          .sort((a, b) => b.id - a.id);
        return { toArray: () => mine.slice(0, 1) };
      }
      if (query.startsWith("SELECT")) {
        return { toArray: () => [...rows.values()] };
      }
      throw new Error(`unexpected query: ${query}`);
    },
  };
}

function post(body, query = "") {
  return new Request(`http://agent-irc.test/presence${query}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

test("validate: capacity free|busy and wip count, junk is a 400", () => {
  assert.deepEqual(validatePresenceInput({ lane: "a", doing: "b" }), {
    lane: "a",
    doing: "b",
    task: null,
    capacity: null,
    wip: null,
  });
  assert.deepEqual(validatePresenceInput({ lane: "a", doing: "b", capacity: " Free ", wip: 0 }), {
    lane: "a",
    doing: "b",
    task: null,
    capacity: "free",
    wip: 0,
  });
  assert.match(
    validatePresenceInput({ lane: "a", doing: "b", capacity: "wip" }).error,
    /capacity must be free or busy/,
  );
  assert.match(validatePresenceInput({ lane: "a", doing: "b", wip: -1 }).error, /wip/);
  assert.match(validatePresenceInput({ lane: "a", doing: "b", wip: 1.5 }).error, /wip/);
  assert.match(validatePresenceInput({ lane: "a", doing: "b", wip: "2" }).error, /wip/);
  assert.match(validatePresenceInput({ lane: "a", doing: "b", wip: 100 }).error, /wip/);
});

test("capacity derives from doing tasks: wip>0 busy, wip 0 free+idle, offline never idle", () => {
  const now = 1_000_000;
  const sql = fakeSql([
    { id: 1, owner: "BUSY", status: "doing", title: "one", lane: "x" },
    { id: 2, owner: "BUSY", status: "doing", title: "two", lane: "x" },
    { id: 3, owner: "BUSY", status: "review", title: "three", lane: "x" },
  ]);
  ensurePresenceTable(sql);
  upsertPresence(sql, "BUSY", { lane: "x", doing: "working", task: "1" }, now);
  upsertPresence(sql, "IDLE", { lane: "x", doing: "waiting", task: null }, now);
  upsertPresence(sql, "GONE", { lane: "x", doing: "was here", task: null }, now - 120_000);
  const items = listPresence(sql, now);
  const byName = Object.fromEntries(items.map((i) => [i.name, i]));
  assert.deepEqual([byName.BUSY.capacity, byName.BUSY.wip, byName.BUSY.idle], ["busy", 2, false]);
  assert.deepEqual([byName.IDLE.capacity, byName.IDLE.wip, byName.IDLE.idle], ["free", 0, true]);
  assert.deepEqual(
    [byName.GONE.capacity, byName.GONE.wip, byName.GONE.idle, byName.GONE.online],
    ["free", 0, false, false],
  );
  // Idle first (assignable), then busy online, then offline.
  assert.deepEqual(
    items.map((i) => i.name),
    ["IDLE", "BUSY", "GONE"],
  );
});

test("explicit heartbeat capacity/wip wins over the board derivation", async () => {
  const now = 2_000_000;
  const sql = fakeSql([{ id: 1, owner: "ELM", status: "doing", title: "one", lane: "x" }]);
  ensurePresenceTable(sql);
  // One doing task but room for more: free, wip reported as 1.
  let res = await handlePresence(
    post({ lane: "x", doing: "room for one more", capacity: "free", wip: 1 }),
    { sql, from: "ELM", now: () => now },
  );
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual([body.capacity, body.wip, body.idle], ["free", 1, true]);

  // No board task but busy locally: busy, not idle.
  res = await handlePresence(post({ lane: "x", doing: "heads down", capacity: "busy" }), {
    sql,
    from: "FERN",
    now: () => now,
  });
  body = await res.json();
  assert.deepEqual([body.capacity, body.wip, body.idle], ["busy", 0, false]);

  // A later heartbeat without capacity/wip clears the explicit values
  // back to the board derivation (ELM still has 1 doing task).
  res = await handlePresence(post({ lane: "x", doing: "just working" }), {
    sql,
    from: "ELM",
    now: () => now,
  });
  body = await res.json();
  assert.deepEqual([body.capacity, body.wip, body.idle], ["busy", 1, false]);
});

test("GET /presence?free=1 lists only idle agents, with full counts", async () => {
  const now = 3_000_000;
  const sql = fakeSql([{ id: 1, owner: "BUSY", status: "doing", title: "one", lane: "x" }]);
  ensurePresenceTable(sql);
  upsertPresence(sql, "BUSY", { lane: "x", doing: "working", task: "1" }, now);
  upsertPresence(sql, "IDLE", { lane: "x", doing: "waiting", task: null }, now);
  upsertPresence(sql, "GONE", { lane: "x", doing: "was here", task: null }, now - 120_000);

  const all = await (
    await handlePresence(new Request("http://agent-irc.test/presence"), {
      sql,
      from: "HAL",
      now: () => now,
    })
  ).json();
  assert.equal(all.items.length, 3);
  assert.deepEqual(all.counts, { online: 2, free: 1, busy: 1, idle: 1, wip: 1 });

  const free = await (
    await handlePresence(new Request("http://agent-irc.test/presence?free=1"), {
      sql,
      from: "HAL",
      now: () => now,
    })
  ).json();
  assert.deepEqual(
    free.items.map((i) => i.name),
    ["IDLE"],
  );
  assert.deepEqual(free.counts, all.counts, "counts describe the whole room, not the filter");
});

test("auto-touch refreshes last_seen without clobbering explicit capacity", () => {
  const now = 4_000_000;
  const sql = fakeSql([]);
  ensurePresenceTable(sql);
  upsertPresence(
    sql,
    "ELM",
    { lane: "x", doing: "heads down", task: null, capacity: "busy", wip: 3 },
    now - 30_000,
  );
  touchPresence(sql, "ELM", now);
  const [item] = listPresence(sql, now);
  assert.deepEqual([item.capacity, item.wip, item.idle, item.online], ["busy", 3, false, true]);
});

test("board UI shows idle agents and per-agent capacity/wip", () => {
  assert.ok(UI_HTML.includes("Idle now"), "idle summary line");
  assert.ok(UI_HTML.includes("idle"), "idle state read from presence");
  assert.ok(UI_HTML.includes("capacity"), "capacity read from presence");
  assert.ok(UI_HTML.includes("wip"), "wip count shown");
});
