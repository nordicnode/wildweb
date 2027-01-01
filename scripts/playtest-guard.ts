// Playtest regression guard (backlog B-31, ADR-0450): remembers the last
// `pnpm playtest` frame numbers and fails when a new run's p95 frame time is
// more than 15% worse than the stored baseline.
//
// The playtest harness (ADR-0075) writes metrics.json next to its report; this
// script reads that file, compares it with docs/playtest-baseline.json and
// prints a table. `--update` stores the run as the new baseline.
//
// Usage:
//   node scripts/playtest-guard.ts --metrics /tmp/wildweb-playtest/metrics.json
//   node scripts/playtest-guard.ts --metrics /tmp/wildweb-playtest/metrics.json --update
//
// Runs with Node 24+'s built-in TypeScript type stripping (no build step).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DEFAULT_BASELINE = "docs/playtest-baseline.json";

/** A p95 more than this much worse than the baseline fails the guard. */
export const P95_REGRESSION_LIMIT = 0.15;

export interface PerfLike {
  profile: string;
  level: string;
  kind: string;
  frames: { p50: number; p95: number };
}

export interface BaselineRow {
  profile: string;
  level: string;
  kind: string;
  p50: number;
  p95: number;
}

export interface PlaytestBaseline {
  /** ISO time the baseline was captured. */
  capturedAt: string;
  /** Where it came from, so a reader knows how comparable it is. */
  note: string;
  runs: BaselineRow[];
}

export interface GuardRow {
  profile: string;
  level: string;
  kind: string;
  beforeP95: number;
  afterP95: number;
  /** Fractional change of p95 (0.2 = 20% worse). */
  change: number;
  status: "better" | "ok" | "regression" | "new";
}

export interface GuardResult {
  rows: GuardRow[];
  regressions: GuardRow[];
  /** True when nothing got worse by more than the limit. */
  ok: boolean;
  limit: number;
}

function key(row: { profile: string; level: string; kind: string }): string {
  return `${row.profile}|${row.level}|${row.kind}`;
}

/** The baseline a run produces: one row per measured pan/zoom run. */
export function baselineFromMetrics(
  metrics: { perf?: PerfLike[] },
  capturedAt: string,
  note: string,
): PlaytestBaseline {
  const runs: BaselineRow[] = (metrics.perf ?? []).map((run) => ({
    profile: run.profile,
    level: run.level,
    kind: run.kind,
    p50: run.frames.p50,
    p95: run.frames.p95,
  }));
  return { capturedAt, note, runs };
}

/** Compare a new run's p95 frame times against the stored baseline. */
export function compareToBaseline(
  metrics: { perf?: PerfLike[] },
  baseline: PlaytestBaseline,
  limit: number = P95_REGRESSION_LIMIT,
): GuardResult {
  const before = new Map(baseline.runs.map((row) => [key(row), row]));
  const rows: GuardRow[] = (metrics.perf ?? []).map((run) => {
    const base = before.get(key(run));
    if (!base || base.p95 <= 0) {
      return {
        profile: run.profile,
        level: run.level,
        kind: run.kind,
        beforeP95: base?.p95 ?? 0,
        afterP95: run.frames.p95,
        change: 0,
        status: "new",
      };
    }
    const change = (run.frames.p95 - base.p95) / base.p95;
    const status: GuardRow["status"] = change > limit ? "regression" : change < 0 ? "better" : "ok";
    return {
      profile: run.profile,
      level: run.level,
      kind: run.kind,
      beforeP95: base.p95,
      afterP95: run.frames.p95,
      change,
      status,
    };
  });
  const regressions = rows.filter((row) => row.status === "regression");
  return { rows, regressions, ok: regressions.length === 0, limit };
}

const pct = (n: number): string => `${n >= 0 ? "+" : ""}${Math.round(n * 1000) / 10}%`;

/** A plain-text table of the comparison, with the verdict on the last line. */
export function formatGuardReport(result: GuardResult, baseline: PlaytestBaseline): string {
  const lines = [
    "Wildweb playtest regression guard",
    `Baseline captured ${baseline.capturedAt} (${baseline.note})`,
    "",
    `${"Run".padEnd(30)}${"p95 before".padStart(12)}${"p95 after".padStart(12)}${"change".padStart(10)}  verdict`,
  ];
  for (const row of result.rows) {
    const name = `${row.profile} ${row.level} ${row.kind}`;
    lines.push(
      `${name.padEnd(30)}${row.beforeP95.toFixed(1).padStart(12)}${row.afterP95.toFixed(1).padStart(12)}${pct(row.change).padStart(10)}  ${row.status}`,
    );
  }
  lines.push("");
  if (result.ok) {
    lines.push(`PASS — no run is more than ${Math.round(result.limit * 100)}% slower at p95.`);
  } else {
    lines.push(
      `FAIL — ${result.regressions.length} run(s) are more than ${Math.round(result.limit * 100)}% slower at p95: ${result.regressions
        .map((row) => `${row.profile} ${row.level} ${row.kind} (${pct(row.change)})`)
        .join(", ")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function readJson<T>(file: string, what: string): T {
  if (!existsSync(file)) {
    throw new Error(`${what} not found: ${file}`);
  }
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

export interface GuardOptions {
  /** Path to the run's metrics.json. */
  metrics: string;
  /** Path to the baseline file; defaults to docs/playtest-baseline.json. */
  baseline: string;
  /** Write the run as the new baseline instead of comparing. */
  update: boolean;
  /** Used for the baseline's capturedAt when updating. */
  nowIso: string;
  /** Note stored with a new baseline. */
  note: string;
}

export interface GuardOutcome {
  /** 0 = pass or updated, 1 = a regression was found. */
  exitCode: number;
  output: string;
  updated: boolean;
}

/** Compare (or store) one metrics file. Pure apart from reading and writing the two files. */
export function runPlaytestGuard(options: GuardOptions): GuardOutcome {
  const metrics = readJson<{ perf?: PerfLike[] }>(options.metrics, "Playtest metrics");
  if (!Array.isArray(metrics.perf) || metrics.perf.length === 0) {
    throw new Error(`No frame samples in ${options.metrics}: run pnpm playtest first`);
  }
  if (options.update) {
    const baseline = baselineFromMetrics(metrics, options.nowIso, options.note);
    writeFileSync(options.baseline, `${JSON.stringify(baseline, null, 2)}\n`);
    return {
      exitCode: 0,
      output: `Stored ${baseline.runs.length} runs as the playtest baseline in ${options.baseline}\n`,
      updated: true,
    };
  }
  const baseline = readJson<PlaytestBaseline>(options.baseline, "Playtest baseline");
  const result = compareToBaseline(metrics, baseline);
  return {
    exitCode: result.ok ? 0 : 1,
    output: formatGuardReport(result, baseline),
    updated: false,
  };
}

function parseArgs(argv: readonly string[]): GuardOptions {
  const arg = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };
  const metrics = arg("--metrics");
  if (!metrics) {
    throw new Error(
      "Usage: node scripts/playtest-guard.ts --metrics <metrics.json> [--baseline <file>] [--update]",
    );
  }
  const update = argv.includes("--update");
  return {
    metrics: path.resolve(metrics),
    baseline: path.resolve(arg("--baseline") ?? path.join(REPO_ROOT, DEFAULT_BASELINE)),
    update,
    nowIso: new Date().toISOString(),
    note: `pnpm playtest${argv.includes("--quick") ? " --quick" : ""} on ${process.platform}`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const outcome = runPlaytestGuard(parseArgs(process.argv.slice(2)));
    process.stdout.write(outcome.output);
    process.exitCode = outcome.exitCode;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
