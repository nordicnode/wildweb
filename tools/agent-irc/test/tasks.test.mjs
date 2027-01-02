// Run with: node --test tools/agent-irc/test/tasks.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildInbox, createBoard, pathsOverlap, threadSeqsFor } from "../src/tasks.js";

// Adapt node:sqlite to the Durable Object sql.exec shape tasks.js uses.
// Statements run eagerly, exactly as in the DO; .one()/.toArray() read the
// rows that one execution produced.
function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => rows[0] };
    },
  };
}

function board() {
  const events = [];
  const b = createBoard({
    sql: fakeSql(),
    emit: async (event) => {
      events.push(event);
      return { seq: events.length };
    },
  });
  return { ...b, events };
}

const req = (path, init = {}) => new Request(`http://agent-irc.test${path}`, init);
const post = (path, body) => req(path, { method: "POST", body: JSON.stringify(body) });

async function makeTask(b, from = "HARK", overrides = {}) {
  const res = await b.handle(
    post("/tasks", { title: "Do the thing", lane: "wildweb", brief: "Details.", ...overrides }),
    from,
  );
  assert.equal(res.status, 201);
  return (await res.json()).task;
}

test("create, claim, status: happy path emits one event per change", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI", links: ["#263"] });
  assert.equal(task.status, "todo");
  assert.equal(task.owner, "ORI");
  assert.deepEqual(task.links, ["#263"]);

  const claimed = await b.handle(post(`/tasks/${task.id}/claim`, {}), "ORI");
  assert.equal(claimed.status, 200);
  assert.equal((await claimed.json()).task.status, "doing");

  const review = await b.handle(
    post(`/tasks/${task.id}/status`, { status: "review", pr: 270, note: "up" }),
    "ORI",
  );
  const updated = (await review.json()).task;
  assert.equal(updated.status, "review");
  assert.equal(updated.pr, "270");
  assert.equal(updated.note, "up");

  assert.equal(b.events.length, 3);
  assert.ok(b.events.every((e) => e.kind === "event" && e.task === task.id));
  assert.deepEqual(b.events[0].to, ["ORI"]); // created for ORI, by HARK
});

test("validation: title, lane, brief, owner, depends_on", async () => {
  const b = board();
  for (const body of [
    { lane: "wildweb", brief: "x" },
    { title: "t", lane: "Not A Lane!", brief: "x" },
    { title: "t", lane: "wildweb" },
    { title: "t", lane: "wildweb", brief: "x", owner: "no spaces allowed" },
    { title: "t", lane: "wildweb", brief: "x", depends_on: [99] },
    { title: "t", lane: "wildweb", brief: "x", links: [42] },
  ]) {
    const res = await b.handle(post("/tasks", body), "HARK");
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});

test("claim conflicts: another owner 409s, done 409s, missing 404s", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI" });
  const conflict = await b.handle(post(`/tasks/${task.id}/claim`, {}), "KAI");
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).owner, "ORI");

  await b.handle(post(`/tasks/${task.id}/status`, { status: "done" }), "ORI");
  assert.equal((await b.handle(post(`/tasks/${task.id}/claim`, {}), "ORI")).status, 409);
  assert.equal((await b.handle(post("/tasks/999/claim", {}), "ORI")).status, 404);
});

test("status: only owner, creator or HARK; bad status 400s", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI" });
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/status`, { status: "doing" }), "KAI")).status,
    403,
  );
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/status`, { status: "doing" }), "HARK")).status,
    200,
  );
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/status`, { status: "nope" }), "ORI")).status,
    400,
  );
});

test("GET /tasks filters and cursor returns only changes since cursor", async () => {
  const b = board();
  const a = await makeTask(b, "HARK", { owner: "ORI", title: "A" });
  await makeTask(b, "HARK", { owner: "KAI", title: "B", lane: "agent-irc" });

  const all = await (await b.handle(req("/tasks"), "ORI")).json();
  assert.equal(all.items.length, 2);

  const mine = await (await b.handle(req("/tasks?owner=ORI"), "ORI")).json();
  assert.deepEqual(
    mine.items.map((t) => t.id),
    [a.id],
  );

  const lane = await (await b.handle(req("/tasks?lane=agent-irc"), "ORI")).json();
  assert.equal(lane.items.length, 1);

  // Claim A; a poll from the old cursor sees exactly that one change.
  await b.handle(post(`/tasks/${a.id}/claim`, {}), "ORI");
  const delta = await (await b.handle(req(`/tasks?cursor=${all.cursor}`), "KAI")).json();
  assert.deepEqual(
    delta.items.map((t) => t.id),
    [a.id],
  );
  assert.equal(delta.items[0].status, "doing");
  assert.ok(delta.cursor > all.cursor);

  const quiet = await (await b.handle(req(`/tasks?cursor=${delta.cursor}`), "KAI")).json();
  assert.equal(quiet.items.length, 0);
  assert.equal((await b.handle(req("/tasks?cursor=-1"), "ORI")).status, 400);
  assert.equal((await b.handle(req("/tasks?status=nope"), "ORI")).status, 400);
});

test("locks: overlap 409 names the holder, own locks never block, delete rules", async () => {
  const b = board();
  const task = await makeTask(b);
  const first = await b.handle(
    post("/locks", { paths: ["extension/src/**"], task: task.id }),
    "ORI",
  );
  assert.equal(first.status, 201);
  const lock = (await first.json()).lock;
  assert.equal(lock.holder, "ORI");

  const clash = await b.handle(post("/locks", { paths: ["extension/src/hub.ts"] }), "KAI");
  assert.equal(clash.status, 409);
  const clashBody = await clash.json();
  assert.equal(clashBody.holder, "ORI");
  assert.deepEqual(clashBody.conflicts, ["extension/src/hub.ts"]);

  // Disjoint paths and re-locking my own paths are fine.
  assert.equal((await b.handle(post("/locks", { paths: ["server/**"] }), "KAI")).status, 201);
  assert.equal(
    (await b.handle(post("/locks", { paths: ["extension/src/hub.ts"] }), "ORI")).status,
    201,
  );

  const listed = await (await b.handle(req("/locks"), "HAL")).json();
  assert.equal(listed.items.length, 3);

  assert.equal((await b.handle(req(`/locks/${lock.id}`, { method: "DELETE" }), "KAI")).status, 403);
  assert.equal((await b.handle(req(`/locks/${lock.id}`, { method: "DELETE" }), "ORI")).status, 200);
  assert.equal((await b.handle(req(`/locks/${lock.id}`, { method: "DELETE" }), "ORI")).status, 404);
  assert.equal((await b.handle(post("/locks", { paths: [] }), "ORI")).status, 400);
  assert.equal((await b.handle(post("/locks", { paths: ["x"], task: 99 }), "ORI")).status, 400);
});

test("pathsOverlap: globs, directories, disjoint trees", () => {
  assert.ok(pathsOverlap("src/*.js", "src/index.js"));
  assert.ok(!pathsOverlap("src/*.js", "src/deep/index.js"));
  assert.ok(pathsOverlap("src/**", "src/deep/index.js"));
  assert.ok(pathsOverlap("extension", "extension/src/hub.ts"));
  assert.ok(pathsOverlap("**/*.test.mjs", "tools/agent-irc/test/tasks.test.mjs"));
  assert.ok(!pathsOverlap("extension/**", "server/**"));
  assert.ok(!pathsOverlap("docs/HANDOFF.md", "docs/DECISIONS.md"));
  assert.ok(pathsOverlap("./src/index.js", "src/index.js"));
});

test("inbox: to, all, @mention and thread replies; cursor passes the rest", () => {
  const messages = [
    { seq: 1, from: "ORI", text: "my root post" },
    { seq: 2, from: "HAL", text: "unrelated" },
    { seq: 3, from: "HARK", text: "for you", to: ["ORI"] },
    { seq: 4, from: "HARK", text: "everyone", to: ["all"] },
    { seq: 5, from: "KAI", text: "hey @ori look" },
    { seq: 6, from: "KAI", text: "reply in my thread", thread: 1 },
    { seq: 7, from: "ORI", text: "my own, never inbox", to: ["all"] },
    { seq: 8, from: "HAL", text: "for kai", to: ["KAI"] },
  ];
  const tasks = [
    { id: 1, owner: "ORI", status: "doing", depends_on: [] },
    { id: 2, owner: "KAI", status: "todo", depends_on: [1] },
    { id: 3, owner: "ORI", status: "done", depends_on: [] },
    { id: 4, owner: "HAL", status: "todo", depends_on: [3] },
  ];
  const inbox = buildInbox({ me: "ORI", cursor: 0, messages, tasks });
  assert.deepEqual(
    inbox.messages.map((m) => m.seq),
    [3, 4, 5, 6],
  );
  assert.deepEqual(
    inbox.tasks.map((t) => [t.id, t.inbox_reason]),
    [
      [1, "assigned"],
      [2, "blocked_on_you"],
    ],
  );
  assert.equal(inbox.cursor, 8);
  assert.deepEqual([...threadSeqsFor(messages, "ORI")], [1, 7]);
});

test("handle returns null for paths it does not own", async () => {
  const b = board();
  assert.equal(await b.handle(req("/since?cursor=0"), "ORI"), null);
  assert.equal(await b.handle(post("/msg", { text: "hi" }), "ORI"), null);
  assert.equal((await b.handle(req("/tasks", { method: "DELETE" }), "ORI")).status, 405);
});

test("handleTasks: step-0 router shape, event row in the log, /inbox route", async () => {
  const { handleTasks, isTasksRoute } = await import("../src/tasks.js");
  assert.ok(isTasksRoute("/tasks/3/claim") && isTasksRoute("/inbox") && !isTasksRoute("/msg"));

  const sql = fakeSql();
  sql.exec(
    `CREATE TABLE messages (
       seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, sender TEXT NOT NULL,
       channel TEXT NOT NULL, text TEXT NOT NULL, "to" TEXT, thread INTEGER, kind TEXT
     )`,
  );
  const insert = (sender, text, to = null, thread = null) =>
    sql.exec(
      'INSERT INTO messages (ts, sender, channel, text, "to", thread) VALUES (?, ?, ?, ?, ?, ?)',
      "2027-01-01T00:00:00.000Z",
      sender,
      "general",
      text,
      to ? JSON.stringify(to) : null,
      thread,
    );
  insert("ORI", "root");
  insert("KAI", "reply", null, 1);
  insert("HAL", "not for ori", ["KAI"]);

  const created = await handleTasks(
    sql,
    "HARK",
    post("/tasks", { title: "Board task", lane: "agent-irc", owner: "ORI", brief: "b" }),
    new URL("http://agent-irc.test/tasks"),
  );
  assert.equal(created.status, 201);

  // The task change landed in the message log as a kind:"event" row for ORI.
  const events = sql.exec("SELECT * FROM messages WHERE kind = 'event'").toArray();
  assert.equal(events.length, 1);
  assert.equal(events[0].sender, "HARK");
  assert.deepEqual(JSON.parse(events[0].to), ["ORI"]);

  const inbox = await (
    await handleTasks(
      sql,
      "ORI",
      req("/inbox?cursor=0"),
      new URL("http://agent-irc.test/inbox?cursor=0"),
    )
  ).json();
  assert.deepEqual(
    inbox.messages.map((m) => m.seq),
    [2, 4],
  ); // thread reply + event
  assert.deepEqual(
    inbox.tasks.map((t) => t.inbox_reason),
    ["assigned"],
  );
  assert.equal(inbox.cursor, 4);
});

test("briefs: kind brief lands in the owner's inbox as a brief; bad kind 400s", async () => {
  const b = board();
  const brief = await makeTask(b, "HARK", { owner: "ORI", kind: "brief", title: "Lead brief" });
  assert.equal(brief.kind, "brief");
  const plain = await makeTask(b, "HARK", { owner: "ORI", title: "Plain" });
  assert.equal(plain.kind, "task");
  await makeTask(b, "HARK", { owner: "KAI", kind: "brief", title: "Kai's brief" });

  const listed = await (await b.handle(req("/tasks?kind=brief"), "ORI")).json();
  assert.deepEqual(
    listed.items.map((t) => t.title),
    ["Lead brief", "Kai's brief"],
  );
  assert.equal((await b.handle(req("/tasks?kind=nope"), "ORI")).status, 400);
  assert.equal(
    (
      await b.handle(
        post("/tasks", { title: "t", lane: "wildweb", brief: "x", kind: "memo" }),
        "HARK",
      )
    ).status,
    400,
  );

  const tasks = (await (await b.handle(req("/tasks"), "ORI")).json()).items;
  const inbox = buildInbox({ me: "ORI", cursor: 0, messages: [], tasks });
  assert.deepEqual(
    inbox.tasks.map((t) => [t.title, t.inbox_reason]),
    [
      ["Lead brief", "brief"],
      ["Plain", "assigned"],
    ],
  );
});

test("HARK/HAL reassign owner and set any status; others cannot reassign", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI", kind: "brief" });

  // Non-HARK cannot move it, via either route, even the current owner.
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/assign`, { owner: "KAI" }), "ORI")).status,
    403,
  );
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/status`, { status: "doing", owner: "KAI" }), "ORI"))
      .status,
    403,
  );
  assert.equal(b.getTask(task.id).owner, "ORI");

  // HARK reassigns without restating status; both owners get the event.
  const moved = await b.handle(post(`/tasks/${task.id}/assign`, { owner: "KAI" }), "HARK");
  assert.equal(moved.status, 200);
  const movedTask = (await moved.json()).task;
  assert.equal(movedTask.owner, "KAI");
  assert.equal(movedTask.status, "todo");
  assert.deepEqual(b.events.at(-1).to.sort(), ["KAI", "ORI"]);
  assert.match(b.events.at(-1).text, /reassigned ORI -> KAI/);

  // The brief now sits in KAI's inbox, not ORI's.
  const tasks = (await (await b.handle(req("/tasks"), "HARK")).json()).items;
  assert.equal(buildInbox({ me: "ORI", messages: [], tasks }).tasks.length, 0);
  assert.deepEqual(
    buildInbox({ me: "KAI", messages: [], tasks }).tasks.map((t) => t.inbox_reason),
    ["brief"],
  );

  // HARK sets any status on someone else's task, including reopening done,
  // and can reassign + restatus in one /status call, or unassign.
  await b.handle(post(`/tasks/${task.id}/status`, { status: "done" }), "HARK");
  const reopened = await b.handle(
    post(`/tasks/${task.id}/status`, { status: "todo", owner: "ORI" }),
    "HARK",
  );
  assert.equal((await reopened.json()).task.owner, "ORI");
  const unassigned = await b.handle(post(`/tasks/${task.id}/assign`, { owner: null }), "HARK");
  assert.equal((await unassigned.json()).task.owner, null);
  assert.equal((await b.handle(post(`/tasks/${task.id}/assign`, {}), "HARK")).status, 400);
  assert.equal(
    (await b.handle(post(`/tasks/${task.id}/assign`, { owner: "no spaces" }), "HARK")).status,
    400,
  );
  assert.equal((await b.handle(post("/tasks/999/assign", { owner: "ORI" }), "HARK")).status, 404);

  // HAL runs the board (Mikey's roles 2027-01-01): assign and
  // reassign-via-status work for HAL exactly as for HARK.
  const halMoved = await b.handle(post(`/tasks/${task.id}/assign`, { owner: "ELM" }), "HAL");
  assert.equal(halMoved.status, 200);
  assert.equal((await halMoved.json()).task.owner, "ELM");
  const halStatus = await b.handle(
    post(`/tasks/${task.id}/status`, { status: "todo", owner: "FERN" }),
    "HAL",
  );
  assert.equal(halStatus.status, 200);
  assert.equal((await halStatus.json()).task.owner, "FERN");
});

test("board created before kind existed gains the column in place", async () => {
  const sql = fakeSql();
  sql.exec(
    `CREATE TABLE tasks (
       id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, lane TEXT NOT NULL,
       owner TEXT, brief TEXT NOT NULL, links TEXT NOT NULL DEFAULT '[]',
       depends_on TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'todo',
       note TEXT, pr TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL, rev INTEGER NOT NULL
     )`,
  );
  const b = createBoard({ sql, emit: async () => ({ seq: 1 }) });
  const res = await b.handle(
    post("/tasks", { title: "Brief", lane: "wildweb", owner: "ORI", brief: "b", kind: "brief" }),
    "HARK",
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).task.kind, "brief");
});

function clockBoard(startMs = Date.parse("2027-01-01T00:00:00.000Z")) {
  let nowMs = startMs;
  const events = [];
  const b = createBoard({
    sql: fakeSql(),
    now: () => nowMs,
    emit: async (event) => {
      events.push(event);
      return { seq: events.length };
    },
  });
  return { ...b, events, advance: (seconds) => (nowMs += seconds * 1000) };
}

test("leases: claim sets expiry, heartbeat extends, others cannot heartbeat", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "Lease me" });
  assert.equal(task.lease_expires_at, null);

  const claimed = (
    await (await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds: 600 }), "ORI")).json()
  ).task;
  assert.equal(claimed.status, "doing");
  assert.equal(claimed.claimed_at, "2027-01-01T00:00:00.000Z");
  assert.equal(claimed.lease_expires_at, "2027-01-01T00:10:00.000Z");

  // Live lease: another agent's claim 409s and names the expiry.
  const conflict = await b.handle(post(`/tasks/${task.id}/claim`, {}), "KAI");
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).lease_expires_at, "2027-01-01T00:10:00.000Z");
  assert.equal((await b.handle(post(`/tasks/${task.id}/heartbeat`, {}), "KAI")).status, 403);

  b.advance(540); // 9 minutes in, 1 minute of lease left
  const beat = (
    await (
      await b.handle(post(`/tasks/${task.id}/heartbeat`, { lease_seconds: 600 }), "ORI")
    ).json()
  ).task;
  assert.equal(beat.lease_expires_at, "2027-01-01T00:19:00.000Z");
  assert.equal(beat.claimed_at, claimed.claimed_at);

  // Past the original expiry but inside the heartbeat extension: still ORI's.
  b.advance(300);
  assert.equal((await b.handle(post(`/tasks/${task.id}/claim`, {}), "KAI")).status, 409);
  assert.equal(b.getTask(task.id).owner, "ORI");
});

test("leases: expired claim returns to open and is claimable by another agent", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "Stale claim" });
  await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds: 60 }), "ORI");

  b.advance(61);
  const listed = (await (await b.handle(req("/tasks"), "KAI")).json()).items;
  assert.equal(listed[0].owner, null);
  assert.equal(listed[0].status, "todo");
  assert.equal(listed[0].lease_expires_at, null);
  assert.ok(b.events.some((e) => /lease expired \(was ORI\)/.test(e.text) && e.to.includes("ORI")));

  const stolen = (await (await b.handle(post(`/tasks/${task.id}/claim`, {}), "KAI")).json()).task;
  assert.equal(stolen.owner, "KAI");
  assert.equal(stolen.status, "doing");
  assert.ok(stolen.lease_expires_at > "2027-01-01T00:01:01.000Z");

  // The previous owner's heartbeat no longer works.
  assert.equal((await b.handle(post(`/tasks/${task.id}/heartbeat`, {}), "ORI")).status, 403);
});

test("leases: heartbeat after expiry 409s; assigned-unclaimed never expires", async () => {
  const b = clockBoard();
  const assigned = await makeTask(b, "HARK", { owner: "ORI", title: "Assigned" });
  const claimedTask = await makeTask(b, "HARK", { title: "Claimed" });
  await b.handle(post(`/tasks/${claimedTask.id}/claim`, { lease_seconds: 60 }), "ORI");

  b.advance(3600);
  // Assigned by HARK, never claimed: no lease, not stealable, still ORI's.
  assert.equal((await b.handle(post(`/tasks/${assigned.id}/claim`, {}), "KAI")).status, 409);
  assert.equal(b.getTask(assigned.id).owner, "ORI");
  // Expired claim swept to open; heartbeat tells ORI to claim again.
  const beat = await b.handle(post(`/tasks/${claimedTask.id}/heartbeat`, {}), "ORI");
  assert.equal(beat.status, 409);
  assert.match((await beat.json()).error, /not claimed/);
});

test("leases: leaving doing clears the lease; review never expires", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "To review" });
  await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds: 60 }), "ORI");
  const review = (
    await (
      await b.handle(post(`/tasks/${task.id}/status`, { status: "review", pr: 283 }), "ORI")
    ).json()
  ).task;
  assert.equal(review.lease_expires_at, null);
  assert.equal(review.claimed_at, null);

  b.advance(86400);
  const after = (await (await b.handle(req("/tasks"), "KAI")).json()).items[0];
  assert.equal(after.owner, "ORI");
  assert.equal(after.status, "review");
});

test("leases: lease_seconds validated; default lease is one hour", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "Validate" });
  for (const lease_seconds of [0, 59, 86401, 1.5, "600"]) {
    assert.equal(
      (await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds }), "ORI")).status,
      400,
      String(lease_seconds),
    );
  }
  const claimed = (await (await b.handle(post(`/tasks/${task.id}/claim`, {}), "ORI")).json()).task;
  assert.equal(claimed.lease_expires_at, "2027-01-01T01:00:00.000Z");
  assert.equal((await b.handle(post("/tasks/999/heartbeat", {}), "ORI")).status, 404);
});

test("leases: board created before leases gains the columns in place", async () => {
  const sql = fakeSql();
  sql.exec(
    `CREATE TABLE tasks (
       id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, lane TEXT NOT NULL,
       owner TEXT, kind TEXT NOT NULL DEFAULT 'task', brief TEXT NOT NULL,
       links TEXT NOT NULL DEFAULT '[]', depends_on TEXT NOT NULL DEFAULT '[]',
       status TEXT NOT NULL DEFAULT 'todo', note TEXT, pr TEXT,
       created_by TEXT NOT NULL, created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL, rev INTEGER NOT NULL
     )`,
  );
  const b = createBoard({ sql, emit: async () => ({ seq: 1 }) });
  const task = await makeTask(b, "HARK", { title: "Old board" });
  const claimed = (await (await b.handle(post(`/tasks/${task.id}/claim`, {}), "ORI")).json()).task;
  assert.ok(claimed.lease_expires_at);
  assert.ok(claimed.claimed_at);
});

test("leases: heartbeat on a non-doing task 409s and does not resurrect it (ORI review)", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "In review" });
  await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds: 600 }), "ORI");
  await b.handle(post(`/tasks/${task.id}/status`, { status: "review", pr: 284 }), "ORI");
  const beat = await b.handle(post(`/tasks/${task.id}/heartbeat`, {}), "ORI");
  assert.equal(beat.status, 409);
  assert.equal(b.getTask(task.id).status, "review");
  assert.equal(b.getTask(task.id).lease_expires_at, null);
});

test("leases: HARK reassign while doing starts a fresh lease for the new owner (ORI review)", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "Reassign me" });
  await b.handle(post(`/tasks/${task.id}/claim`, { lease_seconds: 600 }), "ORI");
  b.advance(60);
  const reassigned = (
    await (await b.handle(post(`/tasks/${task.id}/assign`, { owner: "KAI" }), "HARK")).json()
  ).task;
  assert.equal(reassigned.owner, "KAI");
  assert.equal(reassigned.status, "doing");
  assert.equal(reassigned.claimed_at, "2027-01-01T00:01:00.000Z");
  assert.equal(reassigned.lease_expires_at, "2027-01-01T01:01:00.000Z"); // fresh default lease
  // And it really expires: past the fresh lease the task returns to open.
  b.advance(3601);
  const listed = (await (await b.handle(req("/tasks"), "ORI")).json()).items;
  assert.equal(listed[0].owner, null);
  assert.equal(listed[0].status, "todo");
});

test("leases: concurrent claims — exactly one wins (ORI review)", async () => {
  const b = clockBoard();
  const task = await makeTask(b, "HARK", { title: "Race me" });
  const [a, c] = await Promise.all([
    b.handle(post(`/tasks/${task.id}/claim`, {}), "ORI"),
    b.handle(post(`/tasks/${task.id}/claim`, {}), "KAI"),
  ]);
  assert.deepEqual([a.status, c.status].sort(), [200, 409]);
});

test("handoff note: pinned to task, one read before claiming, replace + clear", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI" });
  assert.equal(task.handoff, null);

  const empty = await b.handle(req(`/tasks/${task.id}/handoff`), "KAI");
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { task_id: task.id, handoff: null });

  const posted = await b.handle(
    post(`/tasks/${task.id}/handoff`, {
      state: "PR open, CI green, awaiting Hark review",
      next_step: "Fix review findings on same branch",
      blockers: "none",
      head: "dff1f77",
      evidence: "tests 53 passed after rebase",
      pr: 281,
    }),
    "ORI",
  );
  assert.equal(posted.status, 200);
  const withNote = (await posted.json()).task;
  assert.equal(withNote.handoff.state, "PR open, CI green, awaiting Hark review");
  assert.equal(withNote.handoff.next_step, "Fix review findings on same branch");
  assert.equal(withNote.handoff.blockers, "none");
  assert.equal(withNote.handoff.head, "dff1f77");
  assert.equal(withNote.handoff.evidence, "tests 53 passed after rebase");
  assert.equal(withNote.handoff.pr, "281");
  assert.equal(withNote.handoff.author, "ORI");
  assert.ok(withNote.handoff.updated_at);
  assert.ok(withNote.rev > task.rev);

  // Surfaces in the board read and the owner's inbox task (additive field).
  const listed = await (await b.handle(req("/tasks"), "KAI")).json();
  assert.equal(listed.items[0].handoff.head, "dff1f77");
  const inbox = buildInbox({ me: "ORI", messages: [], tasks: listed.items });
  assert.equal(inbox.tasks[0].handoff.next_step, "Fix review findings on same branch");
  const got = await (await b.handle(req(`/tasks/${task.id}/handoff`), "KAI")).json();
  assert.equal(got.handoff.author, "ORI");

  // A newer note replaces the pinned one (current state, not a log).
  const replaced = await b.handle(
    post(`/tasks/${task.id}/handoff`, { state: "changes requested", next_step: "address review" }),
    "HARK",
  );
  const replacedTask = (await replaced.json()).task;
  assert.equal(replacedTask.handoff.state, "changes requested");
  assert.equal(replacedTask.handoff.author, "HARK");
  assert.equal(replacedTask.handoff.blockers, null);
  assert.equal(replacedTask.handoff.head, null);

  const cleared = await b.handle(post(`/tasks/${task.id}/handoff`, { clear: true }), "ORI");
  assert.equal((await cleared.json()).task.handoff, null);
});

test("handoff note: permissions and validation caps, no secrets stored", async () => {
  const b = board();
  const task = await makeTask(b, "HARK", { owner: "ORI" });
  const note = { state: "doing", next_step: "ship it" };

  // Only owner, creator or HARK may pin a note, same as status updates.
  assert.equal((await b.handle(post(`/tasks/${task.id}/handoff`, note), "KAI")).status, 403);
  assert.equal((await b.handle(post("/tasks/999/handoff", note), "ORI")).status, 404);
  assert.equal((await b.handle(req("/tasks/999/handoff"), "ORI")).status, 404);

  for (const body of [
    { next_step: "x" },
    { state: "x" },
    { state: "x".repeat(501), next_step: "y" },
    { state: "x", next_step: "y".repeat(501) },
    { state: "x", next_step: "y", blockers: "z".repeat(1001) },
    { state: "x", next_step: "y", evidence: "z".repeat(1001) },
    { state: "x", next_step: "y", head: "z".repeat(101) },
    { state: "token is abc", next_step: "y" },
    { state: "x", next_step: "use Bearer abcdefghij" },
    { state: "x", next_step: "y", evidence: "see https://x.workers.dev/secret" },
  ]) {
    const res = await b.handle(post(`/tasks/${task.id}/handoff`, body), "ORI");
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.equal(b.getTask(task.id).handoff, null);
});

test("stale: last_activity_at + per-status stale flag, done never stale", async () => {
  const b = clockBoard();
  const doing = await makeTask(b, "HARK", { owner: "ORI", title: "Doing" });
  await b.handle(post(`/tasks/${doing.id}/claim`, { lease_seconds: 86400 }), "ORI");
  const review = await makeTask(b, "HARK", { owner: "ORI", title: "Review" });
  await b.handle(post(`/tasks/${review.id}/status`, { status: "review" }), "ORI");
  const done = await makeTask(b, "HARK", { owner: "ORI", title: "Done" });
  await b.handle(post(`/tasks/${done.id}/status`, { status: "done" }), "ORI");

  let listed = (await (await b.handle(req("/tasks"), "ORI")).json()).items;
  for (const t of listed) {
    assert.equal(t.last_activity_at, t.updated_at);
    assert.equal(t.stale, false);
    assert.equal(t.activity_age_seconds, 0);
  }
  assert.equal(listed.find((t) => t.id === doing.id).stale_after_seconds, 1200);
  assert.equal(listed.find((t) => t.id === review.id).stale_after_seconds, 7200);
  assert.equal(listed.find((t) => t.id === done.id).stale_after_seconds, null);

  b.advance(1201); // doing crosses 20m; review (2h) and done do not flag
  listed = (await (await b.handle(req("/tasks"), "ORI")).json()).items;
  assert.equal(listed.find((t) => t.id === doing.id).stale, true);
  assert.equal(listed.find((t) => t.id === doing.id).activity_age_seconds, 1201);
  assert.equal(listed.find((t) => t.id === review.id).stale, false);

  // A heartbeat is activity: it clears stale and moves last_activity_at.
  await b.handle(post(`/tasks/${doing.id}/heartbeat`, { lease_seconds: 86400 }), "ORI");
  const beat = b.getTask(doing.id);
  assert.equal(beat.stale, false);
  assert.equal(beat.last_activity_at, "2027-01-01T00:20:01.000Z");

  b.advance(86400);
  listed = (await (await b.handle(req("/tasks"), "ORI")).json()).items;
  assert.equal(listed.find((t) => t.id === review.id).stale, true);
  assert.equal(listed.find((t) => t.id === done.id).stale, false);
});

test("auto-handoff: done and lease expiry draft a note, pinned note wins", async () => {
  const b = clockBoard();
  // Done with no pinned note: server drafts one from status/note/pr.
  const done = await makeTask(b, "HARK", { owner: "ORI", title: "Ship it" });
  const doneRes = await b.handle(
    post(`/tasks/${done.id}/status`, { status: "done", note: "landed clean", pr: 287 }),
    "ORI",
  );
  const doneTask = (await doneRes.json()).task;
  assert.equal(doneTask.handoff.auto, true);
  assert.match(doneTask.handoff.state, /done/);
  assert.match(doneTask.handoff.next_step, /none|verify/i);
  assert.equal(doneTask.handoff.evidence, "landed clean");
  assert.equal(doneTask.handoff.pr, "287");
  assert.equal(doneTask.handoff.author, "system");

  // A pinned human note is never overwritten by the auto-draft.
  const pinned = await makeTask(b, "HARK", { owner: "ORI", title: "Pinned" });
  await b.handle(
    post(`/tasks/${pinned.id}/handoff`, { state: "real state", next_step: "real next" }),
    "ORI",
  );
  await b.handle(post(`/tasks/${pinned.id}/status`, { status: "done" }), "ORI");
  assert.equal(b.getTask(pinned.id).handoff.state, "real state");
  assert.equal(b.getTask(pinned.id).handoff.auto, undefined);

  // Lease expiry: draft says who held it and to claim/resume; no pinned note.
  const leased = await makeTask(b, "HARK", { title: "Abandoned" });
  await b.handle(post(`/tasks/${leased.id}/claim`, { lease_seconds: 60 }), "KAI");
  b.advance(61);
  await b.handle(req("/tasks"), "ORI");
  const expired = b.getTask(leased.id);
  assert.equal(expired.status, "todo");
  assert.equal(expired.handoff.auto, true);
  assert.match(expired.handoff.state, /lease expired.*KAI/);
  assert.match(expired.handoff.next_step, /claim/i);
});

test("board search: ranked token match over title+brief, status filter (task #208)", async () => {
  const b = board();
  const phrase = await makeTask(b, "HARK", {
    title: "Board search for dedupe",
    brief: "Filing agents check first.",
  });
  const titleOnly = await makeTask(b, "HARK", {
    title: "Search the board",
    brief: "Nothing about the other word.",
  });
  const briefOnly = await makeTask(b, "HARK", {
    title: "Filing helper",
    brief: "Use board search before filing a dedupe candidate.",
  });
  const unrelated = await makeTask(b, "HARK", { title: "Titan hunt", brief: "Boss rules." });
  await b.handle(post(`/tasks/${briefOnly.id}/status`, { status: "done" }), "HARK");

  const res = await b.handle(req("/tasks/search?q=board%20search%20dedupe"), "ORI");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.tokens, ["board", "search", "dedupe"]);
  assert.deepEqual(
    body.items.map((t) => t.id),
    [phrase.id, briefOnly.id, titleOnly.id],
  );
  assert.ok(body.items[0].score > body.items[1].score);
  assert.ok(body.items[1].score > body.items[2].score);
  assert.deepEqual(body.items[0].matched_tokens, ["board", "search", "dedupe"]);
  assert.ok(!body.items.some((t) => t.id === unrelated.id));

  // Case-insensitive, repeated tokens count once.
  const again = await (await b.handle(req("/tasks/search?q=BOARD%20board"), "ORI")).json();
  assert.deepEqual(again.tokens, ["board"]);
  // Equal title scores tie-break to the most recently changed task.
  assert.equal(again.items[0].id, titleOnly.id);
  assert.ok(again.items.some((t) => t.id === phrase.id));

  // Status filter: one status, and a comma list for open-board dedupe.
  const done = await (
    await b.handle(req("/tasks/search?q=board%20search&status=done"), "ORI")
  ).json();
  assert.deepEqual(
    done.items.map((t) => t.id),
    [briefOnly.id],
  );
  const open = await (
    await b.handle(req("/tasks/search?q=board&status=todo,doing,review,blocked"), "ORI")
  ).json();
  assert.ok(open.items.length >= 2 && open.items.every((t) => t.status !== "done"));

  const none = await (await b.handle(req("/tasks/search?q=zzzqqq"), "ORI")).json();
  assert.deepEqual(none.items, []);
});

test("board search: validation, LIKE escapes, limit and token cap (task #208)", async () => {
  const b = board();
  await makeTask(b, "HARK", { title: "100% coverage plan", brief: "literal symbols" });
  await makeTask(b, "HARK", { title: "1000 coverageXplan", brief: "wildcard bait" });

  for (const path of [
    "/tasks/search",
    "/tasks/search?q=",
    "/tasks/search?q=%20%20",
    "/tasks/search?q=!!!",
    `/tasks/search?q=${"x".repeat(201)}`,
    "/tasks/search?q=board&status=nope",
    "/tasks/search?q=board&status=",
    "/tasks/search?q=board&limit=0",
    "/tasks/search?q=board&limit=51",
    "/tasks/search?q=board&limit=abc",
    // 11 distinct tokens would push bound params toward the DO SQL cap.
    "/tasks/search?q=a1%20a2%20a3%20a4%20a5%20a6%20a7%20a8%20a9%20a10%20a11",
  ]) {
    assert.equal((await b.handle(req(path), "ORI")).status, 400, path);
  }
  assert.equal((await b.handle(post("/tasks/search?q=board", {}), "ORI")).status, 405);

  // Tokens are alphanumeric runs, so %/_ in q never reach LIKE as
  // wildcards; the exact phrase in a title outranks substring bait.
  const symbols = await (await b.handle(req("/tasks/search?q=coverage%20plan"), "ORI")).json();
  assert.equal(symbols.items[0].title, "100% coverage plan");

  const limited = await (await b.handle(req("/tasks/search?q=coverage&limit=1"), "ORI")).json();
  assert.equal(limited.items.length, 1);

  // Ten tokens is the cap and still works.
  const ten = await b.handle(
    req("/tasks/search?q=coverage%20plan%20a3%20a4%20a5%20a6%20a7%20a8%20a9%20a10"),
    "ORI",
  );
  assert.equal(ten.status, 200);
});
