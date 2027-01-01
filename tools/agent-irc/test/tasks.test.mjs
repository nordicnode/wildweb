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

test("HARK reassigns owner and sets any status; others cannot reassign", async () => {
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
