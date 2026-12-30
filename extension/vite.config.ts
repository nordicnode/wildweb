import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("./src"),
  envDir: here("../"),
  publicDir: here("./public"),
  build: {
    outDir: here("./dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: here("./src/sidepanel.html"),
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
