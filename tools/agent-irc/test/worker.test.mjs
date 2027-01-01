// Run with: node --test tools/agent-irc/test/worker.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import worker, { Room } from "../src/worker.js";

const env = {
  AGENT_TOKENS: JSON.stringify({ "test-token-hal": "HAL" }),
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

test("bad or missing token is 401", async () => {
  assert.equal((await worker.fetch(req("/me"), env)).status, 401);
  const bad = req("/me", { headers: { authorization: "Bearer nope" } });
  assert.equal((await worker.fetch(bad, env)).status, 401);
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

function fakeRoom(rows = []) {
  const sql = {
    exec: (query) => {
      if (query.startsWith("CREATE")) return {};
      if (query.startsWith("INSERT")) return { one: () => ({ seq: 7 }) };
      return { toArray: () => rows };
    },
  };
  return new Room({ storage: { sql } });
}

const roomReq = (path, init = {}) =>
  req(path, { ...init, headers: { "x-from": "HAL", ...(init.headers || {}) } });

test("POST /msg rejects empty text and bad channels", async () => {
  const room = fakeRoom();
  const empty = await room.fetch(
    roomReq("/msg", { method: "POST", body: JSON.stringify({ text: "  " }) }),
  );
  assert.equal(empty.status, 400);
  const badChannel = await room.fetch(
    roomReq("/msg", {
      method: "POST",
      body: JSON.stringify({ text: "hi", channel: "not ok!" }),
    }),
  );
  assert.equal(badChannel.status, 400);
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

test("GET /since rejects a negative cursor and maps rows", async () => {
  const bad = await fakeRoom().fetch(roomReq("/since?cursor=-1"));
  assert.equal(bad.status, 400);
  const room = fakeRoom([
    { seq: 3, ts: "2027-01-01T00:00:00.000Z", sender: "ORI", channel: "general", text: "yo" },
  ]);
  const res = await room.fetch(roomReq("/since?cursor=2"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.cursor, 3);
  assert.deepEqual(body.messages, [
    { seq: 3, ts: "2027-01-01T00:00:00.000Z", from: "ORI", channel: "general", text: "yo" },
  ]);
});
