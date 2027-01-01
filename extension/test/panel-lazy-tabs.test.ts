import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
// A private outDir: build-safety.test.ts builds into dist/ in parallel and
// vite locks a shared outDir, so this file builds its own copy.
const distDir = mkdtempSync(path.join(tmpdir(), "wildweb-panel-lazy-"));
const shellSource = readFileSync(path.join(extensionRoot, "src/panel/shell.ts"), "utf8");
const hereSource = readFileSync(path.join(extensionRoot, "src/panel/here.ts"), "utf8");

/** The JS a page loads before its first frame: the entry and its static imports (ADR-0440). */
function firstPaint(entry: string): { total: number; files: string[] } {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const source = readFileSync(path.join(distDir, file), "utf8");
    const imports = /(?:from|import)\s*["'](\.\.?\/[^"']+\.js)["']/g;
    for (let match = imports.exec(source); match; match = imports.exec(source)) {
      queue.push(path.normalize(path.join(path.dirname(file), match[1] as string)));
    }
  }
  const files = [...seen];
  const total = files.reduce((sum, file) => sum + statSync(path.join(distDir, file)).size, 0);
  return { total, files };
}

function listChunks(): string[] {
  return readdirSync(path.join(distDir, "chunks")).filter((file) => file.endsWith(".js"));
}

beforeAll(() => {
  // Other test files build the extension in parallel and vite briefly locks
  // its command at start-up; retry rather than flake on that race.
  for (let attempt = 0; ; attempt++) {
    try {
      execSync(`pnpm exec vite build --outDir ${distDir}`, { cwd: extensionRoot, stdio: "pipe" });
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
    }
  }
}, 60_000);

// ADR-0566: the Team, Quests and Tribe tabs, the Trader page and the
// Settings/About page load on first open, so the side panel's first paint
// stays at least 25,000 bytes under the 680,000 cap (ADR-0440).
describe("side-panel tabs and pages load on first open (ADR-0566)", () => {
  it("keeps the lazy modules out of the shell's static imports", () => {
    for (const name of ["team", "quests", "tribe", "trader", "settings"]) {
      expect(shellSource).not.toMatch(
        new RegExp(`import\\s+\\{[^}]*\\}\\s+from\\s+["']\\./${name}["']`),
      );
      expect(shellSource).toMatch(new RegExp(`import\\(["']\\./${name}["']\\)`));
    }
    // The Here tab is first paint and must not pull the Team tab in with it.
    expect(hereSource).not.toMatch(/from\s+["']\.\/team["']/);
  });

  it("ships each lazy module as its own chunk, outside the side-panel first paint", () => {
    const chunks = listChunks();
    const side = firstPaint("sidepanel.js");
    for (const name of ["team", "quests", "tribe", "trader", "settings"]) {
      const chunk = chunks.find((file) => file.startsWith(`${name}-`));
      expect(chunk, `${name} chunk`).toBeDefined();
      // tribe-control-*.js is a shared first-paint chunk, not the Tribe tab.
      expect(
        side.files.some(
          (file) =>
            path.basename(file).startsWith(`${name}-`) &&
            !path.basename(file).startsWith("tribe-control-"),
        ),
      ).toBe(false);
    }
  });

  it("keeps the side-panel first paint at least 25,000 bytes under the cap", () => {
    expect(firstPaint("sidepanel.js").total).toBeLessThanOrEqual(655_000);
    expect(firstPaint("hub.js").total).toBeLessThan(590_000);
  });
});
