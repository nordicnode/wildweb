import { describe, expect, it } from "vitest";
import worldJson from "../../data/world.json";
import { BIOMES } from "../src/constants";
import { getBase } from "../src/creature-parts";
import { DEX_SPECIES_IDS } from "../src/creature-species";
import { ENCOUNTER, RARITY_TIERS, rollSpawn, SPAWN_TABLES, spawnSeed } from "../src/encounter";
import { SPECIES } from "../src/species";
import type { BiomeId } from "../src/types";
import {
  CLOCK_OFFSETS,
  HOUR_MS,
  PHASE_IDS,
  PHASES,
  type PhaseId,
  parsePulse,
  phaseAt,
  phaseAtHour,
  phasesAt,
  rollWeather,
  rollWorldSpawn,
  spawnModifiersFor,
  WEATHER_ICONS,
  WEATHER_TABLES,
  type WorldPulse,
  weatherAt,
  weatherBattleModifier,
  weatherBlock,
  worldHour,
  worldSpawnModifiers,
} from "../src/world";
import { WORLD_BIOMES } from "../src/worldmap";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const HOUR = worldHour(Date.UTC(2027, 0, 1, 12, 30));
const PLAYER = "11111111-1111-4111-8111-111111111111";

function hex(i: number): string {
  // Deterministic, well-mixed 32-hex seeds for tests.
  let out = "";
  let x = (i + 1) * 2654435761;
  for (let k = 0; k < 4; k++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    out += x.toString(16).padStart(8, "0");
  }
  return out;
}

function pulse(hour: number, seed = hex(hour), prev = hex(hour + 7)): WorldPulse {
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

describe("biome clock", () => {
  it("runs a 6-hour web day: dawn 1h, day 2h, dusk 1h, night 2h", () => {
    const counts: Record<PhaseId, number> = { dawn: 0, day: 0, dusk: 0, night: 0 };
    for (let h = 0; h < 6; h++) {
      counts[phaseAtHour("swamp", HOUR + h)] += 1;
    }
    expect(counts).toEqual({ dawn: 1, day: 2, dusk: 1, night: 2 });
    for (const biome of BIOME_IDS) {
      for (let h = 0; h < 48; h++) {
        expect(phaseAtHour(biome, HOUR + h)).toBe(phaseAtHour(biome, HOUR + h + 6));
      }
    }
  });

  it("staggers biomes by one hour each: exactly two at night, every hour", () => {
    for (let h = -500; h < 500; h++) {
      const phases = BIOME_IDS.map((biome) => phaseAtHour(biome, HOUR + h));
      const count = (p: PhaseId) => phases.filter((x) => x === p).length;
      expect(count("night")).toBe(2);
      expect(count("day")).toBe(2);
      expect(count("dawn")).toBe(1);
      expect(count("dusk")).toBe(1);
    }
    expect(WORLD_BIOMES.map((b) => CLOCK_OFFSETS[b])).toEqual([0, 1, 2, 3, 4, 5]);
    // Each biome reaches dawn one hour after the one before it.
    const dawnHour = (biome: BiomeId) => {
      for (let h = 0; h < 6; h++) {
        if (phaseAtHour(biome, h * 1) === "dawn") return h;
      }
      return -1;
    };
    expect(WORLD_BIOMES.map(dawnHour)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("holds the invariant at arbitrary millisecond times, including negative hours", () => {
    for (const t of [0, 1, HOUR_MS - 1, -1, 1_800_000_123_456, 1_234_567_890_123]) {
      const phases = Object.values(phasesAt(t));
      expect(phases.filter((p) => p === "night")).toHaveLength(2);
    }
  });

  it("reports when the phase started and ends, and what comes next", () => {
    const start = HOUR * HOUR_MS;
    for (const biome of BIOME_IDS) {
      const info = phaseAt(biome, start + 25 * 60 * 1000);
      expect(info.phase).toBe(phaseAtHour(biome, HOUR));
      expect(info.startsAt).toBeLessThanOrEqual(start);
      expect(info.endsAt).toBeGreaterThan(start);
      expect(phaseAtHour(biome, worldHour(info.startsAt))).toBe(info.phase);
      expect(phaseAtHour(biome, worldHour(info.startsAt) - 1)).not.toBe(info.phase);
      expect(phaseAtHour(biome, worldHour(info.endsAt))).toBe(info.next);
      expect(info.next).not.toBe(info.phase);
      const hours = (info.endsAt - info.startsAt) / HOUR_MS;
      expect(hours).toBe(info.phase === "day" || info.phase === "night" ? 2 : 1);
    }
  });
});

describe("world.json", () => {
  it("names every phase", () => {
    expect(Object.keys(worldJson.phases).sort()).toEqual([...PHASE_IDS].sort());
    for (const id of PHASE_IDS) {
      expect(PHASES[id].name.length).toBeGreaterThan(0);
    }
  });

  it("has a weather table for each biome: three or more common weathers and one signature", () => {
    expect(Object.keys(WEATHER_TABLES).sort()).toEqual([...BIOME_IDS].sort());
    for (const biome of BIOME_IDS) {
      const table = WEATHER_TABLES[biome];
      const signatures = table.filter((w) => w.signature);
      expect(signatures, biome).toHaveLength(1);
      expect(table.filter((w) => !w.signature).length).toBeGreaterThanOrEqual(3);
      expect(new Set(table.map((w) => w.id)).size).toBe(table.length);
      for (const w of table) {
        expect(WEATHER_ICONS, `${biome}/${w.id}`).toContain(w.icon);
        expect(w.name.length).toBeGreaterThan(0);
        if (w.signature) {
          expect(w.chance).toBeGreaterThan(0);
          expect(w.chance).toBeLessThanOrEqual(0.05);
          expect(w.description).toBeTruthy();
        } else {
          expect(w.weight).toBeGreaterThan(0);
        }
      }
    }
  });

  it("only names known species, tiers and capped multipliers in effects", () => {
    const allMods = [
      ...PHASE_IDS.map((id) => PHASES[id].spawn),
      ...BIOME_IDS.flatMap((b) => WEATHER_TABLES[b].map((w) => w.spawn)),
    ];
    for (const mods of allMods) {
      for (const [tier, value] of Object.entries(mods.tiers ?? {})) {
        expect(RARITY_TIERS).toContain(tier);
        expect(value).toBeGreaterThanOrEqual(0.25);
        expect(value).toBeLessThanOrEqual(5);
      }
      for (const [species, value] of Object.entries(mods.species ?? {})) {
        expect(DEX_SPECIES_IDS).toContain(species);
        expect(value).toBeGreaterThanOrEqual(0.25);
        expect(value).toBeLessThanOrEqual(5);
      }
      if (mods.chance !== undefined) {
        expect(mods.chance).toBeGreaterThan(0);
        expect(mods.chance).toBeLessThanOrEqual(1.5);
      }
    }
  });

  it("keeps battle hooks to one stat within ±10%", () => {
    for (const biome of BIOME_IDS) {
      for (const w of WEATHER_TABLES[biome]) {
        if (!w.battle) continue;
        expect(["vigor", "bite", "guard", "wits"]).toContain(w.battle.stat);
        expect(Math.abs(w.battle.pct)).toBeLessThanOrEqual(10);
        expect(["all", "natives", "attackers", "defenders", ...DEX_SPECIES_IDS]).toContain(
          w.battle.who,
        );
      }
    }
  });
});

describe("weather", () => {
  it("is deterministic for the same pulse", () => {
    const p = pulse(HOUR);
    for (const biome of BIOME_IDS) {
      expect(weatherAt(p, biome)).toEqual(weatherAt(structuredClone(p), biome));
    }
  });

  it("follows the table weights and the signature chance", () => {
    const N = 40_000;
    for (const biome of BIOME_IDS) {
      const table = WEATHER_TABLES[biome];
      const signature = table.find((w) => w.signature);
      const common = table.filter((w) => !w.signature);
      const total = common.reduce((s, w) => s + w.weight, 0);
      const counts = new Map<string, number>();
      for (let i = 0; i < N; i++) {
        const w = rollWeather(biome, hex(i), hex(i + 1_000_003));
        counts.set(w.id, (counts.get(w.id) ?? 0) + 1);
      }
      const sigShare = (counts.get(signature?.id ?? "") ?? 0) / N;
      expect(sigShare, `${biome} signature`).toBeGreaterThan((signature?.chance ?? 0) * 0.7);
      expect(sigShare, `${biome} signature`).toBeLessThan((signature?.chance ?? 0) * 1.3);
      for (const w of common) {
        const expected = (1 - (signature?.chance ?? 0)) * (w.weight / total);
        const share = (counts.get(w.id) ?? 0) / N;
        expect(Math.abs(share - expected), `${biome}/${w.id}`).toBeLessThan(0.02);
      }
    }
  });

  it("persists: consecutive blocks repeat a weather more often than independent rolls", () => {
    // A chain of block seeds, as world_tick writes them (prev = last block's seed).
    let same = 0;
    let sameIndependent = 0;
    const N = 20_000;
    for (let i = 0; i < N; i++) {
      const a = rollWeather("swamp", hex(i), hex(i - 1));
      const b = rollWeather("swamp", hex(i + 1), hex(i));
      const c = rollWeather("swamp", hex(i + 500_000), hex(i + 900_000));
      if (a.id === b.id) same += 1;
      if (a.id === c.id) sameIndependent += 1;
    }
    expect(same / N).toBeGreaterThan(sameIndependent / N + 0.08);
  });

  it("varies by biome within the same pulse", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const p = pulse(HOUR + i * 3);
      seen.add(BIOME_IDS.map((b) => weatherAt(p, b).id).join(","));
    }
    expect(seen.size).toBeGreaterThan(30);
  });
});

describe("world spawns", () => {
  it("mixes the pulse seed into the spawn seed (v3) and keeps v1 without it", () => {
    expect(spawnSeed(PLAYER, "github.com", HOUR)).toBe(`spawn:v1:${PLAYER}:github.com:${HOUR}`);
    expect(spawnSeed(PLAYER, "github.com", HOUR, hex(1))).toBe(
      `spawn:v3:${hex(1)}:${PLAYER}:github.com:${HOUR}`,
    );
  });

  it("is deterministic per pulse and unpredictable across pulse seeds", () => {
    const keys = Array.from({ length: 300 }, (_, i) => `site${i}.example.com`);
    const a = pulse(HOUR, hex(1));
    const b = pulse(HOUR, hex(2), a.state.weather.prev);
    let differ = 0;
    for (const denKey of keys) {
      const input = { playerId: PLAYER, denKey, biome: "caverns" as BiomeId };
      expect(rollWorldSpawn({ ...input, pulse: a })).toEqual(
        rollWorldSpawn({ ...input, pulse: structuredClone(a) }),
      );
      const sa = rollWorldSpawn({ ...input, pulse: a });
      const sb = rollWorldSpawn({ ...input, pulse: b });
      if (JSON.stringify(sa) !== JSON.stringify(sb)) differ += 1;
      if (sa) expect(sa.slot).toBe(HOUR);
    }
    // Same player, den and hour; only the pulse seed differs.
    expect(differ).toBeGreaterThan(100);
  });

  it("grows live spawns on bodies from the biomes of the biome's tables", () => {
    for (const biome of BIOME_IDS) {
      const allowed = new Set(
        RARITY_TIERS.flatMap((t) => SPAWN_TABLES[biome][t]).map((id) => SPECIES[id].nativeBiome),
      );
      for (let i = 0; i < 400; i++) {
        const s = rollWorldSpawn({
          playerId: PLAYER,
          denKey: `k${i}.example.org`,
          biome,
          pulse: pulse(HOUR + i),
        });
        if (s) {
          expect(s.speciesId).toBe(s.genome.body);
          expect(allowed.has(getBase(s.speciesId).biome), `${biome} ${s.speciesId}`).toBe(true);
        }
      }
    }
  });

  it("combines phase and weather multipliers", () => {
    const glowfall = WEATHER_TABLES.caverns.find((w) => w.id === "glowfall") ?? null;
    const mods = spawnModifiersFor("night", glowfall);
    expect(mods.species?.glowmoth).toBeCloseTo(2 * 3);
    expect(mods.tiers?.rare).toBeCloseTo(1.5);
    expect(mods.tiers?.uncommon).toBeCloseTo(1.2);
    expect(spawnModifiersFor("day", null)).toEqual(PHASES.day.spawn);
    const p = pulse(HOUR);
    expect(worldSpawnModifiers(p, "reef")).toEqual(
      spawnModifiersFor(phaseAtHour("reef", HOUR), weatherAt(p, "reef")),
    );
  });

  it("shifts species odds inside a band: nocturnal Glowmoth gains on Bognewt at night", () => {
    // The jungle's uncommon band is bognewt + glowmoth; compare it with and without night.
    const count = (mods: Parameters<typeof rollSpawn>[0]["modifiers"]) => {
      let glow = 0;
      let uncommon = 0;
      for (let i = 0; i < 30_000; i++) {
        const s = rollSpawn({
          playerId: PLAYER,
          denKey: `n${i}.example.net`,
          biome: "jungle",
          slot: HOUR,
          pulseSeed: hex(3),
          ...(mods ? { modifiers: mods } : {}),
        });
        if (s?.rarity === "uncommon") {
          uncommon += 1;
          if (s.speciesId === "glowmoth") glow += 1;
        }
      }
      return glow / uncommon;
    };
    const plain = count(undefined);
    const night = count(spawnModifiersFor("night", null));
    expect(plain).toBeGreaterThan(0.42);
    expect(plain).toBeLessThan(0.58);
    // glowmoth x2 vs bognewt x1.4 -> 2 / 3.4 ≈ 0.59
    expect(night).toBeGreaterThan(0.53);
    expect(night).toBeLessThan(0.65);
  });

  it("raises the rare band under Aurora and caps the spawn chance", () => {
    const aurora = WEATHER_TABLES.highlands.find((w) => w.id === "aurora") ?? null;
    const rareShare = (mods: ReturnType<typeof spawnModifiersFor> | undefined) => {
      let rare = 0;
      let all = 0;
      for (let i = 0; i < 20_000; i++) {
        const s = rollSpawn({
          playerId: PLAYER,
          denKey: `a${i}.example.net`,
          biome: "highlands",
          slot: HOUR,
          pulseSeed: hex(4),
          ...(mods ? { modifiers: mods } : {}),
        });
        if (s) {
          all += 1;
          if (s.rarity === "rare") rare += 1;
        }
      }
      return rare / all;
    };
    expect(rareShare(spawnModifiersFor("day", aurora))).toBeGreaterThan(3 * rareShare(undefined));
    let spawned = 0;
    for (let i = 0; i < 10_000; i++) {
      if (
        rollSpawn({
          playerId: PLAYER,
          denKey: `c${i}.example.net`,
          biome: "bazaar",
          slot: HOUR,
          pulseSeed: hex(5),
          modifiers: { chance: 100 },
        })
      ) {
        spawned += 1;
      }
    }
    expect(spawned / 10_000).toBeGreaterThan(ENCOUNTER.maxSpawnChance - 0.03);
    expect(spawned / 10_000).toBeLessThan(ENCOUNTER.maxSpawnChance + 0.03);
  });
});

describe("battle hook (documented, not applied)", () => {
  it("applies each signature hook to the right combatants only", () => {
    const thunder = WEATHER_TABLES.swamp.find((w) => w.id === "thunderhead");
    const riptide = WEATHER_TABLES.reef.find((w) => w.id === "riptide");
    const storm = WEATHER_TABLES.jungle.find((w) => w.id === "canopy-storm");
    if (!thunder || !riptide || !storm) throw new Error("missing signature weather");
    expect(
      weatherBattleModifier(thunder, { speciesId: "bognewt", side: "defender" }, "swamp"),
    ).toEqual({ stat: "bite", pct: 10 });
    expect(
      weatherBattleModifier(thunder, { speciesId: "glowmoth", side: "defender" }, "swamp"),
    ).toBeNull();
    expect(
      weatherBattleModifier(riptide, { speciesId: "glowmoth", side: "attacker" }, "reef"),
    ).toEqual({ stat: "guard", pct: -10 });
    expect(
      weatherBattleModifier(riptide, { speciesId: "glowmoth", side: "defender" }, "reef"),
    ).toBeNull();
    expect(
      weatherBattleModifier(storm, { speciesId: "canopy-howler", side: "attacker" }, "jungle"),
    ).toEqual({ stat: "vigor", pct: 10 });
    const clear = WEATHER_TABLES.jungle.find((w) => w.id === "clear");
    if (!clear) throw new Error("missing clear");
    expect(
      weatherBattleModifier(clear, { speciesId: "canopy-howler", side: "attacker" }, "jungle"),
    ).toBeNull();
    expect(SPECIES.bognewt.nativeBiome).toBe("swamp");
  });
});

describe("parsePulse", () => {
  it("accepts a well-formed pulse and rejects malformed ones", () => {
    const p = pulse(HOUR);
    expect(parsePulse(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(parsePulse(null)).toBeNull();
    expect(parsePulse({ ...p, seed: "xyz" })).toBeNull();
    expect(parsePulse({ ...p, hour: -1 })).toBeNull();
    expect(parsePulse({ ...p, hour: 1.5 })).toBeNull();
    expect(parsePulse({ ...p, state: { ...p.state, v: 2 } })).toBeNull();
    expect(
      parsePulse({ ...p, state: { ...p.state, weather: { ...p.state.weather, prev: "A" } } }),
    ).toBeNull();
    expect(parsePulse({ ...p, state: { ...p.state, day: null } })).toBeNull();
    const noActivity = { ...p, state: { ...p.state, activity: undefined } };
    expect(parsePulse(noActivity)?.state.activity).toEqual({ attempts: 0, catches: 0 });
  });
});
