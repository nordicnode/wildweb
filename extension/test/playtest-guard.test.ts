import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  baselineFromMetrics,
  compareToBaseline,
  formatGuardReport,
  P95_REGRESSION_LIMIT,
  runPlaytestGuard,
} from "../../scripts/playtest-guard.ts";

// Playtest regression guard (backlog B-31, ADR-0450): the stored frame numbers
// are the promise, and a run whose p95 is more than 15% worse has to fail.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const script = path.join(repoRoot, "scripts", "playtest-guard.ts");

function run(p95: number, extra: Record<string, unknown> = {}) {
  return {
    profile: "fresh",
    level: "world",
    kind: "pan",
    frames: { p50: 8, p95 },
    ...extra,
  };
}

const BASE = baselineFromMetrics(
  { perf: [run(20), run(40, { kind: "zoom" })] },
  "2027-01-01T00:00:00.000Z",
  "test baseline",
);

describe("playtest regression guard (ADR-0450)", () => {
  it("stores one baseline row per measured run", () => {
    expect(BASE.runs).toHaveLength(2);
    expect(BASE.runs[0]).toMatchObject({ profile: "fresh", level: "world", kind: "pan", p95: 20 });
  });

  it("passes when p95 is the same or within 15%", () => {
    const same = compareToBaseline({ perf: [run(20), run(40, { kind: "zoom" })] }, BASE);
    expect(same.ok).toBe(true);
    expect(same.rows.every((row) => row.status === "ok")).toBe(true);

    const nearLimit = compareToBaseline({ perf: [run(22.5), run(40, { kind: "zoom" })] }, BASE);
    expect(nearLimit.ok).toBe(true);
    expect(nearLimit.rows[0]?.change).toBeCloseTo(0.125, 3);
  });

  it("fails when p95 is more than 15% worse", () => {
    const worse = compareToBaseline({ perf: [run(20), run(47, { kind: "zoom" })] }, BASE);
    expect(worse.ok).toBe(false);
    expect(worse.regressions).toHaveLength(1);
    expect(worse.regressions[0]).toMatchObject({ kind: "zoom", beforeP95: 40, afterP95: 47 });
    expect(worse.regressions[0]?.change).toBeCloseTo(0.175, 3);
  });

  it("reports a faster run as better and never as a regression", () => {
    const faster = compareToBaseline({ perf: [run(15), run(40, { kind: "zoom" })] }, BASE);
    expect(faster.ok).toBe(true);
    expect(faster.rows[0]?.status).toBe("better");
  });

  it("treats a run the baseline never measured as new, not as a failure", () => {
    const newRun = compareToBaseline(
      { perf: [run(20), run(40, { kind: "zoom" }), run(60, { kind: "zoom", level: "region" })] },
      BASE,
    );
    expect(newRun.ok).toBe(true);
    expect(newRun.rows.at(-1)).toMatchObject({ status: "new", beforeP95: 0, afterP95: 60 });
  });

  it("prints the table with the verdict", () => {
    const pass = formatGuardReport(compareToBaseline({ perf: [run(20)] }, BASE), BASE);
    expect(pass).toContain("p95 before");
    expect(pass).toContain("PASS");
    const fail = formatGuardReport(compareToBaseline({ perf: [run(30)] }, BASE), BASE);
    expect(fail).toContain("FAIL");
    expect(fail).toContain("fresh world pan (+50%)");
  });

  it("stores a run with --update and then compares against it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wildweb-playtest-guard-"));
    try {
      const metrics = path.join(dir, "metrics.json");
      const baseline = path.join(dir, "baseline.json");
      writeFileSync(metrics, JSON.stringify({ perf: [run(20), run(40, { kind: "zoom" })] }));
      const stored = runPlaytestGuard({
        metrics,
        baseline,
        update: true,
        nowIso: "2027-01-01T00:00:00.000Z",
        note: "test",
      });
      expect(stored.updated).toBe(true);
      expect(stored.exitCode).toBe(0);
      expect(JSON.parse(readFileSync(baseline, "utf8")).runs).toHaveLength(2);

      const same = runPlaytestGuard({ metrics, baseline, update: false, nowIso: "", note: "" });
      expect(same.exitCode).toBe(0);
      expect(same.output).toContain("PASS");

      writeFileSync(metrics, JSON.stringify({ perf: [run(20), run(52, { kind: "zoom" })] }));
      const worse = runPlaytestGuard({ metrics, baseline, update: false, nowIso: "", note: "" });
      expect(worse.exitCode).toBe(1);
      expect(worse.output).toContain("FAIL");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs through node as `pnpm playtest:guard` does", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wildweb-playtest-guard-"));
    try {
      const metrics = path.join(dir, "metrics.json");
      const baseline = path.join(dir, "baseline.json");
      writeFileSync(metrics, JSON.stringify({ perf: [run(20)] }));
      const update = execFileSync(
        process.execPath,
        [script, "--metrics", metrics, "--baseline", baseline, "--update"],
        { encoding: "utf8" },
      );
      expect(update).toContain("Stored 1 runs");
      const check = execFileSync(
        process.execPath,
        [script, "--metrics", metrics, "--baseline", baseline],
        { encoding: "utf8" },
      );
      expect(check).toContain("PASS");
      expect(P95_REGRESSION_LIMIT).toBe(0.15);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a metrics file with no frame samples", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "wildweb-playtest-guard-"));
    try {
      const metrics = path.join(dir, "metrics.json");
      writeFileSync(metrics, JSON.stringify({ steps: [] }));
      expect(() =>
        runPlaytestGuard({
          metrics,
          baseline: path.join(dir, "baseline.json"),
          update: false,
          nowIso: "",
          note: "",
        }),
      ).toThrow(/No frame samples/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
