// Local, read-only preflight for the alpha deploy (ADR-0107): no network, no
// secrets, no writes. Checks that the repo agrees with itself before Mikey
// follows docs/DEPLOY.md:
//   - supabase/migrations are in order with only the known gaps (0008, 0013, 0015 and
//     the reserved site sorting block 0031-0039; site sorting uses 0040, ADR-0135;
//     map scale uses 0041, ADR-0132; real-world events use 0043, ADR-0122;
//     crew blocks 0044-0055; onboarding O4 uses 0061, ADR-0128)
//   - every migration after 0030 appears in docs/DEPLOY.md's crew-wave deploy order,
//     in file-name order (the ordered checklist Hark applies live)
//   - server/wrangler.toml schedules every cron the Worker expects (server/src/scheduled.ts)
//   - every Worker env name in server/src/config.ts is listed in docs/DEPLOY.md
//   - .env.production.example lists every VITE_* the extension reads (extension/src/config.ts)
//   - warns when PRIVACY_POLICY_URL in extension/src/panel/settings.ts is empty
//
// Usage: pnpm deploy:check
// Runs with Node 24+'s built-in TypeScript type stripping (no build step, no dependencies).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Migration numbers that were deliberately never used. */
export const KNOWN_MIGRATION_GAPS: readonly number[] = [
  8, 13, 15,
  // Reserved for the site sorting block; ADR-0135 uses 0040 (Hark's reservation).
  // Map scale uses 0041 (ADR-0132); 0042 stays reserved for map scale MS3 (ADR-0133).
  // Real-world events use 0043 (ADR-0122).
  31, 32, 33, 34, 35, 36, 37, 38, 39, 42,
  // Crew migration blocks land one crew at a time: a number in 44-81 is a
  // gap until its crew's PR lands on main. Quests 2.0 uses 0082 (ADR-0255).
  44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67,
  68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81,
  // The titles ledger (ADR-0260) uses 0084, so 83 stays a gap.
  83,
  // Living-villages C7 uses 0127/0128; 0086-0126 are the in-flight block in
  // docs/DEPLOY.md (unmerged branches), gaps until each lands.
  86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107,
  108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126,
  // 0129-0131 are #266's market migrations, not on main yet (0136
  // unassigned); 0135 festivals landed with #262. Remove each as its PR lands.
  // Hark numbering ruling: 0140 VEX, 0142 JOLT are claimed by other crews
  // (0141 den stories landed with #311); world boss v1 uses 0143 (ADR-0573).
  129, 130, 131, 136, 140, 142,
  // 0144-0147, 0149, 0150 and 0155 are claimed by in-flight branches
  // (0144 #266, 0145-0147 #266, 0149 VEX #322, 0150 VEX #330, 0155 FERN
  // #162 reserved); 0148 revoke-create landed with #319 (ADR-0584),
  // account deletion/export uses 0151 (ADR-0585, landed #334), display
  // names use 0152 (ADR-0586, landed #336), the boss chest rebalance uses
  // 0153 (ADR-0704, task #164), scroll sources use 0154 (ADR-0705, task
  // #165, landed #341), 0156 season victor points land with #344
  // (ADR-0587, this branch), the Training Weights refund uses 0157
  // (ADR-0703, task #161, HAL seq 904), guard-returns-guards uses 0158
  // (ADR-0713, HAL-assigned), and the Titan squad lock uses 0159
  // (ADR-0707, landed #354). Remove each gap as its PR lands.
  144, 145, 146, 147, 149, 150, 155,
];

export type CheckLevel = "ok" | "warn" | "error";

export interface CheckItem {
  level: CheckLevel;
  message: string;
}

export interface DeployCheckResult {
  items: CheckItem[];
  errors: number;
  warnings: number;
  ok: boolean;
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

/** Migration files must be numbered 0001..max with only the known gaps. */
export function checkMigrationFiles(files: readonly string[]): CheckItem[] {
  const items: CheckItem[] = [];
  if (files.length === 0) {
    return [{ level: "error", message: "No migration files found in supabase/migrations" }];
  }
  const seen = new Map<number, string>();
  for (const file of files) {
    const match = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!match) {
      items.push({
        level: "error",
        message: `Migration file name is not NNNN_name.sql: ${file}`,
      });
      continue;
    }
    const number = Number(match[1]);
    if (number < 1) {
      items.push({
        level: "error",
        message: `Migration number must start at 0001: ${file}`,
      });
      continue;
    }
    const prior = seen.get(number);
    if (prior) {
      items.push({
        level: "error",
        message: `Duplicate migration number ${match[1]}: ${prior} and ${file}`,
      });
      continue;
    }
    seen.set(number, file);
  }
  if (items.length > 0) {
    return items;
  }
  const numbers = [...seen.keys()].sort((a, b) => a - b);
  const max = numbers.at(-1) ?? 0;
  const gaps: number[] = [];
  for (let n = 1; n <= max; n++) {
    if (seen.has(n)) {
      continue;
    }
    if (KNOWN_MIGRATION_GAPS.includes(n)) {
      gaps.push(n);
    } else {
      items.push({
        level: "error",
        message: `Unexpected migration gap: missing ${pad4(n)}`,
      });
    }
  }
  if (items.length === 0) {
    const known = gaps.length > 0 ? `known gaps ${gaps.map((n) => pad4(n)).join(", ")}` : "no gaps";
    items.push({
      level: "ok",
      message: `Migrations: ${numbers.length} files in order (${known})`,
    });
  }
  return items;
}

/** The crons array from server/wrangler.toml, or null when there is none. */
export function parseWranglerCrons(toml: string): string[] | null {
  const match = /(?:^|\n)\s*crons\s*=\s*\[([\s\S]*?)\]/.exec(toml);
  if (!match) {
    return null;
  }
  return [...(match[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1] as string);
}

/** The schedule strings in CRON_SCHEDULES from server/src/scheduled.ts. */
export function parseScheduledCrons(source: string): string[] {
  const match = /CRON_SCHEDULES\s*=\s*\{([\s\S]*?)\}/.exec(source);
  if (!match) {
    return [];
  }
  return [...(match[1] ?? "").matchAll(/:\s*["']([^"']+)["']/g)].map((m) => m[1] as string);
}

/** server/wrangler.toml must schedule every cron the Worker dispatches. */
export function checkWranglerCrons(wranglerToml: string, scheduledSource: string): CheckItem[] {
  const items: CheckItem[] = [];
  const expected = parseScheduledCrons(scheduledSource);
  if (expected.length === 0) {
    items.push({
      level: "error",
      message: "No CRON_SCHEDULES found in server/src/scheduled.ts",
    });
  }
  const configured = parseWranglerCrons(wranglerToml);
  if (configured === null) {
    items.push({ level: "error", message: "No crons array found in server/wrangler.toml" });
  }
  if (expected.length === 0 || configured === null) {
    return items;
  }
  const seen = new Set<string>();
  for (const cron of configured) {
    if (seen.has(cron)) {
      items.push({
        level: "error",
        message: `Duplicate cron in server/wrangler.toml: ${cron}`,
      });
    }
    seen.add(cron);
  }
  for (const cron of expected) {
    if (!seen.has(cron)) {
      items.push({
        level: "error",
        message: `Cron missing from server/wrangler.toml: ${cron}`,
      });
    }
  }
  for (const cron of seen) {
    if (!expected.includes(cron)) {
      items.push({
        level: "warn",
        message: `Cron in server/wrangler.toml is not scheduled by the Worker: ${cron}`,
      });
    }
  }
  if (!items.some((item) => item.level === "error")) {
    items.push({
      level: "ok",
      message: `Crons: server/wrangler.toml has all ${expected.length} schedules from server/src/scheduled.ts`,
    });
  }
  return items;
}

/** Worker env/secret names declared in the ServerEnv interface. */
export function parseServerEnvKeys(configSource: string): string[] {
  const block = /export interface ServerEnv \{([\s\S]*?)\n\}/.exec(configSource)?.[1] ?? "";
  return [...block.matchAll(/^ {2}([A-Z][A-Z0-9_]*)\??:/gm)].map((m) => m[1] as string);
}

/** Every Worker env/secret name in server/src/config.ts must be in docs/DEPLOY.md. */
export function checkWorkerSecrets(configSource: string, deployDoc: string): CheckItem[] {
  const items: CheckItem[] = [];
  const keys = parseServerEnvKeys(configSource);
  if (keys.length === 0) {
    return [{ level: "error", message: "No ServerEnv fields found in server/src/config.ts" }];
  }
  for (const key of keys) {
    if (!new RegExp(`\\b${key}\\b`).test(deployDoc)) {
      items.push({
        level: "error",
        message: `Worker secret missing from docs/DEPLOY.md: ${key}`,
      });
    }
  }
  if (items.length === 0) {
    items.push({
      level: "ok",
      message: `Worker secrets: ${keys.length} names in server/src/config.ts, all listed in docs/DEPLOY.md`,
    });
  }
  return items;
}

/** VITE_* names the extension reads (extension/src/config.ts). */
export function parseViteKeys(configSource: string): string[] {
  return [...new Set(configSource.match(/\bVITE_[A-Z0-9_]+\b/g) ?? [])].sort();
}

/** Keys assigned in a dotenv example (KEY= lines). */
export function parseEnvExampleKeys(example: string): string[] {
  return [...example.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)].map(
    (m) => m[1] as string,
  );
}

/** .env.production.example must list every VITE_* the extension reads. */
export function checkExtensionEnv(configSource: string, envExample: string): CheckItem[] {
  const items: CheckItem[] = [];
  const expected = parseViteKeys(configSource);
  if (expected.length === 0) {
    return [{ level: "error", message: "No VITE_* keys found in extension/src/config.ts" }];
  }
  const listed = new Set(parseEnvExampleKeys(envExample));
  for (const key of expected) {
    if (!listed.has(key)) {
      items.push({
        level: "error",
        message: `Extension env missing from .env.production.example: ${key}`,
      });
    }
  }
  for (const key of listed) {
    if (key.startsWith("VITE_") && !expected.includes(key)) {
      items.push({
        level: "warn",
        message: `VITE_* in .env.production.example not read by the extension: ${key}`,
      });
    }
  }
  if (!items.some((item) => item.level === "error")) {
    items.push({
      level: "ok",
      message: `Extension env: ${expected.length} VITE_* values in extension/src/config.ts, all in .env.production.example`,
    });
  }
  return items;
}

/** Warn when PRIVACY_POLICY_URL is empty (Mikey sets the hosted URL later). */
export function checkPrivacyPolicy(sidepanelSource: string): CheckItem[] {
  const match = /const\s+PRIVACY_POLICY_URL\s*=\s*(?:"([^"]*)"|'([^']*)')\s*;/.exec(
    sidepanelSource,
  );
  if (!match) {
    return [
      {
        level: "error",
        message: "PRIVACY_POLICY_URL constant not found in extension/src/panel/settings.ts",
      },
    ];
  }
  const url = (match[1] ?? match[2] ?? "").trim();
  if (url.length === 0) {
    return [
      {
        level: "warn",
        message:
          "PRIVACY_POLICY_URL is empty in extension/src/panel/settings.ts: the About panel hides the privacy policy link until a hosted URL is set (do not set it here)",
      },
    ];
  }
  return [
    {
      level: "ok",
      message: "Privacy policy: PRIVACY_POLICY_URL is set in extension/src/panel/settings.ts",
    },
  ];
}

/** The last migration already applied to the live Supabase project before the crew wave. */
export const LIVE_MIGRATION_BASELINE = 30;

/** Migrations named in the ordered "Deploy order: crew wave migrations" list of DEPLOY.md. */
export function parseDeployChecklist(deployDoc: string): string[] {
  const heading = /^## Deploy order: crew wave migrations\s*$/m.exec(deployDoc);
  if (!heading || heading.index === undefined) {
    return [];
  }
  const rest = deployDoc.slice(heading.index + heading[0].length);
  const next = /^## /m.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;
  return [...section.matchAll(/^- `(\d{4}_[a-z0-9_]+\.sql)`/gm)].map((m) => m[1] as string);
}

/**
 * Every migration on main after the live baseline must be listed in DEPLOY.md's
 * crew-wave deploy order, in file-name order, and no listed file may be unknown.
 */
export function checkDeployChecklist(files: readonly string[], deployDoc: string): CheckItem[] {
  const items: CheckItem[] = [];
  const migrationFiles = files.filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f));
  const expected = migrationFiles
    .filter((f) => Number(f.slice(0, 4)) > LIVE_MIGRATION_BASELINE)
    .sort();
  const listed = parseDeployChecklist(deployDoc);
  if (!/^## Deploy order: crew wave migrations\s*$/m.test(deployDoc)) {
    items.push({
      level: "error",
      message: "No crew-wave deploy order section in docs/DEPLOY.md",
    });
    return items;
  }
  for (const file of expected) {
    if (!listed.includes(file)) {
      items.push({
        level: "error",
        message: `Migration missing from docs/DEPLOY.md crew-wave deploy order: ${file}`,
      });
    }
  }
  for (const file of listed) {
    if (!migrationFiles.includes(file)) {
      items.push({
        level: "error",
        message: `docs/DEPLOY.md crew-wave deploy order names a missing migration: ${file}`,
      });
    }
  }
  const expectedOrder = expected.filter((f) => listed.includes(f));
  const listedOrder = listed.filter((f) => migrationFiles.includes(f));
  if (
    expectedOrder.length === listedOrder.length &&
    expectedOrder.join("|") !== listedOrder.join("|")
  ) {
    items.push({
      level: "error",
      message: "docs/DEPLOY.md crew-wave deploy order is not in file-name order",
    });
  }
  if (items.length === 0) {
    items.push({
      level: "ok",
      message: `Deploy order: ${listed.length} crew-wave migrations after 0030 listed in docs/DEPLOY.md in file-name order`,
    });
  }
  return items;
}

export interface DeployCheckOptions {
  root?: string;
}

export function runDeployCheck(options: DeployCheckOptions = {}): DeployCheckResult {
  const root = options.root ?? REPO_ROOT;
  const items: CheckItem[] = [];
  const read = (rel: string): string | null => {
    try {
      return readFileSync(path.join(root, rel), "utf8");
    } catch {
      return null;
    }
  };
  const missing = (rel: string): CheckItem => ({
    level: "error",
    message: `Missing file: ${rel}`,
  });

  let migrationFiles: string[] = [];
  try {
    migrationFiles = readdirSync(path.join(root, "supabase/migrations"));
    items.push(...checkMigrationFiles(migrationFiles));
  } catch {
    items.push(missing("supabase/migrations"));
  }

  const wrangler = read("server/wrangler.toml");
  const scheduled = read("server/src/scheduled.ts");
  if (wrangler === null) {
    items.push(missing("server/wrangler.toml"));
  }
  if (scheduled === null) {
    items.push(missing("server/src/scheduled.ts"));
  }
  if (wrangler !== null && scheduled !== null) {
    items.push(...checkWranglerCrons(wrangler, scheduled));
  }

  const serverConfig = read("server/src/config.ts");
  const deployDoc = read("docs/DEPLOY.md");
  if (serverConfig === null) {
    items.push(missing("server/src/config.ts"));
  }
  if (deployDoc === null) {
    items.push(missing("docs/DEPLOY.md"));
  }
  if (serverConfig !== null && deployDoc !== null) {
    items.push(...checkWorkerSecrets(serverConfig, deployDoc));
  }
  if (deployDoc !== null) {
    items.push(...checkDeployChecklist(migrationFiles, deployDoc));
  }

  const extensionConfig = read("extension/src/config.ts");
  const envExample = read(".env.production.example");
  if (extensionConfig === null) {
    items.push(missing("extension/src/config.ts"));
  }
  if (envExample === null) {
    items.push(missing(".env.production.example"));
  }
  if (extensionConfig !== null && envExample !== null) {
    items.push(...checkExtensionEnv(extensionConfig, envExample));
  }

  const sidepanel = read("extension/src/panel/settings.ts");
  if (sidepanel === null) {
    items.push(missing("extension/src/panel/settings.ts"));
  } else {
    items.push(...checkPrivacyPolicy(sidepanel));
  }

  const errors = items.filter((item) => item.level === "error").length;
  const warnings = items.filter((item) => item.level === "warn").length;
  return { items, errors, warnings, ok: errors === 0 };
}

export function formatDeployCheck(result: DeployCheckResult): string {
  const marks: Record<CheckLevel, string> = { ok: "[ok]", warn: "[warn]", error: "[error]" };
  const lines = ["Wildweb deploy check (read-only, no network or secrets)"];
  for (const item of result.items) {
    lines.push(`  ${marks[item.level]} ${item.message}`);
  }
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  lines.push(
    `Result: ${plural(result.errors, "error")}, ${plural(result.warnings, "warning")}${result.ok ? "" : " — fix the errors above before deploying"}`,
  );
  return lines.join("\n");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const result = runDeployCheck();
  console.log(formatDeployCheck(result));
  if (!result.ok) {
    process.exitCode = 1;
  }
}
