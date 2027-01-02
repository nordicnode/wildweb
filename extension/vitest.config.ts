import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // One production build for the suites that inspect dist/ (see test/global-build.ts).
    globalSetup: ["test/global-build.ts"],
    // The Close-terrain atlas paint test (test/atlas.test.ts) renders whole
    // chunks and takes 5-6 s on a busy CI runner, past vitest's 5 s default
    // (ADR-0252). A generous cap keeps a real hang visible without failing
    // the same test on load alone.
    testTimeout: 20_000,
  },
});
