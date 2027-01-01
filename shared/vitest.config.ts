import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The composer quality gate (test/creature-quality.test.ts) builds 10,000
    // wild genomes and takes more than 5 s on a busy CI runner, past vitest's
    // default. A generous cap keeps a real hang visible without failing the
    // same test on load alone.
    testTimeout: 20_000,
  },
});
