import { execSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
const distDir = path.join(extensionRoot, "dist");
const mainSource = readFileSync(path.join(extensionRoot, "src/hub/main.ts"), "utf8");

/** The JS a page loads before its first frame: the entry and its static imports (ADR-0440). */
function firstPaintFiles(entry: string): string[] {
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
  return [...seen];
}

function listChunks(): string[] {
  return readdirSync(path.join(distDir, "chunks")).filter((file) => file.endsWith(".js"));
}

beforeAll(() => {
  execSync("pnpm build", { cwd: extensionRoot, stdio: "pipe" });
}, 60_000);

describe("Hub tabs load their module on first open (ADR-0083, ADR-0440)", () => {
  it("keeps the Dex grid and Team tab out of the Hub's static imports", () => {
    expect(mainSource).not.toMatch(/import\s+\{[^}]*\}\s+from\s+["']\.\/dex["']/);
    expect(mainSource).not.toMatch(/import\s+\{[^}]*\}\s+from\s+["']\.\/team["']/);
    expect(mainSource).toMatch(/import\(["']\.\/dex["']\)/);
    expect(mainSource).toMatch(/import\(["']\.\/team["']\)/);
  });

  it("opens the Dex tab through the lazy loader and the Team tab through the roster render", () => {
    const selectTab = mainSource.slice(
      mainSource.indexOf("function selectTab("),
      mainSource.indexOf("function setTabCount("),
    );
    expect(selectTab).toMatch(/tab === "dex"[\s\S]*?loadDex\(\)/);
    expect(selectTab).toMatch(/tab === "team"[\s\S]*?renderRoster\(\)/);
    const init = mainSource.slice(mainSource.indexOf("function init("));
    expect(init).not.toContain("createDexTab");
  });

  it("ships the Dex grid and Team tab as their own chunks, outside the Hub first paint", () => {
    const chunks = listChunks();
    expect(chunks.some((file) => file.startsWith("dex-"))).toBe(true);
    expect(chunks.some((file) => file.startsWith("team-"))).toBe(true);
    const firstPaint = firstPaintFiles("hub.js");
    expect(firstPaint.some((file) => /dex-|team-/.test(path.basename(file)))).toBe(false);
    const hubSource = readFileSync(path.join(distDir, "hub.js"), "utf8");
    expect(hubSource).toContain("./chunks/dex-");
    expect(hubSource).toContain("./chunks/team-");
    const dexChunk = chunks.find((file) => file.startsWith("dex-")) as string;
    expect(statSync(path.join(distDir, "chunks", dexChunk)).size).toBeGreaterThan(5_000);
  });
});
