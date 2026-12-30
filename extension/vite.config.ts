import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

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
      for (const [suffix, name] of Object.entries(PIXI_EVAL_MODULES)) {
        if (path.endsWith(suffix)) {
          return `export function ${name}() { throw new Error("${name} needs eval; pixi.js/unsafe-eval must be loaded"); }`;
        }
      }
      return null;
    },
  };
}

export default defineConfig({
  root: here("./src"),
  envDir: here("../"),
  publicDir: here("./public"),
  plugins: [pixiNoEval()],
  build: {
    outDir: here("./dist"),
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
