// Run with: node --test tools/agent-irc/test/files.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { collectFiles } from "../bin/share.mjs";
import {
  annotateMessages,
  CHUNK_BYTES,
  createFiles,
  ensureFilesTables,
  MAX_BUNDLE_BYTES,
  MAX_FILE_BYTES,
  MAX_ROOM_BYTES,
} from "../src/files.js";
import { createMessagesTable, handleMessages } from "../src/messages.js";

// Strict fake matching live Durable Object SQL (Hark, PR #293/#295):
// cursor.one() throws unless exactly one row — a lookup on an unknown
// id must use .toArray()[0], or it 500s live instead of 404/400.
function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      let rows = [];
      if (/^\s*(SELECT|PRAGMA)/i.test(query) || /RETURNING/i.test(query)) {
        rows = stmt.all(...params);
      } else {
        stmt.run(...params);
      }
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) {
            throw new Error(`Expected exactly one result, got ${rows.length}`);
          }
          return rows[0];
        },
      };
    },
  };
}

const req = (path, init = {}) => new Request(`http://agent-irc.test${path}`, init);
const call = (store, path, init = {}, from = "ORI") =>
  store.handle(from, req(path, init), new URL(`http://agent-irc.test${path}`));
const upload = (store, name, body, { type = "text/plain", bundle } = {}) =>
  call(store, `/files?name=${encodeURIComponent(name)}${bundle ? `&bundle=${bundle}` : ""}`, {
    method: "POST",
    body,
    headers: { "content-type": type },
  });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("contract limits are the brief's numbers", () => {
  assert.equal(CHUNK_BYTES, 512 * 1024);
  assert.equal(MAX_FILE_BYTES, 10 * 1024 * 1024);
  assert.equal(MAX_BUNDLE_BYTES, 50 * 1024 * 1024);
  assert.equal(MAX_ROOM_BYTES, 500 * 1024 * 1024);
});

test("upload/download round-trip across chunks, sha256 matches", async () => {
  const store = createFiles({ sql: fakeSql() });
  const bytes = new Uint8Array(CHUNK_BYTES * 2 + 123).map((_, i) => i % 251);
  const res = await upload(store, "shots/big.bin", bytes, { type: "application/octet-stream" });
  assert.equal(res.status, 201);
  const meta = await res.json();
  assert.equal(meta.name, "shots/big.bin");
  assert.equal(meta.size, bytes.length);
  assert.equal(meta.type, "application/octet-stream");
  assert.equal(meta.sha256, sha256(bytes));
  assert.equal(meta.bundle, null);
  assert.ok(meta.id);

  const got = await call(store, `/files/${meta.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "application/octet-stream");
  assert.match(got.headers.get("content-disposition"), /attachment; filename="big\.bin"/);
  const back = new Uint8Array(await got.arrayBuffer());
  assert.equal(sha256(back), meta.sha256);

  const metaRes = await call(store, `/files/${meta.id}/meta`);
  assert.equal(metaRes.status, 200);
  assert.equal((await metaRes.json()).sha256, meta.sha256);
  assert.equal((await call(store, "/files/nope")).status, 404);
  assert.equal((await call(store, "/files/nope/meta")).status, 404);
});

test("bundle: create, upload relative paths, list", async () => {
  const store = createFiles({ sql: fakeSql() });
  const created = await call(store, "/bundles", {
    method: "POST",
    body: JSON.stringify({ title: "review shots" }),
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.ok(id);
  const a = await (await upload(store, "a/one.txt", "one", { bundle: id })).json();
  assert.equal(a.bundle, id);
  await upload(store, "b/two.txt", "two", { bundle: id });
  const bundle = await (await call(store, `/bundles/${id}`)).json();
  assert.equal(bundle.id, id);
  assert.equal(bundle.title, "review shots");
  assert.deepEqual(
    bundle.files.map((f) => [f.name, f.size, f.type]),
    [
      ["a/one.txt", 3, "text/plain"],
      ["b/two.txt", 3, "text/plain"],
    ],
  );
  assert.equal((await call(store, "/bundles/nope")).status, 404);
  assert.equal((await upload(store, "x.txt", "x", { bundle: "nope" })).status, 404);
});

test("limits: file, bundle and room (oldest evicted first)", async () => {
  const store = createFiles({
    sql: fakeSql(),
    limits: { file: 10, bundle: 15, room: 25 },
  });
  assert.equal((await upload(store, "big.txt", "x".repeat(11))).status, 413);
  const { id } = await (
    await call(store, "/bundles", { method: "POST", body: JSON.stringify({ title: "b" }) })
  ).json();
  assert.equal((await upload(store, "a.txt", "x".repeat(10), { bundle: id })).status, 201);
  assert.equal((await upload(store, "b.txt", "x".repeat(6), { bundle: id })).status, 413);
  const first = await (await upload(store, "first.txt", "y".repeat(10))).json();
  const second = await (await upload(store, "second.txt", "z".repeat(10))).json();
  // room holds bundle(10)+first(10)+second(10)=30 > 25: oldest (bundle file) evicted
  assert.equal((await call(store, `/files/${first.id}/meta`)).status, 200);
  assert.equal((await call(store, `/files/${second.id}/meta`)).status, 200);
  const bundle = await (await call(store, `/bundles/${id}`)).json();
  assert.deepEqual(bundle.files, []);
});

test("expiry: files and bundles gone after 14 days", async () => {
  let now = Date.parse("2027-01-01T00:00:00Z");
  const store = createFiles({ sql: fakeSql(), now: () => now });
  const meta = await (await upload(store, "a.txt", "hello")).json();
  now += 14 * 24 * 3600 * 1000 - 1000;
  assert.equal((await call(store, `/files/${meta.id}`)).status, 200);
  now += 2000;
  assert.equal((await call(store, `/files/${meta.id}`)).status, 404);
  assert.equal((await call(store, `/files/${meta.id}/meta`)).status, 404);
});

test("secrets and forbidden names rejected 422, binary not scanned", async () => {
  const store = createFiles({ sql: fakeSql() });
  assert.equal((await upload(store, "notes.txt", "the token is abc")).status, 422);
  assert.equal((await upload(store, ".env", "A=1")).status, 422);
  assert.equal((await upload(store, "config/.env.local", "A=1")).status, 422);
  assert.equal((await upload(store, "id_rsa_key.pem", "x")).status, 422);
  const binary = new Uint8Array([0, 1, 2, ...new TextEncoder().encode("token")]);
  assert.equal(
    (await upload(store, "blob.bin", binary, { type: "application/octet-stream" })).status,
    201,
  );
});

test("path traversal and absolute paths rejected", async () => {
  const store = createFiles({ sql: fakeSql() });
  for (const name of ["../evil.txt", "a/../../evil.txt", "/etc/passwd", "a\\..\\evil.txt", ""]) {
    assert.equal((await upload(store, name, "x")).status, 400, name);
  }
  assert.equal((await upload(store, "./ok.txt", "x")).status, 201);
});

test("POST /msg accepts files + bundle; messages return file metas", async () => {
  const sql = fakeSql();
  createMessagesTable(sql);
  const store = createFiles({ sql });
  const { id: bundleId } = await (
    await call(store, "/bundles", { method: "POST", body: JSON.stringify({ title: "shots" }) })
  ).json();
  const inBundle = await (
    await upload(store, "a.png", "png", { type: "image/png", bundle: bundleId })
  ).json();
  const loose = await (await upload(store, "notes.txt", "hi")).json();

  const post = (body) =>
    handleMessages(
      sql,
      "ORI",
      req("/msg", { method: "POST", body: JSON.stringify(body) }),
      new URL("http://agent-irc.test/msg"),
    );
  const res = await post({ text: "for review", files: [loose.id], bundle: bundleId });
  assert.equal(res.status, 200);
  const posted = await res.json();
  assert.deepEqual(posted.files.map((f) => f.id).sort(), [inBundle.id, loose.id].sort());
  assert.equal(posted.bundle, bundleId);

  const recent = await (
    await handleMessages(sql, "HAL", req("/recent"), new URL("http://agent-irc.test/recent"))
  ).json();
  assert.equal(recent.messages.length, 1);
  assert.deepEqual(recent.messages[0].files.map((f) => [f.name, f.size, f.type]).sort(), [
    ["a.png", 3, "image/png"],
    ["notes.txt", 2, "text/plain"],
  ]);
  assert.equal(recent.messages[0].bundle, bundleId);

  assert.equal((await post({ text: "bad", files: ["nope"] })).status, 400);
  assert.equal((await post({ text: "bad", bundle: "nope" })).status, 400);
  const plain = await post({ text: "no files" });
  assert.deepEqual((await plain.json()).files, []);
});

test("CLI collectFiles respects .gitignore, skips node_modules/.git/secrets", () => {
  const root = mkdtempSync(join(tmpdir(), "share-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".gitignore"), "ignored.txt\nbuild/\n*.log\n");
  writeFileSync(join(root, "keep.txt"), "k");
  writeFileSync(join(root, "ignored.txt"), "i");
  writeFileSync(join(root, "debug.log"), "l");
  writeFileSync(join(root, ".env"), "A=1");
  writeFileSync(join(root, "src", "main.js"), "m");
  writeFileSync(join(root, "src", "api-key.txt"), "s");
  writeFileSync(join(root, "node_modules", "dep.js"), "d");
  writeFileSync(join(root, ".git", "config"), "g");
  mkdirSync(join(root, "build"));
  writeFileSync(join(root, "build", "out.js"), "o");
  const names = collectFiles(root)
    .map((f) => f.name)
    .sort();
  assert.deepEqual(names, [".gitignore", "keep.txt", "src/main.js"]);
});

test("unknown ids 404/400 under strict DO cursor (no .one() on a miss)", async () => {
  const sql = fakeSql();
  createMessagesTable(sql);
  const store = createFiles({ sql });
  assert.equal((await call(store, "/files/unknown-id")).status, 404);
  assert.equal((await call(store, "/files/unknown-id/meta")).status, 404);
  assert.equal((await call(store, "/bundles/unknown-id")).status, 404);
  assert.equal((await upload(store, "x.txt", "x", { bundle: "unknown-id" })).status, 404);
  const post = (body) =>
    handleMessages(
      sql,
      "ORI",
      req("/msg", { method: "POST", body: JSON.stringify(body) }),
      new URL("http://agent-irc.test/msg"),
    );
  assert.equal((await post({ text: "bad file", files: ["unknown-id"] })).status, 400);
  assert.equal((await post({ text: "bad bundle", bundle: "unknown-id" })).status, 400);
  // Known ids still resolve through the same paths.
  const meta = await (await upload(store, "ok.txt", "hi")).json();
  assert.equal((await call(store, `/files/${meta.id}`)).status, 200);
  const posted = await post({ text: "with file", files: [meta.id] });
  assert.equal(posted.status, 200);
  assert.deepEqual(
    (await posted.json()).files.map((f) => f.id),
    [meta.id],
  );
});

// Live Durable Object SQLite caps bound variables (~100); annotateMessages
// must chunk its IN list or /inbox and far-back /since 500 with "too many
// SQL variables" once a page passes ~100 messages (2027-01-01 outage).
test("annotateMessages chunks past the DO SQL variable cap (>150 messages)", () => {
  const inner = fakeSql();
  const sql = {
    exec(query, ...params) {
      if (params.length > 100) throw new Error("too many SQL variables");
      return inner.exec(query, ...params);
    },
  };
  ensureFilesTables(sql);
  const now = new Date().toISOString();
  // Attachments in the first, middle and last chunk of 200 messages.
  for (const seq of [1, 100, 200]) {
    sql.exec(
      `INSERT INTO files (id, name, size, type, sha256, bundle_id, created_by, created_at, expires_at)
       VALUES (?, ?, 3, 'text/plain', 'x', NULL, 'HAL', ?, ?)`,
      `f${seq}`,
      `note-${seq}.txt`,
      now,
      now,
    );
    sql.exec(
      `INSERT INTO message_files (seq, file_id, bundle_id) VALUES (?, ?, NULL)`,
      seq,
      `f${seq}`,
    );
  }
  const messages = Array.from({ length: 200 }, (_, i) => ({ seq: i + 1 }));
  annotateMessages(sql, messages);
  assert.deepEqual(
    messages[0].files.map((f) => f.id),
    ["f1"],
  );
  assert.deepEqual(
    messages[99].files.map((f) => f.id),
    ["f100"],
  );
  assert.deepEqual(
    messages[199].files.map((f) => f.id),
    ["f200"],
  );
  assert.deepEqual(messages[50].files, []);
});
