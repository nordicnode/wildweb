// Run with: node --test tools/agent-irc/test/room-ops.test.mjs
// Task #24: desktop room backups (keep 7) + health watch.
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { backupState, restoreState, pruneBackups } from "../bin/backup-state.mjs";
import { checkHealth } from "../bin/health-check.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "room-ops-"));
  const state = join(root, "agent-irc-state");
  mkdirSync(join(state, "sub"), { recursive: true });
  writeFileSync(join(state, "room.db"), "db-bytes");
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
  assert.equal(readFileSync(join(last, "room.db"), "utf8"), "db-bytes");
  assert.equal(readFileSync(join(last, "sub", "meta.json"), "utf8"), "{}");
});

test("restore copies a backup into a fresh target and refuses to clobber", () => {
  const { root, state, backups } = fixture();
  const snap = backupState({ stateDir: state, backupDir: backups, now: new Date(2027, 0, 1) });
  const target = join(root, "restored");
  restoreState({ backup: snap, targetDir: target });
  assert.equal(readFileSync(join(target, "room.db"), "utf8"), "db-bytes");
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
