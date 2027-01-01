// Read-only deploy runbook for the alpha (Backlog B-39): prints the ordered
// migrations still to apply and every env value the deploy needs. No network,
// no secrets, no writes — just the repo's own files.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseServerEnvKeys, parseViteKeys, REPO_ROOT } from "./check-deploy.ts";

/** The live database already has migrations 0001..0030 applied (Hark, 2026-12-31). */
export const RUNBOOK_BASELINE = 30;

export interface RunbookMigration {
  file: string;
  summary: string;
}

export interface DeployRunbook {
  migrations: RunbookMigration[];
  workerSecrets: string[];
  extensionEnv: string[];
}

/** The first SQL comment line of a migration, as a one-line summary. */
export function migrationSummary(sql: string): string {
  const line = sql.split("\n").find((l) => l.trim().startsWith("--"));
  if (!line) {
    return "";
  }
  return line
    .trim()
    .replace(/^--\s*/, "")
    .replace(/\.$/, "")
    .trim();
}

/** Order the migrations after the live baseline, with each file's own summary. */
export function runbookMigrations(
  files: readonly string[],
  sqlFor: (file: string) => string,
): RunbookMigration[] {
  return files
    .filter((f) => /^(\d{4})_[a-z0-9_]+\.sql$/.test(f) && Number(f.slice(0, 4)) > RUNBOOK_BASELINE)
    .sort()
    .map((file) => ({ file, summary: migrationSummary(sqlFor(file)) }));
}

/** Everything a deploy needs, from the repo's own config sources. */
export function buildDeployRunbook(input: {
  migrationFiles: readonly string[];
  sqlFor: (file: string) => string;
  serverConfig: string;
  extensionConfig: string;
}): DeployRunbook {
  return {
    migrations: runbookMigrations(input.migrationFiles, input.sqlFor),
    workerSecrets: parseServerEnvKeys(input.serverConfig),
    extensionEnv: parseViteKeys(input.extensionConfig),
  };
}

export function formatDeployRunbook(runbook: DeployRunbook): string {
  const lines = ["Wildweb alpha deploy runbook (read-only, no network or secrets)", ""];
  lines.push(
    `Migrations to apply in this order (the live database already has 0001-${String(RUNBOOK_BASELINE).padStart(4, "0")}):`,
  );
  if (runbook.migrations.length === 0) {
    lines.push("  (none)");
  }
  for (const m of runbook.migrations) {
    lines.push(m.summary ? `  ${m.file} — ${m.summary}` : `  ${m.file}`);
  }
  lines.push("");
  lines.push(
    `Worker secrets to set in Cloudflare (server/src/config.ts): ${runbook.workerSecrets.length}`,
  );
  for (const name of runbook.workerSecrets) {
    lines.push(`  ${name}`);
  }
  lines.push("");
  lines.push(`Extension build env (.env.production): ${runbook.extensionEnv.length}`);
  for (const name of runbook.extensionEnv) {
    lines.push(`  ${name}`);
  }
  lines.push("");
  lines.push("Apply the migrations in order before deploying the Worker that matches main.");
  return lines.join("\n");
}

export function readRepoRunbook(root: string = REPO_ROOT): DeployRunbook {
  const migrationDir = path.join(root, "supabase/migrations");
  const files = readdirSync(migrationDir);
  const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");
  return buildDeployRunbook({
    migrationFiles: files,
    sqlFor: (file) => readFileSync(path.join(migrationDir, file), "utf8"),
    serverConfig: read("server/src/config.ts"),
    extensionConfig: read("extension/src/config.ts"),
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  console.log(formatDeployRunbook(readRepoRunbook()));
}
