import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The composer quality gate (test/creature-quality.test.ts) builds 10,000
    // wild genomes and takes more than 5 s on a busy CI runner, past vitest's
    // default. A generous cap keeps a real hang visible without failing the
    // same test on load alone.
    // The 10,000-genome creature-quality sweep (test/creature-quality.test.ts)
    // runs in 5-6 s on a busy CI runner, past vitest's 5 s default (ADR-0252):
    // the same load-shaped timeout as the extension atlas paint test, so the
    // shared suite gets the same 20 s cap.
    testTimeout: 20_000,
  },
});
