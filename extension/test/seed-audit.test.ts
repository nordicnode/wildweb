import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Deterministic seed audit (backlog B-37, ADR-0480). Every game outcome in
// Wildweb is a pure function of a stored seed through `createRng` in
// shared/src/rng.ts; the only unseeded randomness allowed is the moment a seed
// is minted (a battle seed) or an identifier that is never part of an outcome
// (request ids, nonces, salts, PKCE verifiers, idempotency keys).
//
// This test is the ledger: adding a random source, or a `createRng` call with a
// seed nobody documented, fails here until it is written down.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const ROOTS = ["shared/src", "server/src", "extension/src"];

/** Unseeded random tokens that are allowed, with why each one is not an outcome. */
const UNSEEDED_ALLOWED: Array<{ file: string; token: string; count: number; why: string }> = [
  {
    file: "server/src/app.ts",
    token: "randomUUID",
    count: 2,
    why: "request id for tracing and the CSP nonce; neither reaches a game outcome",
  },
  {
    file: "server/src/challenge.ts",
    token: "getRandomValues",
    count: 1,
    why: "mints the battle seed with randomBattleSeed(); the seed is stored on the battle so a replay is identical",
  },
  {
    file: "extension/src/biome-votes.ts",
    token: "getRandomValues",
    count: 1,
    why: "device salt that groups one player's votes; carries no game outcome",
  },
  {
    file: "extension/src/visits.ts",
    token: "getRandomValues",
    count: 1,
    why: "local visit salt for the real-visit meter; nothing is stored or sent",
  },
  {
    file: "extension/src/pkce.ts",
    token: "getRandomValues",
    count: 1,
    why: "OAuth PKCE code verifier; the browser requirement, never a game value",
  },
  {
    file: "extension/src/pkce.ts",
    token: "randomBytes(",
    count: 1,
    why: "the PKCE verifier generator's byte source (same as above)",
  },
  {
    file: "extension/src/battle-replay.ts",
    token: "randomUUID",
    count: 1,
    why: "idempotency key for one challenge attempt, so a retry never fights twice",
  },
  {
    file: "extension/src/heart-strike.ts",
    token: "randomUUID",
    count: 1,
    why: "idempotency key for one Heart strike attempt",
  },
];

/** Every `createRng` call in game code, with the seed it is given and where that seed comes from. */
const SEED_LEDGER: Array<{ file: string; seed: string; note: string }> = [
  {
    file: "server/src/app.ts",
    seed: "`scout:${gameSeed}:${userId}:${domain}:${nowMs}`",
    note: "Scout egg roll: game seed, player, site and action time",
  },
  {
    file: "server/src/encounters.ts",
    seed: "`${seed}:titanborn`",
    note: "Titanborn roll of a catch, from the stored spawn seed",
  },
  {
    file: "shared/src/battle/v2/engine.ts",
    seed: "`battle:v2:${input.seed}`",
    note: "Battle v2 engine; the battle row stores its seed so a replay is identical",
  },
  {
    file: "shared/src/classify.ts",
    seed: "`biome:v2:${domain}`",
    note: "Device-side biome pick for a curated site",
  },
  {
    file: "shared/src/creature-genome.ts",
    seed: "seed",
    note: "Genome composer, seeded with the creature seed the caller holds",
  },
  {
    file: "shared/src/creature-stats.ts",
    seed: "`inherit:v1:${seed}`",
    note: "Breeding: inherited genes from the breeding seed",
  },
  {
    file: "shared/src/creature-stats.ts",
    seed: "`training:v1:${wildSeed}`",
    note: "Wild training-point roll from the wild seed",
  },
  {
    file: "shared/src/creature-stats.ts",
    seed: "seed",
    note: "Creature stats roll, seeded by the caller (egg or wild seed)",
  },
  {
    file: "shared/src/encounter.ts",
    seed: "`${seed}:roll`",
    note: "Catch roll of an encounter, from the stored spawn seed",
  },
  {
    file: "shared/src/encounter.ts",
    seed: "`first-wild:v1:${spawnSeed(input.playerId, input.denKey, input.slot, input.pulseSeed)}`",
    note: "Guaranteed first wild creature, from that slot spawn seed",
  },
  {
    file: "shared/src/encounter.ts",
    seed: "spawnSeed(input.playerId, input.denKey, input.slot, input.pulseSeed)",
    note: "Wild spawn: player, den, slot and the world pulse seed",
  },
  {
    file: "shared/src/heart-strike.ts",
    seed: "`heart-defenders:v1:${input.heartId}:${input.week}:${input.phase}`",
    note: "Blight Heart defenders: heart, week and phase",
  },
  {
    file: "shared/src/materials.ts",
    seed: "seed",
    note: "Forage roll, seeded per player, site and day by the Worker",
  },
  {
    file: "shared/src/quests.ts",
    seed: "questSeed(input.period, input.seed, input.playerId, null)",
    note: "Quest offer: period, day seed, player and slot",
  },
  {
    file: "shared/src/quests.ts",
    seed: "questSeed(input.period, input.seed, input.playerId, rerolled)",
    note: "Quest reroll: the same seed plus the reroll counter",
  },
  {
    file: "shared/src/sim/battle-bands.ts",
    seed: "`${seedPrefix}:home:${i}`",
    note: "Simulation only: battle bands at home",
  },
  {
    file: "shared/src/sim/battle-bands.ts",
    seed: "`${seedPrefix}:newcomer:${i}`",
    note: "Simulation only: battle bands for a newcomer",
  },
  {
    file: "shared/src/sim/battle-bands.ts",
    seed: "`${seedPrefix}:paid:${i}`",
    note: "Simulation only: battle bands after a paid booster",
  },
  {
    file: "shared/src/sim/battle-bands.ts",
    seed: "`${seedPrefix}:tier:${tier}:${i}`",
    note: "Simulation only: battle bands per tier",
  },
  {
    file: "shared/src/sim/economy.ts",
    seed: "seed",
    note: "Simulation only: economy model, seeded by its caller",
  },
  {
    file: "shared/src/sim/pacing.ts",
    seed: "seed",
    note: "Simulation only: pacing model, seeded by its caller",
  },
  {
    file: "shared/src/sim/streak.ts",
    seed: "seed",
    note: "Simulation only: streak model, seeded by its caller",
  },
  {
    file: "shared/src/starter.ts",
    seed: "`${seed}:species`",
    note: "Starter species pick from the egg seed",
  },
  {
    file: "shared/src/starter.ts",
    seed: "`${seed}:stats`",
    note: "Starter stats roll from the egg seed",
  },
  {
    file: "shared/src/wild-daily.ts",
    seed: "`taper:v1:${playerId}:${siteKey}:${slot}`",
    note: "Daily wild taper: player, site key and slot",
  },
  {
    file: "shared/src/world/featured.ts",
    seed: "`featured:v1:${daySeed}:${biome}`",
    note: "Site of the day: the UTC day seed and the biome",
  },
  {
    file: "shared/src/world/weather.ts",
    seed: "seed",
    note: "Weather roll, seeded with the pulse day seed the caller passes",
  },
  {
    file: "shared/src/worldmap.ts",
    seed: "`den:v2:${seed}:${biome}:${denKey}`",
    note: "Den layout of a site: den key, biome and world seed",
  },
];

const UNSEEDED_PATTERN = /Math\.random|getRandomValues|randomUUID|randomBytes\(/g;

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (name.endsWith(".ts")) {
        files.push(full);
      }
    }
  };
  for (const root of ROOTS) {
    walk(path.join(repoRoot, root));
  }
  return files;
}

function relative(file: string): string {
  return path.relative(repoRoot, file).split(path.sep).join("/");
}

/** The text inside the `createRng(...)` call starting at `open`, with whitespace collapsed. */
function callArgument(text: string, open: number): string {
  let depth = 1;
  let i = open;
  const out: string[] = [];
  while (i < text.length && depth > 0) {
    const ch = text[i] as string;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth > 0) out.push(ch);
    i += 1;
  }
  return out.join("").replace(/\s+/g, " ").trim().replace(/,$/, "");
}

interface CreateRngSite {
  file: string;
  seed: string;
}

function createRngSites(): CreateRngSite[] {
  const sites: CreateRngSite[] = [];
  for (const file of sourceFiles()) {
    const rel = relative(file);
    if (rel === "shared/src/rng.ts") {
      continue;
    }
    const text = readFileSync(file, "utf8");
    for (let at = text.indexOf("createRng("); at !== -1; at = text.indexOf("createRng(", at + 1)) {
      sites.push({ file: rel, seed: callArgument(text, at + "createRng(".length) });
    }
  }
  return sites.sort((a, b) => `${a.file}${a.seed}`.localeCompare(`${b.file}${b.seed}`));
}

describe("deterministic seed audit (ADR-0480)", () => {
  it("never calls Math.random in game code", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles()) {
      const text = readFileSync(file, "utf8");
      if (text.includes("Math.random")) {
        offenders.push(relative(file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("allows only the documented unseeded random sources, with their reasons", () => {
    const found = new Map<string, number>();
    for (const file of sourceFiles()) {
      const rel = relative(file);
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(UNSEEDED_PATTERN)) {
        const key = `${rel}::${match[0]}`;
        found.set(key, (found.get(key) ?? 0) + 1);
      }
    }
    const allowed = new Map(UNSEEDED_ALLOWED.map((row) => [`${row.file}::${row.token}`, row]));
    for (const [key, count] of found) {
      const row = allowed.get(key);
      expect(
        row,
        `${key} is an unseeded random source: document it in UNSEEDED_ALLOWED`,
      ).toBeDefined();
      expect(count, `${key} count changed`).toBe(row?.count);
    }
    for (const row of UNSEEDED_ALLOWED) {
      expect(row.why.length, `${row.file} needs a reason`).toBeGreaterThan(10);
      expect(
        found.has(`${row.file}::${row.token}`),
        `${row.file} no longer uses ${row.token}`,
      ).toBe(true);
    }
  });

  it("documents the seed of every createRng call", () => {
    const sites = createRngSites();
    const ledger = SEED_LEDGER.map((row) => `${row.file}::${row.seed}`).sort();
    const actual = sites.map((site) => `${site.file}::${site.seed}`).sort();
    expect(actual).toEqual(ledger);
    for (const row of SEED_LEDGER) {
      expect(row.note.length, `${row.file} needs a note`).toBeGreaterThan(10);
    }
  });

  it("gives every fixed seed string a version marker or a documented exception", () => {
    const VERSIONED = /^`?[a-z][a-z0-9-]*:v\d+:/;
    // Seeds that carry their own namespacing without a version marker: a
    // stored seed plus a purpose suffix, or a helper that names the facts.
    const UNVERSIONED_ALLOWED = new Set([
      "`${seed}:roll`",
      "`${seed}:species`",
      "`${seed}:stats`",
      "`${seed}:titanborn`",
      "`${seedPrefix}:home:${i}`",
      "`${seedPrefix}:newcomer:${i}`",
      "`${seedPrefix}:paid:${i}`",
      "`${seedPrefix}:tier:${tier}:${i}`",
      "`scout:${gameSeed}:${userId}:${domain}:${nowMs}`",
    ]);
    for (const row of SEED_LEDGER) {
      if (!row.seed.startsWith("`")) {
        continue;
      }
      const versioned = VERSIONED.test(row.seed);
      const allowed = UNVERSIONED_ALLOWED.has(row.seed);
      expect(
        versioned || allowed,
        `${row.file} seeds with ${row.seed} without a version marker`,
      ).toBe(true);
    }
  });
});
