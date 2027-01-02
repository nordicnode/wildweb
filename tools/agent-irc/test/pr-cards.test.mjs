// Run with: node --test tools/agent-irc/test/pr-cards.test.mjs
// Task #204 (ADR-0706): PR cards sync head/CI/mergeable from GitHub so
// nobody posts "rebased, head Y, CI rerunning" by hand.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  parsePrNumber,
  prCardSweepPlan,
  summarizeChecks,
  summarizePrCard,
} from "../src/pr-cards.js";
import { createBoard } from "../src/tasks.js";

function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

const req = (path, init = {}) => new Request(`http://agent-irc.test${path}`, init);
const post = (path, body) => req(path, { method: "POST", body: JSON.stringify(body) });

const HEAD1 = "a".repeat(40);
const HEAD2 = "b".repeat(40);

function pullFixture(head = HEAD1, overrides = {}) {
  return {
    number: 270,
    state: "open",
    draft: false,
    merged_at: null,
    mergeable: true,
    mergeable_state: "clean",
    updated_at: "2027-01-02T05:00:00Z",
    head: { sha: head, ref: "kai/example" },
    base: { ref: "main" },
    ...overrides,
  };
}

// Fixture GitHub: list + detail + check-runs + compare, counting calls.
function githubFixture(state) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const reply = (body, status = 200, headers = {}) => ({
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      json: async () => body,
    });
    if (state.fail) return reply({ message: "rate limited" }, 403, { "retry-after": "120" });
    const u = String(url);
    if (u.includes("/pulls?")) {
      return reply((state.numbers || [270]).map((n) => pullFixture(state.head, { number: n })));
    }
    const detail = u.match(/\/pulls\/(\d+)$/);
    if (detail) return reply(pullFixture(state.head, { ...state.pull, number: Number(detail[1]) }));
    if (u.includes("/check-runs")) {
      return reply({
        check_runs: [
          { name: "ci", status: "completed", conclusion: state.ci },
          { name: "extension-e2e", status: state.e2eStatus, conclusion: state.e2e },
        ],
      });
    }
    if (u.includes("/compare/")) return reply({ ahead_by: 2, behind_by: state.behind });
    return reply({ message: "not found" }, 404);
  };
  return { fetchImpl, calls };
}

async function boardWithPr(state, nowRef, { token = "test-token" } = {}) {
  const events = [];
  const gh = githubFixture(state);
  const b = createBoard({
    sql: fakeSql(),
    emit: async (event) => {
      events.push(event);
      return { seq: events.length };
    },
    now: () => nowRef.ms,
    fetchImpl: gh.fetchImpl,
    githubToken: token,
  });
  const created = await b.handle(
    post("/tasks", { title: "Example", lane: "wildweb", brief: "x", owner: "KAI" }),
    "HAL",
  );
  const task = (await created.json()).task;
  await b.handle(post(`/tasks/${task.id}/status`, { status: "review", pr: "270" }), "KAI");
  events.length = 0;
  return { b, events, gh, taskId: task.id };
}

test("parsePrNumber accepts bare numbers and wildweb PR URLs only", () => {
  assert.equal(parsePrNumber("270"), 270);
  assert.equal(parsePrNumber(270), 270);
  assert.equal(parsePrNumber("https://github.com/nordicnode/wildweb/pull/348"), 348);
  assert.equal(parsePrNumber("https://github.com/other/repo/pull/348"), null);
  assert.equal(parsePrNumber("kai/example"), null);
  assert.equal(parsePrNumber(null), null);
  assert.equal(parsePrNumber("0"), null);
});

test("summarizeChecks: failure beats pending beats success, missing is pending", () => {
  assert.equal(summarizeChecks([{ status: "completed", conclusion: "success" }]), "success");
  assert.equal(
    summarizeChecks([
      { status: "completed", conclusion: "success" },
      { status: "in_progress", conclusion: null },
    ]),
    "pending",
  );
  assert.equal(
    summarizeChecks([
      { status: "in_progress", conclusion: null },
      { status: "completed", conclusion: "failure" },
    ]),
    "failure",
  );
  assert.equal(summarizeChecks([]), "pending");
  assert.equal(summarizeChecks([{ status: "completed", conclusion: "skipped" }]), "success");
});

test("summarizePrCard carries head, mergeable, behind-by and ci/e2e", () => {
  const card = summarizePrCard({
    pull: pullFixture(),
    checkRuns: [
      { name: "ci", status: "completed", conclusion: "success" },
      { name: "extension-e2e", status: "in_progress", conclusion: null },
      { name: "something-else", status: "completed", conclusion: "failure" },
    ],
    compare: { ahead_by: 2, behind_by: 3 },
    syncedAt: "2027-01-02T05:01:00.000Z",
  });
  assert.equal(card.number, 270);
  assert.equal(card.state, "open");
  assert.equal(card.head_sha, HEAD1);
  assert.equal(card.head_short, "aaaaaaa");
  assert.equal(card.branch, "kai/example");
  assert.equal(card.mergeable, true);
  assert.equal(card.behind_by, 3);
  assert.equal(card.ci, "success");
  assert.equal(card.e2e, "pending");
  assert.equal(card.synced_at, "2027-01-02T05:01:00.000Z");
});

test("board read syncs the card; a later push emits one non-waking event", async () => {
  const state = { head: HEAD1, ci: "success", e2eStatus: "completed", e2e: "success", behind: 0 };
  const nowRef = { ms: Date.parse("2027-01-02T05:02:00Z") };
  const { b, events, gh, taskId } = await boardWithPr(state, nowRef);

  const first = await (await b.handle(req("/tasks"), "KAI")).json();
  const card = first.items.find((t) => t.id === taskId).pr_card;
  assert.equal(card.head_short, "aaaaaaa");
  assert.equal(card.ci, "success");
  assert.equal(card.mergeable, true);
  assert.equal(events.length, 0, "first sync fills the card silently");

  // Inside the 60s sweep window a board read must not refetch GitHub.
  const callsAfterFirst = gh.calls.length;
  await b.handle(req("/tasks"), "KAI");
  assert.equal(gh.calls.length, callsAfterFirst);

  // A push lands; after the window the next board read updates the card
  // and emits exactly one kind:event addressed to nobody (non-waking).
  state.head = HEAD2;
  state.behind = 4;
  state.ci = "failure";
  nowRef.ms += 61_000;
  const second = await (await b.handle(req("/tasks"), "KAI")).json();
  const updated = second.items.find((t) => t.id === taskId).pr_card;
  assert.equal(updated.head_short, "bbbbbbb");
  assert.equal(updated.behind_by, 4);
  assert.equal(updated.ci, "failure");
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "event");
  assert.deepEqual(events[0].to, []);
  assert.match(events[0].text, /PR #270/);
  assert.match(events[0].text, /bbbbbbb/);
});

test("GitHub failure keeps the old card, backs off, and never fails the read", async () => {
  const state = { head: HEAD1, ci: "success", e2eStatus: "completed", e2e: "success", behind: 0 };
  const nowRef = { ms: Date.parse("2027-01-02T05:02:00Z") };
  const { b, gh, taskId } = await boardWithPr(state, nowRef);
  await b.handle(req("/tasks"), "KAI");

  state.fail = true;
  nowRef.ms += 61_000;
  const res = await b.handle(req("/tasks"), "KAI");
  assert.equal(res.status, 200);
  const card = (await res.json()).items.find((t) => t.id === taskId).pr_card;
  assert.equal(card.head_short, "aaaaaaa", "stale card survives a GitHub outage");

  // Retry-After honoured: no new GitHub calls inside the backoff window.
  const calls = gh.calls.length;
  nowRef.ms += 61_000;
  await b.handle(req("/tasks"), "KAI");
  assert.equal(gh.calls.length, calls);
});

test("done tasks are not synced", async () => {
  const state = { head: HEAD1, ci: "success", e2eStatus: "completed", e2e: "success", behind: 0 };
  const nowRef = { ms: Date.parse("2027-01-02T05:02:00Z") };
  const { b, gh, taskId } = await boardWithPr(state, nowRef);
  await b.handle(post(`/tasks/${taskId}/status`, { status: "done" }), "KAI");
  await b.handle(req("/tasks"), "KAI");
  assert.equal(gh.calls.length, 0);
});

test("sweep plan fits the unauthenticated 60/hour GitHub budget", () => {
  const unauth = prCardSweepPlan(false);
  assert.ok(unauth.maxRequestsPerHour <= 60, `unauth plan spends ${unauth.maxRequestsPerHour}/hr`);
  const authed = prCardSweepPlan(true);
  assert.equal(authed.sweepMs, 60_000);
  assert.ok(authed.detailCap > unauth.detailCap);
});

test("detail sync rotates: list-only merges never bump synced_at", async () => {
  // No token: detail cap 1 per 5-min sweep, three PR cards. Every card
  // must reach detail (ci filled) within three sweeps; before the fix
  // the list merge bumped every synced_at, the stalest sort tied, and
  // the same first card won detail forever.
  const state = {
    head: HEAD1,
    ci: "success",
    e2eStatus: "completed",
    e2e: "success",
    behind: 0,
    numbers: [270, 271, 272],
  };
  const nowRef = { ms: Date.parse("2027-01-02T05:02:00Z") };
  const { b, taskId } = await boardWithPr(state, nowRef, { token: null });
  const ids = [taskId];
  for (const pr of ["271", "272"]) {
    const created = await b.handle(
      post("/tasks", { title: `Example ${pr}`, lane: "wildweb", brief: "x", owner: "KAI" }),
      "HAL",
    );
    const task = (await created.json()).task;
    await b.handle(post(`/tasks/${task.id}/status`, { status: "review", pr }), "KAI");
    ids.push(task.id);
  }
  const cards = async () => {
    const items = (await (await b.handle(req("/tasks"), "KAI")).json()).items;
    return ids.map((id) => items.find((t) => t.id === id).pr_card);
  };
  let seen = await cards();
  assert.equal(seen.filter((c) => c.ci === "success").length, 1, "one detail card per sweep");
  assert.ok(
    seen.filter((c) => c.ci === null).every((c) => c.synced_at === null),
    "list-only merge leaves synced_at untouched",
  );
  nowRef.ms += 301_000;
  seen = await cards();
  assert.equal(seen.filter((c) => c.ci === "success").length, 2, "second sweep details next card");
  nowRef.ms += 301_000;
  seen = await cards();
  assert.equal(seen.filter((c) => c.ci === "success").length, 3, "third sweep details last card");
});
