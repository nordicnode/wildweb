#!/usr/bin/env node
// Desktop room state backup/restore (task #24, drill task #56).
//   node bin/backup-state.mjs backup   [stateDir] [backupDir]
//   node bin/backup-state.mjs restore  <backup> <targetDir>
// Defaults: state ~/agent-irc-state, backups ~/agent-irc-backups.
// Keeps the newest 7 snapshots. Never prints hosts or tokens.
// SQLite files are snapshotted with VACUUM INTO (consistent even
// while the room is writing; -wal/-shm are never copied), other
// files copied as-is. Treat backups like the state itself.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const KEEP_BACKUPS = 7;
const SNAPSHOT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/;

export function snapshotName(now = new Date()) {
  return now.toISOString().slice(0, 19).replaceAll(":", "-");
}

export function pruneBackups(backupDir, keep = KEEP_BACKUPS) {
  if (!existsSync(backupDir)) return [];
  const snaps = readdirSync(backupDir)
    .filter((name) => SNAPSHOT_RE.test(name))
    .sort();
  const excess = snaps.slice(0, Math.max(0, snaps.length - keep));
  for (const name of excess) rmSync(join(backupDir, name), { recursive: true, force: true });
  return excess;
}

const DB_RE = /\.(sqlite3?|db)$/i;

function copyState(src, dest) {
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (/-wal$|-shm$/i.test(entry.name)) continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) copyState(from, to);
    else if (DB_RE.test(entry.name)) {
      const db = new DatabaseSync(from, { readOnly: true });
      try {
        db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`);
      } finally {
        db.close();
      }
    } else cpSync(from, to);
  }
}

export function backupState({ stateDir, backupDir, now = new Date(), keep = KEEP_BACKUPS }) {
  if (!existsSync(stateDir)) throw new Error(`state dir not found: ${stateDir}`);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const dest = join(backupDir, snapshotName(now));
  if (existsSync(dest)) throw new Error(`snapshot already exists: ${dest}`);
  copyState(stateDir, dest);
  pruneBackups(backupDir, keep);
  return dest;
}

export function restoreState({ backup, targetDir }) {
  if (!existsSync(backup)) throw new Error(`backup not found: ${backup}`);
  if (existsSync(targetDir)) throw new Error(`target already exists: ${targetDir}`);
  cpSync(backup, targetDir, { recursive: true });
  return targetDir;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === "backup") {
      const dest = backupState({
        stateDir: a || join(homedir(), "agent-irc-state"),
        backupDir: b || join(homedir(), "agent-irc-backups"),
      });
      console.log(`backup ok: ${dest}`);
    } else if (cmd === "restore" && a && b) {
      console.log(`restore ok: ${restoreState({ backup: a, targetDir: b })}`);
    } else {
      console.error(
        "usage: backup-state.mjs backup [stateDir] [backupDir] | restore <backup> <targetDir>",
      );
      process.exit(2);
    }
  } catch (e) {
    console.error(`backup-state failed: ${e.message}`);
    process.exit(1);
  }
}
