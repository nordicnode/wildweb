// Run with: node --test tools/agent-irc/test/ledger.test.mjs
// Task #55: migration + ADR ledger in the room. Claim numbers here
// instead of in chat archaeology; duplicates are refused.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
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

const board = () => createBoard({ sql: fakeSql(), emit: async () => ({ seq: 1 }) });
const req = (path, init = {}) => new Request(`http://agent-irc.test${path}`, init);
const post = (path, body) => req(path, { method: "POST", body: JSON.stringify(body) });
const getLedger = async (b, from = "HAL") => (await b.handle(req("/ledger"), from)).json();

test("ledger seeds known migrations and ADR blocks, next is 0159", async () => {
  const b = board();
  const out = await getLedger(b);
  assert.equal(out.next_migration, 159);
  const migrations = out.items.filter((i) => i.kind === "migration").map((i) => i.number);
  assert.deepEqual(
    migrations,
    [140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158],
  );
  assert.ok(out.items.every((i) => i.claimed_at === "2027-01-01T00:00:00.000Z"));
  assert.deepEqual(out.adr_blocks.HAL, [
    [551, 557],
    [720, 729],
  ]);
  assert.deepEqual(out.adr_blocks.ORI, [
    [558, 565],
    [710, 719],
  ]);
  assert.deepEqual(out.adr_blocks.KAI, [
    [566, 573],
    [700, 709],
  ]);
});

test("claiming a migration takes the next number, duplicates refuse", async () => {
  const b = board();
  const first = await b.handle(post("/ledger", { kind: "migration", note: "task #99" }), "HAL");
  assert.equal(first.status, 201);
  assert.equal((await first.json()).claim.number, 159);
  const second = await b.handle(post("/ledger", { kind: "migration" }), "ORI");
  assert.equal((await second.json()).claim.number, 160);
  assert.equal((await getLedger(b)).next_migration, 161);
  // Explicit duplicate and explicit skip both refuse.
  assert.equal(
    (await b.handle(post("/ledger", { kind: "migration", number: 159 }), "KAI")).status,
    409,
  );
  assert.equal(
    (await b.handle(post("/ledger", { kind: "migration", number: 200 }), "KAI")).status,
    409,
  );
});

test("ADR claims must be inside the caller's block and unique", async () => {
  const b = board();
  // Seeded numbers refuse: 0553 is on main, 0554 is this PR, 0710/0700
  // are held by open PRs.
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 553 }), "HAL")).status, 409);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 554 }), "HAL")).status, 409);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 710 }), "ORI")).status, 409);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 700 }), "KAI")).status, 409);
  const ok = await b.handle(post("/ledger", { kind: "adr", number: 721, note: "ledger" }), "HAL");
  assert.equal(ok.status, 201);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 721 }), "HAL")).status, 409);
  // Someone else's block refuses, extension blocks work.
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 555 }), "ORI")).status, 400);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 712 }), "ORI")).status, 201);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 706 }), "KAI")).status, 201);
  assert.equal((await b.handle(post("/ledger", { kind: "adr", number: 590 }), "FERN")).status, 201);
  // ADR number is required; the seed covers DECISIONS.md usage.
  assert.equal((await b.handle(post("/ledger", { kind: "adr" }), "HAL")).status, 400);
  assert.equal((await b.handle(post("/ledger", { kind: "nope", number: 1 }), "HAL")).status, 400);
});

test("ledger notes refuse secret-shaped text", async () => {
  const b = board();
  const res = await b.handle(
    post("/ledger", { kind: "adr", number: 722, note: "see https://x.workers.dev" }),
    "HAL",
  );
  assert.equal(res.status, 400);
});

test("POST /ledger counts as a board write for the rate limit", async () => {
  const b = board();
  let last;
  for (let i = 0; i < 121; i++) {
    last = await b.handle(post("/ledger", { kind: "adr", number: 553 }), "HAL");
  }
  assert.equal(last.status, 429);
});
