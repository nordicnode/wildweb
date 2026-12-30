import { describe, expect, it } from "vitest";
import battleSource from "../src/battle.ts?raw";
import challengeSource from "../src/challenge.ts?raw";
import constantsSource from "../src/constants.ts?raw";
import denKeySource from "../src/den-key.ts?raw";
import domainsSource from "../src/domains.ts?raw";
import encounterSource from "../src/encounter.ts?raw";
import energySource from "../src/energy.ts?raw";
import indexSource from "../src/index.ts?raw";
import rngSource from "../src/rng.ts?raw";
import speciesSource from "../src/species.ts?raw";
import starterSource from "../src/starter.ts?raw";
import typesSource from "../src/types.ts?raw";
import worldmapSource from "../src/worldmap.ts?raw";

const sources: Record<string, string> = {
  "battle.ts": battleSource,
  "challenge.ts": challengeSource,
  "constants.ts": constantsSource,
  "den-key.ts": denKeySource,
  "domains.ts": domainsSource,
  "encounter.ts": encounterSource,
  "energy.ts": energySource,
  "index.ts": indexSource,
  "rng.ts": rngSource,
  "species.ts": speciesSource,
  "starter.ts": starterSource,
  "types.ts": typesSource,
  "worldmap.ts": worldmapSource,
};

describe("shared/ stays portable", () => {
  const entries = Object.entries(sources);

  it("has source files to check", () => {
    expect(entries.length).toBeGreaterThanOrEqual(5);
    for (const [name, source] of entries) {
      expect(source.length, name).toBeGreaterThan(0);
    }
  });

  it("imports no DOM globals", () => {
    const forbidden =
      /\b(window|document|navigator|localStorage|sessionStorage|chrome|HTMLElement)\b/;
    for (const [name, source] of entries) {
      expect(source, name).not.toMatch(forbidden);
    }
  });

  it("imports no Node-only APIs", () => {
    const forbidden =
      /(from\s+["']node:[^"']+["']|from\s+["'](fs|path|crypto|os|http|https|child_process|worker_threads)["']|\brequire\s*\(|\bprocess\.|\bBuffer\b|__dirname|__filename)/;
    for (const [name, source] of entries) {
      expect(source, name).not.toMatch(forbidden);
    }
  });

  it("re-exports the full shared surface from index", () => {
    for (const moduleName of [
      "./constants",
      "./domains",
      "./encounter",
      "./energy",
      "./rng",
      "./species",
      "./types",
    ]) {
      expect(indexSource).toContain(`export * from "${moduleName}"`);
    }
  });
});
