// Prints every JavaScript chunk in the built extension with its size and checks
// the total against the agreed JS budget (ADR-0082, ADR-0445, backlog B-30).
//
// Usage: pnpm build && pnpm bundle:report [--dist <dir>] [--cap <bytes>] [--json]
//
// Reads extension/dist written by `pnpm build`, so it costs nothing beyond the
// build already run. Exits 1 when the total JS exceeds the cap (CI fails the
// budget test in extension/test/build-safety.test.ts for the same total).
//
// Runs with Node 24's built-in TypeScript type stripping (no build step, no dependencies).

import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DEFAULT_DIST_DIR = path.join(REPO_ROOT, "extension", "dist");

/** The agreed total JS budget: 1.7 MB (ADR-0082; ADR-0120 had 1.6 MB, ADR-0270 freed ~60 kB under it). */
export const JS_BUDGET_BYTES = 1_700_000;

export interface BundleFile {
  file: string;
  bytes: number;
}

export interface BundleReportOptions {
  distDir: string;
  cap: number;
  json: boolean;
}

export function parseBundleReportArgs(
  argv: readonly string[],
  defaultDistDir: string = DEFAULT_DIST_DIR,
): BundleReportOptions {
  const options: BundleReportOptions = {
    distDir: defaultDistDir,
    cap: JS_BUDGET_BYTES,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--json") {
      options.json = true;
      continue;
    }
    if (flag !== "--dist" && flag !== "--cap") {
      throw new Error(`Unknown option ${flag}. Use --dist <dir>, --cap <bytes> or --json.`);
    }
    const value = argv[i + 1];
    if (value === undefined) {
      throw new Error(`${flag} needs a value`);
    }
    if (flag === "--dist") {
      options.distDir = value;
    } else {
      if (!/^\d+$/.test(value) || Number(value) <= 0) {
        throw new Error("--cap needs a positive whole number of bytes");
      }
      options.cap = Number(value);
    }
    i += 1;
  }
  return options;
}

/** Every .js/.mjs file under the built extension, biggest first, paths relative to dist. */
export function collectJsFiles(distDir: string): BundleFile[] {
  const walk = (dir: string): BundleFile[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        return walk(full);
      }
      if (!/\.m?js$/.test(entry)) {
        return [];
      }
      return [
        {
          file: path.relative(distDir, full).split(path.sep).join("/"),
          bytes: statSync(full).size,
        },
      ];
    });
  return walk(distDir).sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
}

export function totalJsBytes(files: readonly BundleFile[]): number {
  return files.reduce((sum, row) => sum + row.bytes, 0);
}

export function withinBudget(total: number, cap: number): boolean {
  return total <= cap;
}

function kb(bytes: number): string {
  return `${(bytes / 1000).toFixed(1)} kB`;
}

export function formatBundleReport(files: readonly BundleFile[], cap: number): string {
  const total = totalJsBytes(files);
  const lines = ["Built extension JS chunks (biggest first):"];
  for (const row of files) {
    const share = total > 0 ? ((row.bytes / total) * 100).toFixed(1) : "0.0";
    lines.push(
      `  ${kb(row.bytes).padStart(9)}  ${String(row.bytes).padStart(9)} bytes  ${share.padStart(5)}%  ${row.file}`,
    );
  }
  lines.push(
    `  Total: ${kb(total)} (${total} bytes) across ${files.length} files; cap ${kb(cap)} (${cap} bytes)`,
  );
  lines.push(
    withinBudget(total, cap)
      ? `Budget: PASS (${cap - total} bytes spare)`
      : `Budget: FAIL (over by ${total - cap} bytes)`,
  );
  return `${lines.join("\n")}\n`;
}

export function formatBundleReportJson(files: readonly BundleFile[], cap: number): string {
  const total = totalJsBytes(files);
  return `${JSON.stringify({ total, cap, over: !withinBudget(total, cap), files }, null, 2)}\n`;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    const options = parseBundleReportArgs(process.argv.slice(2));
    if (!existsSync(options.distDir)) {
      throw new Error(`${options.distDir} is missing. Run pnpm build first.`);
    }
    const files = collectJsFiles(options.distDir);
    if (files.length === 0) {
      throw new Error(`No built JS found in ${options.distDir}. Run pnpm build first.`);
    }
    process.stdout.write(
      options.json
        ? formatBundleReportJson(files, options.cap)
        : formatBundleReport(files, options.cap),
    );
    if (!withinBudget(totalJsBytes(files), options.cap)) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
