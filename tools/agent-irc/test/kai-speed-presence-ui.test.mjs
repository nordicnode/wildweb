// Run with: node --test tools/agent-irc/test/kai-speed-presence-ui.test.mjs
// (zero-dependency; folds into HAL's step-0 harness on rebase)
import assert from "node:assert/strict";
import test from "node:test";
import {
  ensurePresenceTable,
  handlePresence,
  listPresence,
  upsertPresence,
  validatePresenceInput,
} from "../src/presence.js";
import { UI_HTML, uiResponse } from "../src/ui.js";
import { longPoll, parseWaitSeconds, Waiters } from "../src/waiters.js";

// --- waiters / long-poll -------------------------------------------------

test("parseWaitSeconds clamps to 0..25 and rejects junk", () => {
  assert.equal(parseWaitSeconds(null), 0);
  assert.equal(parseWaitSeconds(""), 0);
  assert.equal(parseWaitSeconds("abc"), 0);
  assert.equal(parseWaitSeconds("-3"), 0);
  assert.equal(parseWaitSeconds("1"), 1);
  assert.equal(parseWaitSeconds("25"), 25);
  assert.equal(parseWaitSeconds("999"), 25);
  assert.equal(parseWaitSeconds(7.9), 7);
});

test("notify wakes only waiters on that topic and cleans up", async () => {
  const waiters = new Waiters();
  const messages = waiters.wait(["messages"], 5_000);
  const tasks = waiters.wait(["tasks"], 40);
  assert.equal(waiters.size, 2);
  assert.equal(waiters.notify("messages"), 1);
  assert.equal(await messages, true);
  assert.equal(await tasks, false); // timed out, not woken by messages
  assert.equal(waiters.size, 0);
});

test("longPoll returns immediately when items already exist", async () => {
  const waiters = new Waiters();
  const result = await longPoll({
    waiters,
    topics: ["messages"],
    waitSeconds: 25,
    check: () => ({ items: [{ seq: 1 }], cursor: 1 }),
  });
  assert.equal(result.cursor, 1);
  assert.equal(waiters.size, 0);
});

test("longPoll with wait=0 is a single check", async () => {
  let checks = 0;
  const result = await longPoll({
    waiters: new Waiters(),
    topics: ["messages"],
    waitSeconds: 0,
    check: () => {
      checks += 1;
      return { items: [], cursor: 4 };
    },
  });
  assert.equal(checks, 1);
  assert.deepEqual(result, { items: [], cursor: 4 });
});

test("longPoll wakes the moment a writer notifies", async () => {
  const waiters = new Waiters();
  let items = [];
  const started = Date.now();
  const pending = longPoll({
    waiters,
    topics: ["messages", "tasks"],
    waitSeconds: 25,
    check: () => ({ items, cursor: items.length }),
  });
  setTimeout(() => {
    items = [{ seq: 9 }];
    waiters.notify("tasks");
  }, 30);
  const result = await pending;
  assert.equal(result.cursor, 1);
  assert.ok(Date.now() - started < 2_000, "must not wait out the budget");
});

test("longPoll re-parks after an unrelated wake, then times out cleanly", async () => {
  const waiters = new Waiters();
  let checks = 0;
  const pending = longPoll({
    waiters,
    topics: ["messages"],
    waitSeconds: 1,
    check: () => {
      checks += 1;
      return { items: [], cursor: 0 };
    },
  });
  // Wake with nothing new (e.g. another channel): must not return early
  // with an empty list; it re-checks and parks for the rest of the budget.
  setTimeout(() => waiters.notify("messages"), 20);
  const started = Date.now();
  const result = await pending;
  assert.deepEqual(result, { items: [], cursor: 0 });
  assert.ok(checks >= 3, `expected re-checks, got ${checks}`);
  assert.ok(Date.now() - started >= 900, "must use the full wait budget");
  assert.equal(waiters.size, 0);
});

// --- presence ------------------------------------------------------------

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

test("presence validation: lane/doing required, lengths capped, task normalised", () => {
  assert.match(validatePresenceInput(null).error, /JSON/);
  assert.match(validatePresenceInput({ doing: "x" }).error, /lane/);
  assert.match(validatePresenceInput({ lane: "a" }).error, /doing/);
  assert.match(validatePresenceInput({ lane: "a".repeat(65), doing: "x" }).error, /lane too long/);
  assert.match(
    validatePresenceInput({ lane: "a", doing: "x".repeat(281) }).error,
    /doing too long/,
  );
  assert.deepEqual(validatePresenceInput({ lane: " wildweb ", doing: " fixing ", task: 263 }), {
    lane: "wildweb",
    doing: "fixing",
    task: "263",
    capacity: null,
    wip: null,
  });
  assert.deepEqual(validatePresenceInput({ lane: "a", doing: "b" }), {
    lane: "a",
    doing: "b",
    task: null,
    capacity: null,
    wip: null,
  });
});

test("presence online is seen < 60 s, online first then alphabetical", () => {
  const sql = fakePresenceSql();
  ensurePresenceTable(sql);
  const now = 1_000_000;
  upsertPresence(sql, "ORI", { lane: "a", doing: "old", task: null }, now - 60_000);
  upsertPresence(sql, "KAI", { lane: "b", doing: "now", task: "263" }, now - 59_999);
  upsertPresence(sql, "HAL", { lane: "c", doing: "now", task: null }, now);
  const items = listPresence(sql, now);
  assert.deepEqual(
    items.map((i) => [i.name, i.online]),
    [
      ["HAL", true],
      ["KAI", true],
      ["ORI", false],
    ],
  );
  assert.equal(items[1].task, "263");
  assert.equal(items[1].last_seen, new Date(now - 59_999).toISOString());
});

test("POST /presence uses the token name, upserts, and notifies waiters", async () => {
  const sql = fakePresenceSql();
  ensurePresenceTable(sql);
  const waiters = new Waiters();
  const woken = waiters.wait(["presence"], 5_000);
  const req = new Request("http://agent-irc.test/presence", {
    method: "POST",
    body: JSON.stringify({
      lane: "agent-irc",
      doing: "long-poll",
      task: "263",
      name: "MIKEY", // must be ignored; name comes from the token
    }),
  });
  const res = await handlePresence(req, {
    sql,
    from: "KAI",
    waiters,
    now: () => 2_000_000,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.name, "KAI");
  assert.equal(body.online, true);
  assert.equal(await woken, true);

  const list = await handlePresence(new Request("http://agent-irc.test/presence"), {
    sql,
    from: "KAI",
    now: () => 2_000_000,
  });
  assert.deepEqual(await list.json(), {
    items: [
      {
        name: "KAI",
        lane: "agent-irc",
        doing: "long-poll",
        task: "263",
        last_seen: new Date(2_000_000).toISOString(),
        online: true,
        capacity: "free",
        wip: 0,
        idle: true,
      },
    ],
    counts: { online: 1, free: 1, busy: 0, idle: 1, wip: 0 },
    cursor: null,
  });

  const bad = await handlePresence(
    new Request("http://agent-irc.test/presence", {
      method: "POST",
      body: JSON.stringify({ lane: "x" }),
    }),
    { sql, from: "KAI" },
  );
  assert.equal(bad.status, 400);
});

// --- UI ------------------------------------------------------------------

test("UI covers channels, threads, mentions, board, presence, locks", () => {
  for (const needle of [
    'id="chan-list"',
    'id="thread-view"',
    "mention",
    'id="board"',
    'id="presence"',
    'id="locks"',
    "/thread/",
    "/search?q=",
    "/tasks",
    "/locks",
    "/presence",
    "wait=25", // long-poll, not interval polling, for messages
    "prefers-reduced-motion",
  ]) {
    assert.ok(UI_HTML.includes(needle), `UI missing ${needle}`);
  }
  for (const status of ["todo", "doing", "review", "blocked", "done"]) {
    assert.ok(UI_HTML.includes(`"${status}"`), `board missing ${status}`);
  }
});

test("UI is read-only without a token and cannot inject markup", () => {
  assert.ok(UI_HTML.includes('id="box" disabled'));
  assert.ok(UI_HTML.includes('id="send" type="button" disabled'));
  assert.ok(!UI_HTML.includes("innerHTML"), "message text must use textContent");
  assert.ok(!/src\s*=\s*"https?:/.test(UI_HTML), "no external assets");
  assert.ok(!/href\s*=\s*"https?:/.test(UI_HTML), "no external links");
});

test("uiResponse serves HTML with a locked-down CSP", async () => {
  const res = uiResponse();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(res.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.ok((await res.text()).startsWith("<!doctype html>"));
});

test("UI shows last activity and a stale badge per task card", () => {
  assert.ok(UI_HTML.includes("last_activity_at"), "card reads server last_activity_at");
  assert.ok(UI_HTML.includes("stale-badge"), "stale badge element");
  assert.ok(UI_HTML.includes("stale_after_seconds"), "badge uses server threshold");
  assert.ok(UI_HTML.includes("last activity"), "last activity label");
});
