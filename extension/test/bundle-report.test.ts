import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  JS_BUDGET_BYTES,
  collectJsFiles,
  formatBundleReport,
  formatBundleReportJson,
  parseBundleReportArgs,
  totalJsBytes,
  withinBudget,
} from "../../scripts/bundle-report.ts";

// scripts/bundle-report.ts (backlog B-30, ADR-0445): prints every built JS
// chunk with its size and fails when the total JS passes the agreed cap.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const script = path.join(repoRoot, "scripts", "bundle-report.ts");

let fixture: string;

beforeAll(() => {
  fixture = mkdtempSync(path.join(tmpdir(), "wildweb-bundle-report-"));
  mkdirSync(path.join(fixture, "chunks"));
  writeFileSync(path.join(fixture, "sidepanel.js"), "x".repeat(400));
  writeFileSync(path.join(fixture, "hub.js"), "x".repeat(300));
  writeFileSync(path.join(fixture, "chunks", "atlas-view-abc.js"), "x".repeat(500));
  writeFileSync(path.join(fixture, "chunks", "atlas-view-abc.js.map"), "x".repeat(9999));
  writeFileSync(path.join(fixture, "hub.html"), "<html></html>");
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

describe("bundle report script", () => {
  it("lists every built JS chunk biggest first and counts only JS", () => {
    const files = collectJsFiles(fixture);
    expect(files.map((row) => [row.file, row.bytes])).toEqual([
      ["chunks/atlas-view-abc.js", 500],
      ["sidepanel.js", 400],
      ["hub.js", 300],
    ]);
    expect(totalJsBytes(files)).toBe(1200);
  });

  it("reads --dist, --cap and --json, refuses bad input", () => {
    expect(parseBundleReportArgs([], "/some/dist")).toEqual({
      distDir: "/some/dist",
      cap: JS_BUDGET_BYTES,
      json: false,
    });
    expect(parseBundleReportArgs(["--dist", fixture, "--cap", "2000", "--json"])).toEqual({
      distDir: fixture,
      cap: 2000,
      json: true,
    });
    expect(() => parseBundleReportArgs(["--since", "x"])).toThrow(/Unknown option/);
    expect(() => parseBundleReportArgs(["--cap"])).toThrow(/needs a value/);
    expect(() => parseBundleReportArgs(["--cap", "1.6MB"])).toThrow(/positive whole number/);
  });

  it("prints each chunk with its share, the total and a pass or fail line", () => {
    const files = collectJsFiles(fixture);
    const pass = formatBundleReport(files, 2000);
    expect(pass).toContain("chunks/atlas-view-abc.js");
    expect(pass).toContain("500");
    expect(pass).toContain("41.7%");
    expect(pass).toContain("Total: 1.2 kB (1200 bytes) across 3 files");
    expect(pass).toContain("Budget: PASS (800 bytes spare)");
    expect(formatBundleReport(files, 1000)).toContain("Budget: FAIL (over by 200 bytes)");
    expect(withinBudget(1200, 1200)).toBe(true);
    expect(withinBudget(1201, 1200)).toBe(false);
  });

  it("prints JSON when asked, with the total, cap and each file", () => {
    const parsed = JSON.parse(formatBundleReportJson(collectJsFiles(fixture), 1000));
    expect(parsed).toEqual({
      total: 1200,
      cap: 1000,
      over: true,
      files: [
        { file: "chunks/atlas-view-abc.js", bytes: 500 },
        { file: "sidepanel.js", bytes: 400 },
        { file: "hub.js", bytes: 300 },
      ],
    });
  });

  it("exits 0 under the cap and 1 over it", () => {
    const ok = spawnSync(process.execPath, [script, "--dist", fixture, "--cap", "2000"], {
      encoding: "utf8",
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("Budget: PASS");

    const over = spawnSync(process.execPath, [script, "--dist", fixture, "--cap", "1000"], {
      encoding: "utf8",
    });
    expect(over.status).toBe(1);
    expect(over.stdout).toContain("Budget: FAIL");

    const missing = spawnSync(
      process.execPath,
      [script, "--dist", path.join(fixture, "nope")],
      { encoding: "utf8" },
    );
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Run pnpm build first");
  });

  it("keeps the agreed cap at 1.6 MB", () => {
    expect(JS_BUDGET_BYTES).toBe(1_600_000);
  });
});
