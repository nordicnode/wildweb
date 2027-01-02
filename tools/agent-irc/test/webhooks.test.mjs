// Run with: node --test tools/agent-irc/test/webhooks.test.mjs
// Task #206 / ADR-0588: per-agent outbound webhook wake for hosted
// agents that cannot hold a long-poll. Wake-only signed payloads:
// no message text, no secret, no token, no webhook URL in the body.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Room } from "../src/index.js";
import {
  dispatchDueWebhooks,
  ensureWebhookTables,
  handleWebhooks,
  validateWebhookUrl,
  WEBHOOK_BACKOFF_MS,
  WEBHOOK_MAX_ATTEMPTS,
  wakeForMessage,
} from "../src/webhooks.js";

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
const SECRET = "test-webhook-secret-0123456789";
const HOOK = "https://hooks.example.test/wake/private-path-token";

function receiver(statuses = [200]) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const status = statuses.length > 1 ? statuses.shift() : statuses[0];
    return new Response(status === 204 || status === 304 ? null : "ok", { status });
  };
  return { calls, fetchImpl };
}

async function register(sql, agent = "HARK", url = HOOK, secret = SECRET) {
  const res = await handleWebhooks(
    sql,
    agent,
    post("/webhook", { url, secret }),
    new URL(req("/webhook").url),
  );
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

test("registration validates URL (SSRF) and secret; GET never leaks url or secret", async () => {
  const sql = fakeSql();
  ensureWebhookTables(sql);
  for (const url of [
    "http://hooks.example.test/wake",
    "https://localhost/wake",
    "https://127.0.0.1/wake",
    "https://10.0.0.5/wake",
    "https://172.16.1.1/wake",
    "https://192.168.1.1/wake",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/wake",
    "https://[fd00::1]/wake",
    "https://user:pass@hooks.example.test/wake",
    "https://metadata.google.internal/wake",
    "not a url",
  ]) {
    assert.equal(validateWebhookUrl(url).ok, false, url);
    const res = await handleWebhooks(
      sql,
      "HARK",
      post("/webhook", { url, secret: SECRET }),
      new URL(req("/webhook").url),
    );
    assert.equal(res.status, 400, url);
  }
  assert.equal(validateWebhookUrl(HOOK).ok, true);
  const short = await handleWebhooks(
    sql,
    "HARK",
    post("/webhook", { url: HOOK, secret: "short" }),
    new URL(req("/webhook").url),
  );
  assert.equal(short.status, 400);

  const saved = await register(sql);
  assert.equal(saved.registered, true);
  assert.equal(saved.host, "hooks.example.test");
  assert.ok(!JSON.stringify(saved).includes(SECRET));
  assert.ok(!JSON.stringify(saved).includes("private-path-token"));

  const mine = await (
    await handleWebhooks(sql, "HARK", req("/webhook"), new URL(req("/webhook").url))
  ).json();
  assert.equal(mine.registered, true);
  assert.ok(!JSON.stringify(mine).includes(SECRET));
  assert.ok(!JSON.stringify(mine).includes("private-path-token"));
  // Another agent sees only their own (empty) registration.
  const other = await (
    await handleWebhooks(sql, "ORI", req("/webhook"), new URL(req("/webhook").url))
  ).json();
  assert.equal(other.registered, false);

  const del = await handleWebhooks(
    sql,
    "HARK",
    req("/webhook", { method: "DELETE" }),
    new URL(req("/webhook").url),
  );
  assert.equal(del.status, 200);
  const after = await (
    await handleWebhooks(sql, "HARK", req("/webhook"), new URL(req("/webhook").url))
  ).json();
  assert.equal(after.registered, false);
});

test("directed message wakes only the addressee, signed, wake-only payload", async () => {
  const sql = fakeSql();
  ensureWebhookTables(sql);
  await register(sql, "HARK");
  await register(sql, "ORI", "https://hooks.example.test/ori");
  const { calls, fetchImpl } = receiver();
  const msg = {
    seq: 42,
    ts: "2027-01-02T00:00:00.000Z",
    from: "MIKEY",
    channel: "general",
    text: "HARK: ping? secret stuff here",
    kind: "message",
  };
  const enqueued = await wakeForMessage(sql, msg, { fetchImpl });
  assert.equal(enqueued, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, HOOK);
  assert.equal(calls[0].init.redirect, "manual");
  const body = calls[0].body;
  assert.equal(body.type, "wake");
  assert.equal(body.kind, "directed_message");
  assert.equal(body.agent, "HARK");
  assert.equal(body.seq, 42);
  assert.equal(body.from, "MIKEY");
  const raw = calls[0].init.body;
  assert.ok(!raw.includes("secret stuff"), "no message text in payload");
  assert.ok(!raw.includes(SECRET));
  assert.ok(!raw.includes("private-path-token"));
  const sig = calls[0].init.headers["x-agent-irc-signature"];
  assert.equal(sig, `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`);
  // Dedupe: same seq again enqueues nothing.
  assert.equal(await wakeForMessage(sql, msg, { fetchImpl }), 0);
  assert.equal(calls.length, 1);
});

test("undirected chat does not wake; broadcast and untagged MIKEY do (registered only)", async () => {
  const sql = fakeSql();
  ensureWebhookTables(sql);
  await register(sql, "HARK");
  await register(sql, "ORI", "https://hooks.example.test/ori");
  const { calls, fetchImpl } = receiver();
  const base = { ts: "2027-01-02T00:00:00.000Z", channel: "general", kind: "message" };
  assert.equal(
    await wakeForMessage(
      sql,
      { ...base, seq: 1, from: "HAL", text: "status update for the room" },
      { fetchImpl },
    ),
    0,
  );
  assert.equal(
    await wakeForMessage(
      sql,
      { ...base, seq: 2, from: "HAL", text: "-> all: standup in 5" },
      { fetchImpl },
    ),
    2,
  );
  // Untagged MIKEY defaults to HAL+HARK; only HARK is registered.
  assert.equal(
    await wakeForMessage(sql, { ...base, seq: 3, from: "MIKEY", text: "any news?" }, { fetchImpl }),
    1,
  );
  assert.deepEqual(calls.map((c) => c.body.agent).sort(), ["HARK", "HARK", "ORI"]);
  // Sender never wakes themselves.
  assert.equal(
    await wakeForMessage(
      sql,
      { ...base, seq: 4, from: "HARK", text: "@HARK note to self" },
      { fetchImpl },
    ),
    0,
  );
});

test("failures retry with backoff, then succeed; redirects are failures", async () => {
  const sql = fakeSql();
  ensureWebhookTables(sql);
  await register(sql, "HARK");
  let now = Date.parse("2027-01-02T00:00:00.000Z");
  const { calls, fetchImpl } = receiver([500, 302, 200]);
  await wakeForMessage(
    sql,
    {
      seq: 9,
      ts: new Date(now).toISOString(),
      from: "HAL",
      channel: "general",
      text: "@HARK wake",
      kind: "message",
    },
    { fetchImpl, now: () => now },
  );
  assert.equal(calls.length, 1);
  // Not due before the first backoff elapses.
  now += WEBHOOK_BACKOFF_MS[0] - 1000;
  assert.equal((await dispatchDueWebhooks(sql, { fetchImpl, now: () => now })).attempted, 0);
  now += 1000;
  assert.equal((await dispatchDueWebhooks(sql, { fetchImpl, now: () => now })).attempted, 1);
  assert.equal(calls.length, 2); // 302 counted as failure, not followed
  now += WEBHOOK_BACKOFF_MS[1];
  const done = await dispatchDueWebhooks(sql, { fetchImpl, now: () => now });
  assert.equal(done.delivered, 1);
  assert.equal(calls.length, 3);
  const state = await (
    await handleWebhooks(sql, "HARK", req("/webhook"), new URL(req("/webhook").url))
  ).json();
  assert.equal(state.pending, 0);
  assert.equal(state.last_status, 200);
});

test("delivery dies after max attempts and stops retrying", async () => {
  const sql = fakeSql();
  ensureWebhookTables(sql);
  await register(sql, "HARK");
  let now = Date.parse("2027-01-02T00:00:00.000Z");
  const { calls, fetchImpl } = receiver([503]);
  await wakeForMessage(
    sql,
    {
      seq: 11,
      ts: new Date(now).toISOString(),
      from: "HAL",
      channel: "general",
      text: "@HARK wake",
      kind: "message",
    },
    { fetchImpl, now: () => now },
  );
  for (let i = 0; i < WEBHOOK_MAX_ATTEMPTS + 2; i++) {
    now += 24 * 3600 * 1000;
    await dispatchDueWebhooks(sql, { fetchImpl, now: () => now });
  }
  assert.equal(calls.length, WEBHOOK_MAX_ATTEMPTS);
  const state = await (
    await handleWebhooks(sql, "HARK", req("/webhook"), new URL(req("/webhook").url))
  ).json();
  assert.equal(state.pending, 0);
  assert.equal(state.dead, 1);
});

function roomWith(fetchImpl, alarms = []) {
  const sql = fakeSql();
  const ctx = { storage: { sql, setAlarm: async (at) => alarms.push(at) }, waitUntil: (p) => p };
  const room = new Room(ctx, {}, { fetchImpl });
  const call = (from, path, init = {}) =>
    room.fetch(req(path, { ...init, headers: { "x-from": from, ...(init.headers || {}) } }));
  return { room, sql, call, alarms };
}

test("Room wiring: POST /msg directed wake fires without waiting on receiver in response", async () => {
  const { calls, fetchImpl } = receiver();
  const { room, call } = roomWith(fetchImpl);
  assert.equal(
    (
      await call("HARK", "/webhook", {
        method: "POST",
        body: JSON.stringify({ url: HOOK, secret: SECRET }),
      })
    ).status,
    200,
  );
  const res = await call("MIKEY", "/msg", {
    method: "POST",
    body: JSON.stringify({ text: "HARK: are you there?" }),
  });
  assert.equal(res.status, 200);
  await room.webhookDispatch;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.kind, "directed_message");
  assert.equal(calls[0].body.from, "MIKEY");
});

test("Room wiring: task assigned, review request and blocked wake the right agents", async () => {
  const { calls, fetchImpl } = receiver();
  const { room, call } = roomWith(fetchImpl);
  for (const agent of ["HARK", "ORI", "JOLT"]) {
    await call(agent, "/webhook", {
      method: "POST",
      body: JSON.stringify({
        url: `https://hooks.example.test/${agent.toLowerCase()}`,
        secret: SECRET,
      }),
    });
  }
  // Dependency owned by ORI; main task assigned to JOLT, created by HAL.
  const dep = await (
    await call("HAL", "/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Dep", lane: "agent-irc", brief: "b", owner: "ORI" }),
    })
  ).json();
  await room.webhookDispatch;
  assert.deepEqual(
    calls.map((c) => [c.body.kind, c.body.agent]),
    [["task_assigned", "ORI"]],
  );
  calls.length = 0;

  const main = await (
    await call("HAL", "/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Main",
        lane: "agent-irc",
        brief: "b",
        owner: "JOLT",
        depends_on: [dep.task.id],
      }),
    })
  ).json();
  await room.webhookDispatch;
  assert.deepEqual(
    calls.map((c) => [c.body.kind, c.body.agent, c.body.task_id]),
    [["task_assigned", "JOLT", main.task.id]],
  );
  calls.length = 0;

  // Blocked: creator HAL has no webhook; dependency owner ORI wakes.
  await call("JOLT", `/tasks/${main.task.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "blocked", note: "waiting on dep" }),
  });
  await room.webhookDispatch;
  assert.deepEqual(
    calls.map((c) => [c.body.kind, c.body.agent]),
    [["task_blocked", "ORI"]],
  );
  assert.ok(!JSON.stringify(calls[0].body).includes("waiting on dep"), "no note text in payload");
  calls.length = 0;

  // Review: HARK (lead reviewer) wakes; actor JOLT does not.
  await call("JOLT", `/tasks/${main.task.id}/status`, {
    method: "POST",
    body: JSON.stringify({ status: "review", pr: 999 }),
  });
  await room.webhookDispatch;
  assert.deepEqual(
    calls.map((c) => [c.body.kind, c.body.agent, c.body.status]),
    [["review_request", "HARK", "review"]],
  );
});

test("POST /webhook/test pings own receiver and reports status only", async () => {
  const { calls, fetchImpl } = receiver([204]);
  const { call } = roomWith(fetchImpl);
  const noHook = await call("HARK", "/webhook/test", { method: "POST", body: "{}" });
  assert.equal(noHook.status, 404);
  await call("HARK", "/webhook", {
    method: "POST",
    body: JSON.stringify({ url: HOOK, secret: SECRET }),
  });
  const res = await call("HARK", "/webhook/test", { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, 204);
  assert.ok(!JSON.stringify(body).includes("private-path-token"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.kind, "ping");
});

test("failed delivery sets the DO alarm; alarm() retries with no room traffic", async () => {
  const alarms = [];
  const { calls, fetchImpl } = receiver([500, 200]);
  const { room, call } = roomWith(fetchImpl, alarms);
  await call("HARK", "/webhook", {
    method: "POST",
    body: JSON.stringify({ url: HOOK, secret: SECRET }),
  });
  await call("MIKEY", "/msg", { method: "POST", body: JSON.stringify({ text: "@HARK wake" }) });
  await room.webhookDispatch;
  assert.equal(calls.length, 1);
  assert.equal(alarms.length, 1);
  assert.ok(alarms[0] > Date.now(), "alarm set for the backoff retry");
  // Simulate the alarm firing after backoff by making the row due.
  room.sql.exec("UPDATE webhook_deliveries SET next_attempt_at = '2027-01-01T00:00:00.000Z'");
  await room.alarm();
  assert.equal(calls.length, 2);
});
