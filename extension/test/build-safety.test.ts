import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const extensionRoot = fileURLToPath(new URL("..", import.meta.url));
const distDir = path.join(extensionRoot, "dist");

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

function byExtension(files: string[], extension: string): string[] {
  return files.filter((file) => file.endsWith(extension));
}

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

// extension/dist is built once for the whole run by test/global-build.ts
// (three suites building in parallel collided on vite's project lock).

describe("built extension output", () => {
  it("contains the side panel and service worker bundles", () => {
    const files = listFiles(distDir).map((file) => path.relative(distDir, file));
    expect(files).toContain("sidepanel.html");
    expect(files).toContain("hub.html");
    expect(files).toContain("background.js");
    expect(files).toContain("manifest.json");
  });

  it("ships no inline scripts or inline event handlers", () => {
    const htmlFiles = byExtension(listFiles(distDir), ".html");
    expect(htmlFiles.length).toBeGreaterThan(0);

    for (const file of htmlFiles) {
      const html = readFileSync(file, "utf8");
      expect(html, `${file} has an inline script`).not.toMatch(
        /<script(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?<\/script>/i,
      );
      expect(html, `${file} has an inline event handler`).not.toMatch(/\son[a-z]+\s*=/i);
    }
  });

  it("ships no eval or new Function", () => {
    const jsFiles = byExtension(listFiles(distDir), ".js");
    expect(jsFiles.length).toBeGreaterThan(0);

    for (const file of jsFiles) {
      const js = readFileSync(file, "utf8");
      expect(js, `${file} uses eval`).not.toMatch(/\beval\s*\(/);
      expect(js, `${file} uses new Function`).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(js, `${file} uses Function constructor`).not.toMatch(/\bFunction\s*\(/);
    }
  });

  it("loads no remote scripts, modules, styles or assets", () => {
    const files = listFiles(distDir).filter((file) => /\.(html|js|css)$/.test(file));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `${file} references a remote URL`).not.toMatch(
        /(?:src|href)\s*=\s*["']https?:\/\//i,
      );
      expect(content, `${file} imports a remote module`).not.toMatch(
        /(?:from|import)\s*\(?\s*["']https?:\/\//i,
      );
      expect(content, `${file} imports remote CSS or assets`).not.toMatch(
        /(?:@import|url)\s*\(?\s*["']?https?:\/\//i,
      );
    }
  });

  it("bundles PixiJS locally with its eval-free path and keeps the JS under budget", () => {
    const jsFiles = byExtension(listFiles(distDir), ".js");
    const total = jsFiles.reduce((sum, file) => sum + statSync(file).size, 0);
    // PixiJS is ~0.5 MB minified and only the Hub page loads it.
    // 1.3 MB since ADR-0049: the Close-view flora and ground painters live in the
    // atlas worker, which only the Hub page loads.
    // 1.4 MB since ADR-0115: the full battle v2 content (80 techniques,
    // statuses and field rules) lives in shared and ships in the side panel.
    // 1.5 MB since ADR-0117: the orders catalogue/evaluator and the local
    // sparring helpers join that bundle in the side panel.
    // 1.6 MB since ADR-0120: the shared bustle scorer, Wikimedia classifier and
    // site-tier lookup join the side panel (the bundled sites table is a separate
    // non-JS asset; 1,501,886 bytes built).
    // 1.62 MB since ADR-0161: the season clock, state parser and plain-words
    // season helpers join the side panel bundle (1,601,613 bytes built).
    // 1.7 MB since ADR-0082: the panel tabs draw held items and materials with
    // the shared item-icon generators in the side panel.
    // 1.7 MB since ADR-0225: the site-of-the-day landmark list and picker ship in
    // the side panel (the spawn roll reads the day's featured site; 1,601,593
    // bytes built).
    // 1.7 MB since ADR-0220: the shared weather forecast (block seed chain) and
    // the forecast ribbon view model join the extension bundle.
    // ADR-0270 stops bundling Pixi's WebGPU renderer (the map runs on WebGL),
    // freeing about 60 kB under this cap.
    // ADR-0083 adds the Map page's Dex grid and Team tab (~18 KB in hub.js)
    // under the same line (1,655,134 bytes built with both).
    // 1.72 MB since ADR-0556 (Hark, agent-irc seq 140): village art kit
    // folk + buildings painters join the Hub bundle. Measured total JS:
    // main 1,691,030 bytes, this branch 1,716,407 bytes, over the old
    // 1,700,000 cap. Shared raise with KAI #274; whichever lands first,
    // the other rebases onto it.
    // 1.72 MB since ADR-0069: the den card's animated battle replay (scene +
    // pixel renderer, ~22 KB) ships in the lazy den-card chunk, never in a
    // first-paint set (1,709,616 bytes built; main without it 1,687,197).
    // 1.73 MB since ADR-0560 (ORI #282): bond display + battle summary
    // lines join the side panel and Hub. Measured total JS after the
    // fog veil (#278) landed: main 1,719,075 bytes (925 under the old
    // cap), that branch 1,723,547 bytes, over the old 1,720,000 cap.
    expect(total).toBeLessThan(1_730_000);
    const all = jsFiles.map((file) => readFileSync(file, "utf8")).join("\n");
    // The no-eval stubs from vite.config.ts replaced Pixi's code generators.
    expect(all).toContain("pixi.js/unsafe-eval must be loaded");
    const background = readFileSync(path.join(distDir, "background.js"), "utf8");
    expect(background.length).toBeLessThan(20_000);
  });

  it("keeps each page's first-paint JS within its budget (ADR-0440)", () => {
    // Measured on 87f60c2: side panel 602,218 bytes, Hub 552,836, service
    // worker 498,836; re-measured on 10bd2501 after ADR-0082's panel tabs,
    // ADR-0270's WebGPU trim, ADR-0225's landmark list and ADR-0255's quest
    // templates: side panel 640,646, Hub 559,566, worker 505,505. The Hub map
    // (atlas-view, PixiJS and its workers) is loaded on demand and must never
    // join a first-paint set.
    // Caps ~6% above that baseline: side panel 680,000, Hub 590,000, worker
    // 535,000. Raise one only with a new measurement in the ADR and PR.
    // ADR-0083 loads the Dex grid and Team tab on first open, so the Hub first
    // paint stays at 575,189 bytes (below the 577,298 measured on main).
    // ADR-0542 loads the Hub den card on the first site selection: on 9a5b7f55
    // (after this branch's build) the side panel is 666,099 bytes, the Hub
    // 569,226 (from 582,807 before) and the worker 527,507.
    const side = firstPaint("sidepanel.js");
    expect(side.total).toBeLessThan(680_000);
    expect(side.files.some((file) => file.includes("atlas-view"))).toBe(false);
    const hub = firstPaint("hub.js");
    expect(hub.total).toBeLessThan(590_000);
    expect(hub.files.some((file) => file.includes("atlas-view"))).toBe(false);
    // The den card and the Dex grid load on demand and never join first paint.
    expect(hub.files.some((file) => file.includes("den-card"))).toBe(false);
    expect(hub.files.some((file) => path.basename(file).startsWith("dex"))).toBe(false);
    expect(
      byExtension(listFiles(distDir), ".js").some((file) =>
        path.basename(file).startsWith("den-card-"),
      ),
    ).toBe(true);
    expect(firstPaint("background.js").total).toBeLessThan(535_000);
    expect(readFileSync(path.join(distDir, "sidepanel.html"), "utf8")).toContain("/sidepanel.js");
    // ADR-0600 re-measured after the 2027-01-01 merges (main f00fd19):
    // side panel 598,189 of 680,000, Hub 343,899 of 590,000, worker
    // 144,828 of 535,000, total JS 1,531,503 of 1,730,000. No cap was
    // exceeded, so no module moved; the heaviest new modules stay lazy:
    // evolution-view ships as its own chunk (9,889 bytes, loaded with the
    // Team tabs), and gifting chunks, when they land, must do the same
    // instead of joining a first-paint set.
    // Rebased onto main 91d28cc and re-measured: side panel 610,580,
    // Hub 401,055, worker 145,389, total JS 1,548,284 — every cap still
    // passes. Den stories (#311) landed in between and the side panel's
    // first-paint "here" card reads den-story directly, so its 8,839-byte
    // chunk is in the side-panel closure by design; it must still stay
    // out of the Hub and worker closures (the Hub den card is lazy).
    const lazyNames = /^(evolution-view|gifting)-/;
    const chunkNames = byExtension(listFiles(distDir), ".js").map((file) => path.basename(file));
    expect(chunkNames.some((name) => name.startsWith("evolution-view-"))).toBe(true);
    expect(chunkNames.some((name) => name.startsWith("den-story-"))).toBe(true);
    for (const closure of [side.files, hub.files, firstPaint("background.js").files]) {
      expect(closure.some((file) => lazyNames.test(path.basename(file)))).toBe(false);
    }
    for (const closure of [hub.files, firstPaint("background.js").files]) {
      expect(closure.some((file) => path.basename(file).startsWith("den-story-"))).toBe(false);
    }
  });

  it("ships no WebGPU renderer chunk (the map runs on WebGL, ADR-0270)", () => {
    const names = byExtension(listFiles(distDir), ".js").map((file) => path.basename(file));
    expect(names.some((name) => name.startsWith("WebGPURenderer-"))).toBe(false);
    expect(names.some((name) => name.startsWith("WebGLRenderer-"))).toBe(true);
  });

  it("copies the source manifest verbatim", () => {
    const source = JSON.parse(
      readFileSync(path.join(extensionRoot, "public/manifest.json"), "utf8"),
    );
    const built = JSON.parse(readFileSync(path.join(distDir, "manifest.json"), "utf8"));
    expect(built).toEqual(source);
  });
});
