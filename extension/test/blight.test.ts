import {
  BLIGHT,
  blightCells,
  denBlightCell,
  emptyBlightGrid,
  encodeBlightGrid,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { BlightStatusResponse, CleanseResult } from "../src/api";
import {
  blightFogCells,
  cleanseMessage,
  contributionLine,
  coverageLine,
  fogAlpha,
  heartMarkers,
  heartRows,
  nearestLandmarkName,
  siteBlightView,
} from "../src/blight";
import { encounterView } from "../src/encounter";

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 4, 10, 30);
const HOUR_INDEX = Math.floor(NOW / HOUR);
const SEED = "0123456789abcdef0123456789abcdef";
// Landmark dens have hand-placed positions, so their cells do not depend on any RNG.
const SITE = "github.com";
const SITE_CELL = denBlightCell(SITE) as number;

function pulse(
  cells: number[],
  hearts: Array<{ id: number; cell: number; hp: number; maxHp: number }> = [],
): WorldPulse {
  const grid = emptyBlightGrid();
  for (const c of cells) grid[c] = 1;
  return {
    hour: HOUR_INDEX,
    seed: SEED,
    state: {
      v: 1,
      weather: { block: Math.floor(HOUR_INDEX / 3), seed: SEED, prev: SEED },
      day: { index: Math.floor(HOUR_INDEX / 24), seed: SEED },
      activity: { attempts: 0, catches: 0 },
      blight: { grid: encodeBlightGrid(grid), cells: cells.length, week: 2974, hearts },
    },
  };
}

function cleanseResult(over: Partial<CleanseResult>): CleanseResult {
  return {
    outcome: "cleansed",
    cell: SITE_CELL,
    points: 1,
    needed: 3,
    clearsAt: (HOUR_INDEX + 1) * HOUR,
    heart: null,
    damage: 0,
    rewarded: 0,
    reward: null,
    energy: 10,
    energyUpdatedAt: new Date(NOW).toISOString(),
    ...over,
  };
}

describe("site Blight view", () => {
  it("offers Cleanse on a Blighted site and nothing on a clear one", () => {
    const dirty = siteBlightView({
      pulse: pulse([SITE_CELL]),
      denKey: SITE,
      energy: 12,
      nowMs: NOW,
    });
    expect(dirty).toMatchObject({ cell: SITE_CELL, blighted: true, heart: null, canCleanse: true });
    expect(dirty?.cleanseLabel).toBe("Cleanse");
    expect(dirty?.cleanseCost).toBe(BLIGHT.cleanseCost);
    const clear = siteBlightView({ pulse: pulse([]), denKey: SITE, energy: 12, nowMs: NOW });
    expect(clear).toMatchObject({ blighted: false, canCleanse: false });
  });

  it("disables Cleanse without energy or while busy", () => {
    expect(
      siteBlightView({ pulse: pulse([SITE_CELL]), denKey: SITE, energy: 1, nowMs: NOW })
        ?.canCleanse,
    ).toBe(false);
    expect(
      siteBlightView({
        pulse: pulse([SITE_CELL]),
        denKey: SITE,
        energy: 12,
        nowMs: NOW,
        busy: true,
      })?.canCleanse,
    ).toBe(false);
  });

  it("turns into a heart strike when a live heart sits on the site's cell", () => {
    const view = siteBlightView({
      pulse: pulse([SITE_CELL], [{ id: 9, cell: SITE_CELL, hp: 120, maxHp: 300 }]),
      denKey: SITE,
      energy: 12,
      nowMs: NOW,
    });
    expect(view?.heart).toEqual({ id: 9, hp: 120, maxHp: 300 });
    expect(view?.cleanseLabel).toContain("Strike");
  });

  it("shows nothing without this hour's pulse, a den key, or a Blight grid", () => {
    expect(
      siteBlightView({ pulse: pulse([SITE_CELL]), denKey: SITE, energy: 12, nowMs: NOW + HOUR }),
    ).toBeNull();
    expect(
      siteBlightView({ pulse: pulse([SITE_CELL]), denKey: null, energy: 12, nowMs: NOW }),
    ).toBeNull();
    const bare = pulse([]);
    delete bare.state.blight;
    expect(siteBlightView({ pulse: bare, denKey: SITE, energy: 12, nowMs: NOW })).toBeNull();
  });
});

describe("cleanse feedback", () => {
  it("counts points toward clearing the cell", () => {
    expect(cleanseMessage(cleanseResult({ points: 1 }))).toBe(
      "Cleansed 1 / 3. 2 more cleanses to clear it.",
    );
    expect(cleanseMessage(cleanseResult({ points: 2 }))).toBe(
      "Cleansed 2 / 3. 1 more cleanse to clear it.",
    );
    expect(cleanseMessage(cleanseResult({ points: 3 }))).toContain("at the top of the next hour");
  });

  it("reports heart strikes and a heart breaking", () => {
    const heart = {
      id: 1,
      cell: 5,
      biome: "caverns" as const,
      hp: 90,
      maxHp: 300,
      defeatedAt: null,
    };
    expect(
      cleanseMessage(cleanseResult({ outcome: "struck", heart, damage: 10, points: null })),
    ).toBe("You struck the Heart for 10. 90 / 300 HP left.");
    const broken = cleanseMessage(
      cleanseResult({
        outcome: "struck",
        heart: { ...heart, hp: 0, defeatedAt: new Date(NOW).toISOString() },
        damage: 10,
        rewarded: 4,
        reward: { eggSpeciesId: "glowmoth", energyRefill: true },
      }),
    );
    expect(broken).toContain("breaks");
    expect(broken).toContain("egg");
  });
});

describe("Blight panel rows", () => {
  const status: BlightStatusResponse = {
    week: 2974,
    hearts: [
      {
        id: 2,
        cell: SITE_CELL,
        biome: "caverns",
        hp: 0,
        maxHp: 300,
        defeatedAt: "x",
        contributors: 5,
        myDamage: 30,
        rewarded: true,
      },
      {
        id: 3,
        cell: SITE_CELL,
        biome: "caverns",
        hp: 150,
        maxHp: 300,
        defeatedAt: null,
        contributors: 2,
        myDamage: 0,
        rewarded: false,
      },
    ],
    me: { cleanses: 4, cellPoints: 1, heartDamage: 30, today: 2 },
    coverage: { cells: 100, land: 784, pct: 12.8 },
    rules: { cost: 2, cellClearPoints: 3, heartDamage: 10, dailyCap: 40 },
  };

  it("lists live hearts first with HP shares and the player's part", () => {
    const rows = heartRows(status);
    expect(rows.map((r) => r.id)).toEqual([3, 2]);
    expect(rows[0]).toMatchObject({
      hpShare: 0.5,
      broken: false,
      mine: "You haven't struck this one yet.",
    });
    expect(rows[1]).toMatchObject({ hpShare: 0, broken: true });
    expect(rows[1]?.mine).toContain("earned the reward");
    expect(rows[0]?.title).toBe(`Heart of the Caverns, near ${nearestLandmarkName(SITE_CELL)}`);
    expect(nearestLandmarkName(SITE_CELL)).toBe("Forkdeep");
  });

  it("writes the coverage and contribution lines", () => {
    expect(coverageLine(100, 784)).toBe(
      "12.8% of the land is Blighted. The web is pushing the Blight back.",
    );
    expect(coverageLine(150, 784)).toContain("winning ground");
    expect(contributionLine(status.me)).toContain("4 cleanses");
    expect(contributionLine({ cleanses: 0, cellPoints: 0, heartDamage: 0, today: 0 })).toContain(
      "haven't",
    );
  });
});

describe("Hub map Blight overlay", () => {
  it("draws one fog cell per Blighted cell, deeper where it is surrounded", () => {
    const land = blightCells().land;
    const grid = emptyBlightGrid();
    const centre = land.find(
      (c) =>
        land.includes(c - 1) &&
        land.includes(c + 1) &&
        land.includes(c - 64) &&
        land.includes(c + 64),
    ) as number;
    for (const c of [centre, centre - 1, centre + 1, centre - 64, centre + 64]) grid[c] = 1;
    const cells = blightFogCells(grid);
    expect(cells).toHaveLength(5);
    expect(cells.find((c) => c.cell === centre)?.depth).toBe(4);
    expect(cells.find((c) => c.cell === centre - 1)?.depth).toBe(1);
    expect(cells.find((c) => c.cell === centre)).toMatchObject({
      x: (centre % 64) * 4,
      y: Math.floor(centre / 64) * 4,
    });
    expect(blightFogCells(null)).toEqual([]);
  });

  it("animates the fog gently and holds it still under reduced motion", () => {
    const cell = { cell: 100, x: 0, y: 0, depth: 2 };
    const values = [0, 600, 1200, 1800].map((t) => fogAlpha(cell, t));
    for (const v of values) {
      expect(v).toBeGreaterThan(0.2);
      expect(v).toBeLessThan(0.7);
    }
    expect(new Set(values).size).toBeGreaterThan(1);
    expect(fogAlpha(cell, 0, true)).toBe(fogAlpha(cell, 999, true));
  });

  it("places heart markers at their cell centres with HP bars", () => {
    const markers = heartMarkers([{ id: 1, cell: 65, hp: 75, maxHp: 300 }]);
    expect(markers).toEqual([
      { id: 1, x: 6, y: 6, hpShare: 0.25, broken: false, label: "75 / 300" },
    ]);
  });
});

describe("Blighted encounters", () => {
  it("names the Blighted variant and warns that it is harder to catch", () => {
    const spawn = { speciesId: "glowmoth" as const, rarity: "common" as const, slot: HOUR_INDEX };
    const plain = encounterView({ spawn, energy: 12, outcome: null, busy: false });
    const blighted = encounterView({
      spawn: { ...spawn, blighted: true },
      energy: 12,
      outcome: null,
      busy: false,
    });
    expect(plain.blighted).toBe(false);
    expect(blighted.blighted).toBe(true);
    expect(blighted.title).toContain("Blighted");
    expect(blighted.oddsHint).toContain("Blighted");
  });
});
