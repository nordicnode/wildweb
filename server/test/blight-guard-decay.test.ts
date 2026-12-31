import {
  BIOMES,
  type BiomeId,
  blightCells,
  DEN_DECAY_MS,
  decodeBlightGrid,
  denBlightCell,
  isDenBlighted,
  type WorldPulse,
  worldHour,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { MemoryGameRepository } from "./helpers";

// ADR-0110: guards in Blighted dens fade 1.5x faster (half an hour of extra fade each hour).

const START = Date.UTC(2027, 0, 4, 0, 5);
const BIOME_LIST = Object.keys(BIOMES);
const HOUR = 60 * 60 * 1000;

function guardPost(repo: MemoryGameRepository, denDomain: string, postedAt: number, n: number) {
  repo.denGuards.push({
    denDomain,
    creatureId: `c-${n}`,
    playerId: "user-1",
    guardStat: 6,
    postedAt: new Date(postedAt).toISOString(),
  } as never);
}

async function pickDens(repo: MemoryGameRepository) {
  const pulse = await repo.worldTick(START);
  const grid = decodeBlightGrid(pulse?.state.blight?.grid) as Uint8Array;
  const land = new Set(blightCells().land);
  let blighted: string | null = null;
  let clean: string | null = null;
  for (let i = 0; i < 5000 && !(blighted && clean); i++) {
    const biome = BIOME_LIST[i % BIOME_LIST.length] as string;
    const key = `wilds:${biome}:${i.toString(16).padStart(64, "0")}`;
    const cell = denBlightCell(key);
    if (cell === null || !land.has(cell)) continue;
    if (grid[cell] === 1) blighted ??= key;
    else clean ??= key;
  }
  expect(pulse && blighted && clean).toBeTruthy();
  return { pulse, blighted: blighted as string, clean: clean as string };
}

describe("ageBlightedGuards", () => {
  it("moves only Blighted dens' guard posts back by half an hour", async () => {
    const repo = new MemoryGameRepository(() => START);
    const { pulse, blighted, clean } = await pickDens(repo);
    expect(isDenBlighted(pulse, blighted)).toBe(true);
    expect(isDenBlighted(pulse, clean)).toBe(false);
    guardPost(repo, blighted, START, 1);
    guardPost(repo, blighted, START - HOUR, 2);
    guardPost(repo, clean, START, 3);
    expect(await repo.ageBlightedGuards(START)).toBe(2);
    const at = (n: number) =>
      Date.parse(repo.denGuards.find((g) => g.creatureId === `c-${n}`)?.postedAt as string);
    expect(at(1)).toBe(START - HOUR / 2);
    expect(at(2)).toBe(START - HOUR * 1.5);
    expect(at(3)).toBe(START);
  });

  it("places a stable wild den key using the biome stored on its den row (ADR-0135)", async () => {
    const repo = new MemoryGameRepository(() => START);
    const pulse = await repo.worldTick(START);
    const grid = decodeBlightGrid(pulse?.state.blight?.grid) as Uint8Array;
    const land = new Set(blightCells().land);
    let picked: { key: string; biome: BiomeId } | null = null;
    for (let i = 0; i < 5000 && !picked; i++) {
      const biome = BIOME_LIST[i % BIOME_LIST.length] as BiomeId;
      const key = `wilds:${i.toString(16).padStart(64, "0")}`;
      const cell = denBlightCell(key, biome);
      if (cell !== null && land.has(cell) && grid[cell] === 1) picked = { key, biome };
    }
    expect(picked).toBeTruthy();
    if (!picked) return;
    repo.dens.set(picked.key, {
      domain: picked.key,
      biome: picked.biome,
      ownerTribe: "mossborn",
      strength: 0,
      updatedAt: new Date(START).toISOString(),
    });
    guardPost(repo, picked.key, START, 1);
    expect(await repo.ageBlightedGuards(START)).toBe(1);
    expect(Date.parse(repo.denGuards[0]?.postedAt as string)).toBe(START - HOUR / 2);
  });

  it("does nothing when the hour has no pulse", async () => {
    const repo = new MemoryGameRepository(() => START);
    guardPost(repo, "github.com", START, 1);
    expect(await repo.ageBlightedGuards(START + 40 * HOUR)).toBe(0);
    expect(worldHour(START)).toBeGreaterThan(0);
  });

  it("a Blighted guard is gone after 48h of hourly passes, a clean one lasts 72h", async () => {
    const repo = new MemoryGameRepository(() => START);
    const { pulse, blighted, clean } = await pickDens(repo);
    // Hold the Blight still so the den stays in it for the whole stretch.
    for (let h = 0; h <= 48; h++) {
      const hour = worldHour(START + h * HOUR);
      repo.pulses.set(hour, { ...(pulse as WorldPulse), hour });
    }
    guardPost(repo, blighted, START, 1);
    guardPost(repo, clean, START, 2);
    for (let h = 1; h <= 47; h++) {
      await repo.ageBlightedGuards(START + h * HOUR);
    }
    const after47 = await repo.decayDens(START + 47 * HOUR);
    expect(after47.expiredGuards).toBe(0);
    await repo.ageBlightedGuards(START + 48 * HOUR);
    const after48 = await repo.decayDens(START + 48 * HOUR);
    expect(after48.expiredGuards).toBe(1);
    expect(repo.denGuards.map((g) => g.creatureId)).toEqual(["c-2"]);
    expect((await repo.decayDens(START + DEN_DECAY_MS)).expiredGuards).toBe(1);
  });
});
