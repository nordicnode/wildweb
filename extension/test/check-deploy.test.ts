import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkDeployChecklist,
  checkExtensionEnv,
  checkMigrationFiles,
  checkPrivacyPolicy,
  checkWorkerSecrets,
  checkWranglerCrons,
  formatDeployCheck,
  parseDeployChecklist,
  parseEnvExampleKeys,
  parseScheduledCrons,
  parseServerEnvKeys,
  parseViteKeys,
  parseWranglerCrons,
  runDeployCheck,
} from "../../scripts/check-deploy.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function migrationFiles(numbers: readonly number[]): string[] {
  return numbers.map((n) => `${String(n).padStart(4, "0")}_migration.sql`);
}

describe("deploy check: migrations (ADR-0107)", () => {
  it("accepts 0001..max in order with only the known gaps", () => {
    const numbers = Array.from({ length: 20 }, (_, i) => i + 1).filter(
      (n) => n !== 8 && n !== 13 && n !== 15,
    );
    expect(checkMigrationFiles(migrationFiles(numbers))).toEqual([
      { level: "ok", message: "Migrations: 17 files in order (known gaps 0008, 0013, 0015)" },
    ]);
  });

  it("reports an unexpected gap, a duplicate, a bad name and an empty folder", () => {
    const numbers = Array.from({ length: 5 }, (_, i) => i + 1).filter((n) => n !== 3);
    expect(checkMigrationFiles(migrationFiles(numbers))).toContainEqual({
      level: "error",
      message: "Unexpected migration gap: missing 0003",
    });
    expect(checkMigrationFiles(["0001_a.sql", "0001_b.sql"])).toContainEqual({
      level: "error",
      message: "Duplicate migration number 0001: 0001_a.sql and 0001_b.sql",
    });
    expect(checkMigrationFiles(["0001_a.sql", "README.md"])).toContainEqual({
      level: "error",
      message: "Migration file name is not NNNN_name.sql: README.md",
    });
    expect(checkMigrationFiles(["0000_x.sql"])).toContainEqual({
      level: "error",
      message: "Migration number must start at 0001: 0000_x.sql",
    });
    expect(checkMigrationFiles([])).toEqual([
      { level: "error", message: "No migration files found in supabase/migrations" },
    ]);
  });
});

describe("deploy check: crew-wave deploy order", () => {
  const doc = [
    "# Deploy",
    "## Deploy order: crew wave migrations",
    "",
    "- `0040_site_sorting_stable_dens.sql` — stable dens",
    "- `0041_map_scale_tiles.sql` — map tiles",
    "- `0043_world_events.sql` — events",
    "",
    "## 0. Tools",
    "",
    "- `9999_not_a_migration.sql` — outside the section, ignored",
  ].join("\n");
  const files = [
    "0040_site_sorting_stable_dens.sql",
    "0041_map_scale_tiles.sql",
    "0043_world_events.sql",
  ];

  it("parses the list inside the section only and accepts a complete ordered list", () => {
    expect(parseDeployChecklist(doc)).toEqual([
      "0040_site_sorting_stable_dens.sql",
      "0041_map_scale_tiles.sql",
      "0043_world_events.sql",
    ]);
    expect(checkDeployChecklist(files, doc)).toEqual([
      {
        level: "ok",
        message:
          "Deploy order: 3 crew-wave migrations after 0030 listed in docs/DEPLOY.md in file-name order",
      },
    ]);
  });

  it("reports a missing migration, an unknown file, wrong order and a missing section", () => {
    const short = doc.replace("- `0043_world_events.sql` — events\n", "");
    expect(checkDeployChecklist(files, short)).toContainEqual({
      level: "error",
      message:
        "Migration missing from docs/DEPLOY.md crew-wave deploy order: 0043_world_events.sql",
    });
    const extra = doc.replace(
      "- `0043_world_events.sql` — events",
      "- `0043_world_events.sql` — events\n- `0049_not_real.sql` — nope",
    );
    expect(checkDeployChecklist(files, extra)).toContainEqual({
      level: "error",
      message: "docs/DEPLOY.md crew-wave deploy order names a missing migration: 0049_not_real.sql",
    });
    const swapped = doc
      .replace(
        "- `0040_site_sorting_stable_dens.sql` — stable dens",
        "- `0041_map_scale_tiles.sql` — map tiles",
      )
      .replace(
        "- `0041_map_scale_tiles.sql` — map tiles\n- `0043_world_events.sql` — events",
        "- `0043_world_events.sql` — events\n- `0040_site_sorting_stable_dens.sql` — stable dens",
      );
    expect(checkDeployChecklist(files, swapped)).toContainEqual({
      level: "error",
      message: "docs/DEPLOY.md crew-wave deploy order is not in file-name order",
    });
    expect(checkDeployChecklist(files, "# Deploy\n")).toEqual([
      { level: "error", message: "No crew-wave deploy order section in docs/DEPLOY.md" },
    ]);
  });

  it("ignores migrations at or below the live baseline", () => {
    expect(
      checkDeployChecklist(
        ["0030_den_snapshot_cap.sql", "0040_site_sorting_stable_dens.sql"],
        "## Deploy order: crew wave migrations\n- `0040_site_sorting_stable_dens.sql` — x\n",
      ),
    ).toEqual([
      {
        level: "ok",
        message:
          "Deploy order: 1 crew-wave migrations after 0030 listed in docs/DEPLOY.md in file-name order",
      },
    ]);
  });
});

describe("deploy check: wrangler crons (ADR-0107)", () => {
  const scheduled = [
    "export const CRON_SCHEDULES = {",
    '  energy: "*/20 * * * *",',
    '  decay: "0 * * * *",',
    "} as const;",
  ].join("\n");
  const wrangler = ["[triggers]", "crons = [", '  "*/20 * * * *",', '  "0 * * * *",', "]", ""].join(
    "\n",
  );

  it("parses both sides and accepts matching schedules", () => {
    expect(parseScheduledCrons(scheduled)).toEqual(["*/20 * * * *", "0 * * * *"]);
    expect(parseWranglerCrons(wrangler)).toEqual(["*/20 * * * *", "0 * * * *"]);
    expect(checkWranglerCrons(wrangler, scheduled)).toEqual([
      {
        level: "ok",
        message: "Crons: server/wrangler.toml has all 2 schedules from server/src/scheduled.ts",
      },
    ]);
  });

  it("reports a missing cron, a duplicate, an extra cron and a missing array", () => {
    const missing = wrangler.replace('  "0 * * * *",\n', "");
    expect(checkWranglerCrons(missing, scheduled)).toContainEqual({
      level: "error",
      message: "Cron missing from server/wrangler.toml: 0 * * * *",
    });
    const duplicate = wrangler.replace('"0 * * * *"', '"*/20 * * * *"');
    expect(checkWranglerCrons(duplicate, scheduled)).toContainEqual({
      level: "error",
      message: "Duplicate cron in server/wrangler.toml: */20 * * * *",
    });
    const extra = wrangler.replace('"0 * * * *",', '"0 * * * *",\n  "*/5 * * * *",');
    expect(checkWranglerCrons(extra, scheduled)).toContainEqual({
      level: "warn",
      message: "Cron in server/wrangler.toml is not scheduled by the Worker: */5 * * * *",
    });
    expect(parseWranglerCrons("[triggers]\n")).toBeNull();
    expect(checkWranglerCrons("[triggers]\n", scheduled)).toContainEqual({
      level: "error",
      message: "No crons array found in server/wrangler.toml",
    });
    expect(checkWranglerCrons(wrangler, "export const OTHER = {};")).toContainEqual({
      level: "error",
      message: "No CRON_SCHEDULES found in server/src/scheduled.ts",
    });
  });
});

describe("deploy check: Worker secrets (ADR-0107)", () => {
  const config = [
    "export interface ServerEnv {",
    "  /** doc comment */",
    "  SUPABASE_URL?: string;",
    "  WILDS_SECRET_PEPPER?: string;",
    "}",
  ].join("\n");
  const deployDoc = "| `SUPABASE_URL` | yes |\n| `WILDS_SECRET_PEPPER` | yes |\n";

  it("parses ServerEnv names and accepts a guide that lists them all", () => {
    expect(parseServerEnvKeys(config)).toEqual(["SUPABASE_URL", "WILDS_SECRET_PEPPER"]);
    expect(checkWorkerSecrets(config, deployDoc)).toEqual([
      {
        level: "ok",
        message: "Worker secrets: 2 names in server/src/config.ts, all listed in docs/DEPLOY.md",
      },
    ]);
  });

  it("reports a secret missing from docs/DEPLOY.md and an unparsable interface", () => {
    expect(checkWorkerSecrets(config, "| `SUPABASE_URL` | yes |\n")).toContainEqual({
      level: "error",
      message: "Worker secret missing from docs/DEPLOY.md: WILDS_SECRET_PEPPER",
    });
    expect(checkWorkerSecrets("export interface ServerEnv {}", deployDoc)).toEqual([
      { level: "error", message: "No ServerEnv fields found in server/src/config.ts" },
    ]);
  });
});

describe("deploy check: extension env example (ADR-0107)", () => {
  const config = "source.VITE_SUPABASE_URL; source.VITE_API_URL;";
  const example = "VITE_API_URL=\nVITE_SUPABASE_URL=\nWILDWEB_CHROME_EXTENSION_KEY=\n";

  it("parses VITE_* names and dotenv keys and accepts a complete example", () => {
    expect(parseViteKeys(config)).toEqual(["VITE_API_URL", "VITE_SUPABASE_URL"]);
    expect(parseEnvExampleKeys(example)).toEqual([
      "VITE_API_URL",
      "VITE_SUPABASE_URL",
      "WILDWEB_CHROME_EXTENSION_KEY",
    ]);
    expect(checkExtensionEnv(config, example)).toEqual([
      {
        level: "ok",
        message:
          "Extension env: 2 VITE_* values in extension/src/config.ts, all in .env.production.example",
      },
    ]);
  });

  it("reports a missing VITE_* key, a stale VITE_* key and an unreadable config", () => {
    expect(checkExtensionEnv(config, "VITE_API_URL=\n")).toContainEqual({
      level: "error",
      message: "Extension env missing from .env.production.example: VITE_SUPABASE_URL",
    });
    expect(checkExtensionEnv(config, `${example}VITE_OLD_KEY=\n`)).toContainEqual({
      level: "warn",
      message: "VITE_* in .env.production.example not read by the extension: VITE_OLD_KEY",
    });
    expect(checkExtensionEnv("no keys here", example)).toEqual([
      { level: "error", message: "No VITE_* keys found in extension/src/config.ts" },
    ]);
  });
});

describe("deploy check: privacy policy (ADR-0107)", () => {
  it("warns when PRIVACY_POLICY_URL is empty, passes when set, errors when missing", () => {
    const empty = checkPrivacyPolicy('const PRIVACY_POLICY_URL = "";\n');
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({ level: "warn" });
    expect(empty[0]?.message).toContain("PRIVACY_POLICY_URL is empty");
    expect(
      checkPrivacyPolicy('const PRIVACY_POLICY_URL = "https://example.com/privacy";\n'),
    ).toEqual([
      {
        level: "ok",
        message: "Privacy policy: PRIVACY_POLICY_URL is set in extension/src/panel/settings.ts",
      },
    ]);
    expect(checkPrivacyPolicy("const OTHER = 1;\n")).toEqual([
      {
        level: "error",
        message: "PRIVACY_POLICY_URL constant not found in extension/src/panel/settings.ts",
      },
    ]);
  });
});

describe("deploy check: full run (ADR-0107)", () => {
  it("passes on the real repository with only the empty privacy-policy warning", () => {
    const result = runDeployCheck({ root: repoRoot });
    expect(result.items.filter((item) => item.level === "error")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.errors).toBe(0);
    expect(result.warnings).toBe(1);
    expect(result.items.some((item) => item.message.includes("PRIVACY_POLICY_URL is empty"))).toBe(
      true,
    );
    const text = formatDeployCheck(result);
    expect(text).toContain("Wildweb deploy check");
    expect(text).toContain("[ok] Migrations:");
    expect(text).toContain("[warn] PRIVACY_POLICY_URL is empty");
    expect(text).toContain("Result: 0 errors, 1 warning");
  });

  it("fails cleanly when the checkout is missing", () => {
    const result = runDeployCheck({ root: path.join(tmpdir(), "wildweb-deploy-check-missing") });
    expect(result.ok).toBe(false);
    expect(result.items).toContainEqual({
      level: "error",
      message: "Missing file: server/wrangler.toml",
    });
    expect(formatDeployCheck(result)).toContain("fix the errors above before deploying");
  });

  it("runs through node as `pnpm deploy:check` does", () => {
    const output = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts", "check-deploy.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
      },
    );
    expect(output).toContain("[ok] Crons:");
    expect(output).toContain("[ok] Worker secrets:");
    expect(output).toContain("[ok] Extension env:");
    expect(output).toContain("Result: 0 errors, 1 warning");
  });
});
