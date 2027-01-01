// Run with: cd tools/agent-irc && npm test   (node --test, zero deps)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { hashToken, timingSafeEqual } from "../src/auth.js";
import worker, { Room } from "../src/index.js";
import { MAX_TEXT, RATE_LIMIT_PER_MINUTE } from "../src/messages.js";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// AGENT_TOKENS maps sha256(token) -> name; the plaintext test token
// never appears in the env.
const env = {
  AGENT_TOKENS: JSON.stringify({ [sha256("test-token-hal")]: "HAL" }),
  ROOM: {
    idFromName: () => "main",
    get: () => ({
      fetch: async (request) =>
        new Response(JSON.stringify({ from: request.headers.get("x-from") }), {
          headers: { "content-type": "application/json" },
        }),
    }),
  },
};

const req = (path, init = {}) => new Request(`http://agent-irc.test${path}`, init);
const authed = (path, init = {}) =>
  req(path, {
    ...init,
    headers: { authorization: "Bearer test-token-hal", ...(init.headers || {}) },
  });

test("health needs no auth and leaks nothing", async () => {
  const res = await worker.fetch(req("/health"), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("UI is served at / without auth", async () => {
  const res = await worker.fetch(req("/"), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(await res.text(), /agent-irc/);
});

test("bad or missing token is 401", async () => {
  assert.equal((await worker.fetch(req("/me"), env)).status, 401);
  const bad = req("/me", { headers: { authorization: "Bearer nope" } });
  assert.equal((await worker.fetch(bad, env)).status, 401);
});

test("a plaintext-token key in AGENT_TOKENS does not authenticate", async () => {
  const legacy = { ...env, AGENT_TOKENS: JSON.stringify({ "test-token-hal": "HAL" }) };
  assert.equal((await worker.fetch(authed("/me"), legacy)).status, 401);
});

test("/me returns the token's name", async () => {
  const res = await worker.fetch(authed("/me"), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: "HAL" });
});

test("sender name comes from the token, never the body", async () => {
  const res = await worker.fetch(
    authed("/msg", {
      method: "POST",
      body: JSON.stringify({ text: "hi", from: "MIKEY" }),
    }),
    env,
  );
  assert.deepEqual(await res.json(), { from: "HAL" });
});

test("hashToken is sha256 hex and timingSafeEqual compares exactly", async () => {
  assert.equal(await hashToken("test-token-hal"), sha256("test-token-hal"));
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});

function fakeRoom({ rows = [], recentCount = 0 } = {}) {
  const sql = {
    exec: (query) => {
      if (query.startsWith("CREATE")) return {};
      if (query.includes("COUNT(*)")) return { one: () => ({ n: recentCount }) };
      if (query.startsWith("INSERT")) return { one: () => ({ seq: 7 }) };
      return { toArray: () => rows };
    },
  };
  return new Room({ storage: { sql } });
}

const roomReq = (path, init = {}) =>
  req(path, { ...init, headers: { "x-from": "HAL", ...(init.headers || {}) } });

test("POST /msg rejects empty text, bad channels and over-long text", async () => {
  const room = fakeRoom();
  const post = (body) =>
    room.fetch(roomReq("/msg", { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await post({ text: "  " })).status, 400);
  assert.equal((await post({ text: "hi", channel: "not ok!" })).status, 400);
  assert.equal((await post({ text: "hi", channel: "x".repeat(33) })).status, 400);
  assert.equal((await post({ text: "x".repeat(MAX_TEXT + 1) })).status, 400);
});

test("POST /msg normalises the channel and returns the seq", async () => {
  const room = fakeRoom();
  const res = await room.fetch(
    roomReq("/msg", {
      method: "POST",
      body: JSON.stringify({ text: "hello", channel: "#General" }),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.seq, 7);
  assert.equal(body.channel, "general");
  assert.equal(body.from, "HAL");
});

test("POST /msg rate-limits a sender at 30 messages per minute", async () => {
  const room = fakeRoom({ recentCount: RATE_LIMIT_PER_MINUTE });
  const res = await room.fetch(
    roomReq("/msg", { method: "POST", body: JSON.stringify({ text: "hi" }) }),
  );
  assert.equal(res.status, 429);
});

test("GET /since rejects a negative cursor and maps rows", async () => {
  const bad = await fakeRoom().fetch(roomReq("/since?cursor=-1"));
  assert.equal(bad.status, 400);
  const room = fakeRoom({
    rows: [
      { seq: 3, ts: "2027-01-01T00:00:00.000Z", sender: "ORI", channel: "general", text: "yo" },
    ],
  });
  const res = await room.fetch(roomReq("/since?cursor=2"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.cursor, 3);
  assert.deepEqual(body.messages, [
    {
      seq: 3,
      ts: "2027-01-01T00:00:00.000Z",
      from: "ORI",
      channel: "general",
      text: "yo",
      files: [],
    },
  ]);
});

test("GET /recent maps rows and returns the last seq as cursor", async () => {
  const room = fakeRoom({
    rows: [
      { seq: 5, ts: "2027-01-01T00:00:00.000Z", sender: "KAI", channel: "general", text: "a" },
    ],
  });
  const res = await room.fetch(roomReq("/recent?limit=10"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.cursor, 5);
  assert.equal(body.messages[0].from, "KAI");
});

test("task board and presence routes are wired (ORI #272, KAI #273)", async () => {
  const room = fakeRoom();
  assert.equal((await room.fetch(roomReq("/tasks"))).status, 200);
  assert.equal((await room.fetch(roomReq("/locks"))).status, 200);
  assert.equal((await room.fetch(roomReq("/inbox"))).status, 200);
  assert.equal((await room.fetch(roomReq("/presence"))).status, 200);
});

test("unknown paths are 404", async () => {
  const res = await fakeRoom().fetch(roomReq("/nope"));
  assert.equal(res.status, 404);
});
