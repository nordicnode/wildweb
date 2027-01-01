import { describe, expect, it } from "vitest";
import {
  buildDeployRunbook,
  formatDeployRunbook,
  migrationSummary,
  RUNBOOK_BASELINE,
  readRepoRunbook,
  runbookMigrations,
} from "../../scripts/deploy-runbook.ts";

describe("deploy runbook (Backlog B-39)", () => {
  const sql: Record<string, string> = {
    "0030_den_snapshot_cap.sql": "-- den snapshot cap (ADR-0100).\n",
    "0043_world_events.sql": "-- Real-world events (ADR-0122).\n",
    "0040_site_sorting_stable_dens.sql": "-- Site sorting v2 (ADR-0135).\n",
    "0069_fair_knockouts.sql": "-- Fair knockouts (ADR-0142).\n",
  };

  it("summarises a migration from its first comment line", () => {
    expect(migrationSummary(sql["0043_world_events.sql"] as string)).toBe(
      "Real-world events (ADR-0122)",
    );
    expect(migrationSummary("--\nCREATE TABLE x(id int);\n")).toBe("");
    expect(migrationSummary("SELECT 1;\n")).toBe("");
  });

  it("orders migrations after the baseline only, by file name", () => {
    const migrations = runbookMigrations(
      [
        "0069_fair_knockouts.sql",
        "0040_site_sorting_stable_dens.sql",
        "0030_den_snapshot_cap.sql",
        "0043_world_events.sql",
        "README.md",
      ],
      (file) => sql[file] ?? "",
    );
    expect(migrations.map((m) => m.file)).toEqual([
      "0040_site_sorting_stable_dens.sql",
      "0043_world_events.sql",
      "0069_fair_knockouts.sql",
    ]);
    expect(migrations[1]?.summary).toBe("Real-world events (ADR-0122)");
    expect(RUNBOOK_BASELINE).toBe(30);
  });

  it("prints ordered migrations and the env needs from the config sources", () => {
    const serverConfig = [
      "export interface ServerEnv {",
      "  SUPABASE_URL: string;",
      "  TURNSTILE_SECRET_KEY: string;",
      "}",
    ].join("\n");
    const extensionConfig = [
      'export const API_URL = import.meta.env.VITE_API_URL ?? "";',
      'export const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY ?? "";',
    ].join("\n");
    const runbook = buildDeployRunbook({
      migrationFiles: ["0043_world_events.sql", "0040_site_sorting_stable_dens.sql"],
      sqlFor: (file) => sql[file] ?? "",
      serverConfig,
      extensionConfig,
    });
    expect(runbook.workerSecrets).toEqual(["SUPABASE_URL", "TURNSTILE_SECRET_KEY"]);
    expect(runbook.extensionEnv).toEqual(["VITE_API_URL", "VITE_SUPABASE_ANON_KEY"]);
    const text = formatDeployRunbook(runbook);
    expect(text).toContain("0040_site_sorting_stable_dens.sql — Site sorting v2 (ADR-0135)");
    expect(text.indexOf("0040_site_sorting_stable_dens.sql")).toBeLessThan(
      text.indexOf("0043_world_events.sql"),
    );
    expect(text).toContain("Worker secrets to set in Cloudflare (server/src/config.ts): 2");
    expect(text).toContain("TURNSTILE_SECRET_KEY");
    expect(text).toContain("VITE_SUPABASE_ANON_KEY");
  });

  it("reads the real repo: ordered crew-wave migrations and every env name", () => {
    const runbook = readRepoRunbook();
    const files = runbook.migrations.map((m) => m.file);
    expect(files.length).toBeGreaterThanOrEqual(14);
    expect([...files].sort()).toEqual(files);
    expect(files).toContain("0069_fair_knockouts.sql");
    expect(files.some((f) => f === "0030_den_snapshot_cap.sql")).toBe(false);
    expect(runbook.migrations.every((m) => m.summary.length > 0)).toBe(true);
    expect(runbook.workerSecrets.length).toBeGreaterThan(0);
    expect(runbook.extensionEnv.length).toBeGreaterThan(0);
  });
});
