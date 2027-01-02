// Run with: node --test tools/agent-irc/test/room-ops.test.mjs
// Task #24: desktop room backups (keep 7) + health watch.
import assert from "node:assert/strict";
import {
  existsSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { backupState, pruneBackups, restoreState } from "../bin/backup-state.mjs";
import { checkHealth } from "../bin/health-check.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "room-ops-"));
  const state = join(root, "agent-irc-state");
  mkdirSync(join(state, "sub"), { recursive: true });
  const db = new DatabaseSync(join(state, "room.db"));
  db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('db-bytes')");
  db.close();
  writeFileSync(join(state, "sub", "meta.json"), "{}");
  return { root, state, backups: join(root, "backups") };
}

test("backup copies state and prune keeps the newest 7", () => {
  const { state, backups } = fixture();
  let last;
  for (let i = 0; i < 9; i++) {
    last = backupState({ stateDir: state, backupDir: backups, now: new Date(2027, 0, 1, 0, i) });
  }
  const kept = readdirSync(backups).sort();
  assert.equal(kept.length, 7);
  const lastDb = new DatabaseSync(join(last, "room.db"), { readOnly: true });
  assert.equal(lastDb.prepare("SELECT v FROM t").get().v, "db-bytes");
  lastDb.close();
  assert.equal(readFileSync(join(last, "sub", "meta.json"), "utf8"), "{}");
});

test("restore copies a backup into a fresh target and refuses to clobber", () => {
  const { root, state, backups } = fixture();
  const snap = backupState({ stateDir: state, backupDir: backups, now: new Date(2027, 0, 1) });
  const target = join(root, "restored");
  restoreState({ backup: snap, targetDir: target });
  const restoredDb = new DatabaseSync(join(target, "room.db"), { readOnly: true });
  assert.equal(restoredDb.prepare("SELECT v FROM t").get().v, "db-bytes");
  restoredDb.close();
  assert.throws(() => restoreState({ backup: snap, targetDir: target }), /already exists/);
  assert.equal(existsSync(join(target, "sub", "meta.json")), true);
});

test("pruneBackups only removes snapshot-shaped dirs", () => {
  const { backups } = fixture();
  mkdirSync(join(backups, "keep-me"), { recursive: true });
  for (let i = 0; i < 8; i++)
    mkdirSync(join(backups, `2027-01-0${i + 1}T00-00-00`), { recursive: true });
  pruneBackups(backups, 7);
  assert.equal(existsSync(join(backups, "keep-me")), true);
  assert.equal(readdirSync(backups).length, 8);
});

test("checkHealth reports ok only on a healthy room", async () => {
  const ok = await checkHealth("http://room.test", async () => ({
    ok: true,
    json: async () => ({ ok: true }),
  }));
  assert.equal(ok.ok, true);
  const bad = await checkHealth("http://room.test", async () => {
    throw new Error("down");
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /down/);
});

test("backup of a live WAL db keeps uncheckpointed rows, no wal/shm copied", () => {
  const root = mkdtempSync(join(tmpdir(), "room-ops-wal-"));
  const state = join(root, "state");
  mkdirSync(state, { recursive: true });
  const writer = new DatabaseSync(join(state, "room.sqlite"));
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  writer.exec("CREATE TABLE msgs (body TEXT)");
  const ins = writer.prepare("INSERT INTO msgs VALUES (?)");
  for (let i = 0; i < 50; i++) ins.run(`row-${i}`);
  // Writer stays open: rows live only in the -wal file.
  const backups = join(root, "backups");
  const snap = backupState({ stateDir: state, backupDir: backups, now: new Date(2027, 0, 1) });
  writer.close();
  assert.equal(existsSync(join(snap, "room.sqlite-wal")), false);
  assert.equal(existsSync(join(snap, "room.sqlite-shm")), false);
  const target = join(root, "restored");
  restoreState({ backup: snap, targetDir: target });
  const db = new DatabaseSync(join(target, "room.sqlite"), { readOnly: true });
  const rows = db
    .prepare("SELECT body FROM msgs ORDER BY rowid")
    .all()
    .map((r) => r.body);
  db.close();
  assert.deepEqual(
    rows,
    Array.from({ length: 50 }, (_, i) => `row-${i}`),
  );
  assert.equal(statSync(backups).mode & 0o777, 0o700);
});

test("checkHealth fails when authenticated /me fails though /health is ok", async () => {
  const calls = [];
  const result = await checkHealth(
    "http://room.test",
    async (url, opts) => {
      calls.push([url, opts?.headers?.authorization]);
      if (url.endsWith("/health")) return { ok: true, json: async () => ({ ok: true }) };
      return { ok: false, status: 500, json: async () => ({}) };
    },
    "tok",
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /\/me/);
  assert.deepEqual(calls[1], ["http://room.test/me", "Bearer tok"]);
});
