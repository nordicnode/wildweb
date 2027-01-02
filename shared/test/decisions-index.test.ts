import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADR-0731 (board task #234): one file per ADR under docs/decisions/, with
// docs/DECISIONS.md as a generated index. This test runs in CI, so a
// hand-edited index (or a missing/duplicate/misnamed ADR file) fails CI.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(root, "scripts/decisions-index.mjs");

function runScript(args: string[]): string {
  return execFileSync("node", [script, ...args], { cwd: root, encoding: "utf8" });
}

describe("decisions index (ADR-0731)", () => {
  it("has one well-named file per ADR, each heading matching its filename", () => {
    const dir = path.join(root, "docs/decisions");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .sort();
    expect(files.length).toBeGreaterThan(200);
    const ids = new Set<string>();
    for (const file of files) {
      expect(file).toMatch(/^ADR-\d{4}\.md$/);
      const id = file.slice(0, -3);
      expect(ids.has(id), `duplicate ${id}`).toBe(false);
      ids.add(id);
      const firstLine = readFileSync(path.join(dir, file), "utf8").split("\n", 1)[0];
      expect(firstLine, file).toMatch(new RegExp(`^## ${id} — .+`));
    }
  });

  it("index links every ADR exactly once, in number order (old IDs resolve)", () => {
    const index = readFileSync(path.join(root, "docs/DECISIONS.md"), "utf8");
    const links = [...index.matchAll(/\]\(decisions\/(ADR-\d{4})\.md\)/g)].map((m) => m[1]);
    const files = readdirSync(path.join(root, "docs/decisions"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3))
      .sort();
    expect(links).toEqual(files);
  });

  it("DECISIONS.md is exactly what the generator prints, deterministically", () => {
    const index = readFileSync(path.join(root, "docs/DECISIONS.md"), "utf8");
    expect(index).toContain("GENERATED");
    expect(runScript(["--print"])).toBe(index);
    expect(runScript(["--print"])).toBe(index);
    expect(() => runScript(["--check"])).not.toThrow();
  });

  it("check fails on a hand-edited index and on duplicate ADR ids", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "decisions-"));
    mkdirSync(path.join(tmp, "docs/decisions"), { recursive: true });
    writeFileSync(
      path.join(tmp, "docs/decisions/ADR-0001.md"),
      "## ADR-0001 — First\n\nStatus: Accepted.\n",
    );
    runScript(["--root", tmp]);
    expect(() => runScript(["--root", tmp, "--check"])).not.toThrow();

    const indexPath = path.join(tmp, "docs/DECISIONS.md");
    writeFileSync(indexPath, `${readFileSync(indexPath, "utf8")}\nhand edit\n`);
    expect(() => runScript(["--root", tmp, "--check"])).toThrow();

    runScript(["--root", tmp]);
    writeFileSync(
      path.join(tmp, "docs/decisions/ADR-0002.md"),
      "## ADR-0001 — Wrong heading for this filename\n",
    );
    expect(() => runScript(["--root", tmp, "--check"])).toThrow();
  });
});
