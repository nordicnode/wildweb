import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { toFirefoxManifest } from "./build/firefox-manifest.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// PixiJS v8 builds some per-shader helpers with `new Function`, which the MV3
// extension CSP forbids. `import "pixi.js/unsafe-eval"` (in src/hub/map.ts)
// replaces every one of them with a plain polyfill at runtime, so the original
// generators are dead code. This plugin swaps those modules for stubs so the
// shipped bundle contains no eval-style code at all (ADR-0028). If Pixi ever
// reached a stub, it would throw instead of evaluating code.
const PIXI_EVAL_MODULES: Record<string, string> = {
  "rendering/renderers/gl/shader/GenerateShaderSyncCode.mjs": "generateShaderSyncCode",
  "rendering/renderers/gl/shader/utils/generateUniformsSync.mjs": "generateUniformsSync",
  "rendering/renderers/shared/shader/utils/compileBufferSync.mjs": "compileBufferSync",
  "scene/particle-container/shared/utils/generateParticleUpdateFunction.mjs":
    "generateParticleUpdateFunction",
};
const PIXI_EVAL_PROBE = "utils/browser/unsafeEvalSupported.mjs";
// Pixi's auto-detection order is webgl, webgpu, canvas. The map has always run on
// WebGL, so the WebGPU renderer (59 kB plus its helpers) is dead weight in the
// bundle: its branch is switched off at build time (ADR-0270). Without WebGL,
// Pixi still falls back to the canvas renderer as before.
const PIXI_AUTO_DETECT = "rendering/renderers/autoDetectRenderer.mjs";
const PIXI_AUTO_DETECT_WEBGPU = 'rendererType === "webgpu" && await isWebGPUSupported()';

export function pixiNoEval(): Plugin {
  return {
    name: "wildweb-pixi-no-eval",
    enforce: "pre",
    load(id) {
      const path = id.split("?")[0]?.replaceAll("\\", "/") ?? "";
      if (!path.includes("/pixi.js/lib/")) {
        return null;
      }
      if (path.endsWith(PIXI_EVAL_PROBE)) {
        return "export function unsafeEvalSupported() { return false; }";
      }
      if (path.endsWith(PIXI_AUTO_DETECT)) {
        const source = readFileSync(path, "utf8");
        if (!source.includes(PIXI_AUTO_DETECT_WEBGPU)) {
          throw new Error("pixi autoDetectRenderer changed; re-check the WebGPU branch");
        }
        return source.replace(PIXI_AUTO_DETECT_WEBGPU, "false");
      }
      for (const [suffix, name] of Object.entries(PIXI_EVAL_MODULES)) {
        if (path.endsWith(suffix)) {
          return `export function ${name}() { throw new Error("${name} needs eval; pixi.js/unsafe-eval must be loaded"); }`;
        }
      }
      return null;
    },
  };
}

// WILDWEB_BROWSER=firefox builds the same bundle into dist-firefox/ with the
// Firefox manifest derived from public/manifest.json (ADR-0032). Anything else
// is the Chrome/Edge build into dist/.
const firefox = process.env.WILDWEB_BROWSER === "firefox";

// Rewrites the copied public/manifest.json into the Firefox manifest after the
// bundle is written, so code and assets stay byte-for-byte the Chrome build's.
export function firefoxManifest(): Plugin {
  let outDir = "";
  return {
    name: "wildweb-firefox-manifest",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const file = join(outDir, "manifest.json");
      const base = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, `${JSON.stringify(toFirefoxManifest(base), null, 2)}\n`);
    },
  };
}

// Content hash of everything a creature sprite is composed from: the shared
// creature-*.ts sources and the parts atlas. It versions the on-device sprite
// cache (ADR-0080), so a change to the creature art drops stale bakes by itself.
export function creatureArtHash(): string {
  const hash = createHash("sha256");
  const shared = here("../shared/src");
  for (const file of readdirSync(shared)
    .filter((f) => /^creature-.*\.ts$/.test(f))
    .sort()) {
    hash.update(file).update(readFileSync(join(shared, file)));
  }
  hash.update(readFileSync(here("./public/art/parts/creature-parts.png")));
  return hash.digest("hex").slice(0, 12);
}

export default defineConfig({
  root: here("./src"),
  define: { __CREATURE_ART_HASH__: JSON.stringify(creatureArtHash()) },
  envDir: here("../"),
  publicDir: here("./public"),
  plugins: firefox ? [pixiNoEval(), firefoxManifest()] : [pixiNoEval()],
  // The atlas paint workers (ADR-0044) are bundled as their own ES module
  // files: no blob: URLs and no eval, so they load under the MV3 CSP.
  worker: {
    format: "es",
    rollupOptions: { output: { entryFileNames: "chunks/[name]-[hash].js" } },
  },
  build: {
    outDir: here(firefox ? "./dist-firefox" : "./dist"),
    emptyOutDir: true,
    // PixiJS lives in its own chunk that only the Hub page loads.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: {
        sidepanel: here("./src/sidepanel.html"),
        hub: here("./src/hub.html"),
        background: here("./src/background.ts"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "[name][extname]",
      },
    },
  },
});
