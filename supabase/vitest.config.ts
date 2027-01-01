import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // PGlite migrations and the land-mask setup in test/blight.test.ts take
    // longer than the defaults (5 s test, 10 s hook) on a busy CI runner
    // (ADR-0252). Same 20 s cap as the extension and shared suites.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
