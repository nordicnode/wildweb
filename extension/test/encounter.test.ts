import {
  baseTypes,
  classifySite,
  DEX_SPECIES_IDS,
  ENCOUNTER,
  encounterSlot,
  founderGenome,
  rollWorldSpawn,
  SPECIES_IDS,
  siteKeyFor,
  validateGenome,
  type WorldPulse,
  weatherBlock,
} from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { type Creature, createApiClient, type DexResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import {
  applyCatchToDex,
  attemptKey,
  catchErrorMessage,
  catchMessage,
  currentSpawn,
  dexRows,
  dexSummary,
  encounterState,
  encounterView,
  firstCatchLine,
} from "../src/encounter";
import { guardChoices, MAX_GUARD_CHOICES } from "../src/flow";
import { jsonResponse } from "./fakes";

const PLAYER = "11111111-1111-4111-8111-111111111111";

function testPulse(hour: number, variant = 0): WorldPulse {
  const seed = ((hour * 31 + variant * 7919) >>> 0).toString(16).padStart(8, "0").repeat(4);
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}
const NOW = Date.UTC(2027, 0, 1, 12, 10);

function emptyDex(): DexResponse {
  return {
    species: DEX_SPECIES_IDS.map((speciesId) => ({
      speciesId,
      seen: false,
      caught: false,
      timesSeen: 0,
      timesCaught: 0,
      owned: 0,
    })),
    seen: 0,
    caught: 0,
    total: DEX_SPECIES_IDS.length,
  };
}

describe("encounterState (real visits and the soft cap, ADR-0043)", () => {
  it("shows nothing until a real visit, then the spawn, tapered past the cap but never gone", async () => {
    const site = classifySite("www.some-knitting-shop.example");
    expect(site).not.toBeNull();
    if (!site) return;
    const siteKey = await siteKeyFor(site);
    let spawnHour = -1;
    for (let h = 0; h < 200 && spawnHour < 0; h++) {
      const at = NOW + h * ENCOUNTER.slotMs;
      if (currentSpawn(PLAYER, site, siteKey, at, testPulse(encounterSlot(at)))) spawnHour = h;
    }
    expect(spawnHour).toBeGreaterThanOrEqual(0);
    const at = NOW + spawnHour * ENCOUNTER.slotMs;
    const pulse = testPulse(encounterSlot(at));
    const base = { playerId: PLAYER, site, siteKey, nowMs: at, pulse };
    expect(encounterState({ ...base, visit: null }).kind).toBe("settling");
    expect(encounterState({ ...base, visit: { creditedToday: false, factor: 1 } }).kind).toBe(
      "settling",
    );
    expect(encounterState({ ...base, visit: { creditedToday: true, factor: 1 } }).kind).toBe(
      "spawn",
    );
    expect(
      encounterState({ ...base, pulse: null, visit: { creditedToday: true, factor: 1 } }).kind,
    ).toBe("pulse");
    // Past the cap, across many hours some spawns still show and some go quiet.
    const kinds = new Set<string>();
    for (let h = 0; h < 400; h++) {
      const t = NOW + h * ENCOUNTER.slotMs;
      kinds.add(
        encounterState({
          ...base,
          nowMs: t,
          pulse: testPulse(encounterSlot(t)),
          visit: { creditedToday: true, factor: 0.2 },
        }).kind,
      );
    }
    expect(kinds.has("spawn")).toBe(true);
    expect(kinds.has("quiet")).toBe(true);
  });
});

describe("currentSpawn (on-device)", () => {
  it("matches the shared spawn for the site's den key, curated and wild", async () => {
    for (const host of ["github.com", "www.some-knitting-shop.example"]) {
      const site = classifySite(host);
      expect(site).not.toBeNull();
      if (!site) {
        continue;
      }
      const denKey = await siteKeyFor(site);
      for (let h = 0; h < 48; h++) {
        const at = NOW + h * ENCOUNTER.slotMs;
        const pulse = testPulse(encounterSlot(at));
        expect(currentSpawn(PLAYER, site, denKey, at, pulse)).toEqual(
          rollWorldSpawn({ playerId: PLAYER, denKey, biome: site.biome, pulse }),
        );
      }
    }
  });

  it("carries the same genome the Worker recomputes from the pulse, den and slot", async () => {
    const site = classifySite("github.com");
    let seen = 0;
    for (let h = 0; h < 200 && site; h++) {
      const at = NOW + h * ENCOUNTER.slotMs;
      const pulse = testPulse(encounterSlot(at));
      const spawn = currentSpawn(PLAYER, site, "github.com", at, pulse);
      if (!spawn) continue;
      seen += 1;
      expect(spawn.speciesId).toBe(spawn.genome.body);
      expect(validateGenome(spawn.genome)).toEqual([]);
      // The genome is grown from (pulse, den, slot) and the spawn's band, never
      // the player: another player meeting the same species and band sees it too.
      const other = currentSpawn(
        "22222222-2222-4222-8222-222222222222",
        site,
        "github.com",
        at,
        pulse,
      );
      if (other && other.rarity === spawn.rarity && other.speciesId === spawn.speciesId) {
        expect(other.genome).toEqual(spawn.genome);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it("shows nothing when signed out, outside the game or without a key", async () => {
    const site = classifySite("github.com");
    const pulse = testPulse(encounterSlot(NOW));
    expect(currentSpawn(null, site, "github.com", NOW, pulse)).toBeNull();
    expect(currentSpawn(PLAYER, null, "github.com", NOW, pulse)).toBeNull();
    expect(currentSpawn(PLAYER, site, null, NOW, pulse)).toBeNull();
  });

  it("shows nothing without this hour's World Pulse (never a stale or missing one)", () => {
    const site = classifySite("github.com");
    const slot = encounterSlot(NOW);
    expect(currentSpawn(PLAYER, site, "github.com", NOW, null)).toBeNull();
    for (let i = 0; i < 200; i++) {
      // A pulse from the previous hour never produces a spawn now.
      expect(
        currentSpawn(PLAYER, site, `s${i}.github.com`, NOW, testPulse(slot - 1, i)),
      ).toBeNull();
    }
  });

  it("changes with the pulse seed: the same site and hour differ across pulses", () => {
    const site = classifySite("github.com");
    const slot = encounterSlot(NOW);
    const outcomes = new Set<string>();
    for (let i = 0; i < 60; i++) {
      outcomes.add(
        JSON.stringify(currentSpawn(PLAYER, site, "github.com", NOW, testPulse(slot, i))),
      );
    }
    expect(outcomes.size).toBeGreaterThan(2);
  });
});

describe("encounterView", () => {
  const spawn = { speciesId: "glowmoth" as const, rarity: "rare" as const, slot: 42 };

  it("offers Catch with the energy cost and a rarity hint", () => {
    const view = encounterView({ spawn, energy: 5, outcome: null, busy: false });
    expect(view).toMatchObject({
      title: "A wild Glowmoth appeared!",
      rarityLabel: "Rare",
      oddsHint: "Hard to catch",
      catchLabel: "Catch",
      catchCost: ENCOUNTER.catchCost,
      canCatch: true,
      note: null,
      look: { speciesId: "glowmoth" },
      speciesLine: "Glowmoth",
      slot: 42,
    });
    expect(
      encounterView({
        spawn: { ...spawn, rarity: "common" },
        energy: 5,
        outcome: null,
        busy: false,
      }).oddsHint,
    ).toBe("Easy to catch");
  });

  it("tags a Scarce or Abundant species and says Scarce pays half XP (ADR-0109)", () => {
    const scarce = encounterView({
      spawn: { ...spawn, abundance: "scarce" },
      energy: 5,
      outcome: null,
      busy: false,
    });
    expect(scarce.speciesLine).toBe("Glowmoth · scarce");
    expect(scarce.abundance).toBe("scarce");
    expect(scarce.oddsHint).toBe("Hard to catch, half the catch reward");
    const plenty = encounterView({
      spawn: { ...spawn, abundance: "abundant" },
      energy: 5,
      outcome: null,
      busy: false,
    });
    expect(plenty.speciesLine).toBe("Glowmoth · abundant");
    expect(plenty.oddsHint).toBe("Hard to catch");
    expect(encounterView({ spawn, energy: 5, outcome: null, busy: false }).abundance).toBeNull();
  });

  it("disables Catch without energy, while busy, and after an attempt", () => {
    const broke = encounterView({ spawn, energy: 0, outcome: null, busy: false });
    expect(broke.canCatch).toBe(false);
    expect(broke.note).toMatch(/Not enough energy/);
    expect(encounterView({ spawn, energy: 5, outcome: null, busy: true }).canCatch).toBe(false);
    const caught = encounterView({ spawn, energy: 5, outcome: "caught", busy: false });
    expect(caught.canCatch).toBe(false);
    expect(caught.note).toBe("Glowmoth joined your team!");
    expect(encounterView({ spawn, energy: 5, outcome: "escaped", busy: false }).note).toMatch(
      /got away/,
    );
    expect(encounterView({ spawn, energy: 5, outcome: "tried", busy: false }).note).toMatch(
      /already tried/,
    );
  });

  it("keys attempts by den key and slot", () => {
    expect(attemptKey("github.com", 7)).toBe("github.com#7");
    expect(attemptKey("github.com", 7)).not.toBe(attemptKey("github.com", 8));
  });

  it("words results and known errors", () => {
    expect(catchMessage({ outcome: "caught", speciesId: "bognewt", rarity: "uncommon" })).toBe(
      "Caught! Uncommon Bognewt added to your team.",
    );
    expect(firstCatchLine("Bognewt")).toBe("Your first wild creature! Bognewt joined your team.");
    expect(catchMessage({ outcome: "escaped", speciesId: "bognewt", rarity: "common" })).toMatch(
      /fled/,
    );
    for (const code of ["no_spawn", "already_attempted", "catch_cap", "roster_full"]) {
      expect(catchErrorMessage(code), code).toBeTruthy();
    }
    expect(catchErrorMessage("insufficient_energy")).toBeNull();
  });
});

describe("encounterView with a genome (ADR-0038)", () => {
  it("names the creature from its genome, tags notable genes and draws the genome", () => {
    const genome = { ...founderGenome("echo-bat"), shiny: true, head: "bognewt" };
    const view = encounterView({
      spawn: { speciesId: "echo-bat", rarity: "rare", slot: 7, genome },
      energy: 5,
      outcome: null,
      busy: false,
    });
    expect(view.look).toEqual({ speciesId: "echo-bat", genome });
    expect(view.speciesLine).toBe("Echo Bat · shiny hybrid");
    // A genome creature shows its body base's types (ADR-0035).
    expect(view.types.map((chip) => chip.id)).toEqual([...(baseTypes("echo-bat") ?? [])]);
    expect(view.types.length).toBeGreaterThan(0);
    expect(view.title).toMatch(/^A wild \w+ appeared!$/);
    const founder = encounterView({
      spawn: { speciesId: "echo-bat", rarity: "rare", slot: 7, genome: founderGenome("echo-bat") },
      energy: 5,
      outcome: "caught",
      busy: false,
    });
    expect(founder.title).toBe("A wild Echo Bat appeared!");
    expect(founder.note).toBe("Echo Bat joined your team!");
    expect(
      catchMessage({
        outcome: "caught",
        speciesId: "echo-bat",
        rarity: "rare",
        genome: founderGenome("echo-bat"),
      }),
    ).toBe("Caught! Rare Echo Bat added to your team.");
  });
});

describe("dex rows", () => {
  it("lists the 44 new base species with names, silhouettes and a drawable look", () => {
    const dex = emptyDex();
    const bat = dex.species.findIndex((entry) => entry.speciesId === "echo-bat");
    dex.species[bat] = {
      ...(dex.species[bat] as DexResponse["species"][number]),
      seen: true,
      caught: true,
    };
    dex.species.push({
      ...(dex.species[0] as DexResponse["species"][number]),
      speciesId: "zz-new",
    });
    const rows = dexRows(dex);
    expect(rows).toHaveLength(50);
    expect(rows.find((row) => row.speciesId === "echo-bat")).toMatchObject({
      label: "Echo Bat",
      state: "caught",
      silhouette: false,
      look: { speciesId: "echo-bat" },
    });
    expect(rows.find((row) => row.speciesId === "crag-eagle")).toMatchObject({
      label: "???",
      silhouette: true,
    });
  });

  it("shows silhouettes and hidden names for unseen species", () => {
    const dex = emptyDex();
    dex.species[0] = { ...(dex.species[0] as DexResponse["species"][number]), seen: true };
    dex.species[2] = {
      ...(dex.species[2] as DexResponse["species"][number]),
      seen: true,
      caught: true,
    };
    const rows = dexRows(dex);
    expect(rows).toHaveLength(50);
    expect(rows.map((row) => row.speciesId).slice(0, 6)).toEqual(SPECIES_IDS);
    expect(rows[0]).toMatchObject({ label: "Bognewt", state: "seen", silhouette: false });
    expect(rows[2]).toMatchObject({ label: "Glowmoth", state: "caught", silhouette: false });
    expect(rows[1]).toMatchObject({ label: "???", state: "unseen", silhouette: true });
    expect(dexRows(null)).toEqual([]);
  });

  it("shows type chips for seen and caught species and hides them for unseen ones", () => {
    const dex = emptyDex();
    dex.species[0] = { ...(dex.species[0] as DexResponse["species"][number]), seen: true };
    const rows = dexRows(dex);
    expect(rows[0]?.types.map((t) => t.id)).toEqual(["mire"]);
    expect(rows[0]?.types[0]).toMatchObject({ name: "Mire", icon: "art/types/mire.png" });
    expect(rows[1]?.types).toEqual([]);
  });

  it("applies a catch locally and recounts", () => {
    const dex = emptyDex();
    const caught = applyCatchToDex(dex, {
      outcome: "caught",
      speciesId: "reef-puffer",
      rarity: "common",
      slot: 1,
      creature: null,
      energy: 11,
      energyUpdatedAt: "x",
    });
    expect(caught).toMatchObject({ seen: 1, caught: 1 });
    expect(caught?.species[3]).toMatchObject({ seen: true, caught: true, timesCaught: 1 });
    const escaped = applyCatchToDex(caught, {
      outcome: "escaped",
      speciesId: "bognewt",
      rarity: "rare",
      slot: 2,
      creature: null,
      energy: 10,
      energyUpdatedAt: "y",
    });
    expect(escaped).toMatchObject({ seen: 2, caught: 1 });
    expect(dexSummary(escaped)).toBe("Dex · 1 caught · 2 seen of 50");
    expect(dexSummary(null)).toBe("Dex");
    expect(applyCatchToDex(null, { outcome: "caught" } as never)).toBeNull();
  });
});

describe("guard choices", () => {
  function creature(id: string, guard: number, status: Creature["status"] = "home"): Creature {
    return {
      id,
      ownerId: PLAYER,
      speciesId: "bognewt",
      stats: { vigor: 1, bite: 1, guard, wits: 1 },
      care: 0,
      careDay: null,
      status,
      koUntil: null,
      createdAt: "x",
    };
  }

  it("caps the list, keeps posted creatures first, then the best guards, KO last", () => {
    const roster = [
      creature("a", 2),
      creature("b", 7, "ko"),
      creature("c", 5),
      creature("d", 1, "posted"),
      ...Array.from({ length: 10 }, (_, i) => creature(`x${i}`, 3)),
    ];
    const picks = guardChoices(roster);
    // O7: the picker lists up to a dozen rows (like the challenge picker),
    // posted first, then healthy by Guard, resting last.
    expect(MAX_GUARD_CHOICES).toBe(12);
    expect(picks).toHaveLength(12);
    expect(picks.map((c) => c.id)).toEqual([
      "d",
      "c",
      "x0",
      "x1",
      "x2",
      "x3",
      "x4",
      "x5",
      "x6",
      "x7",
      "x8",
      "x9",
    ]);
    expect(guardChoices([creature("solo", 1)]).map((c) => c.id)).toEqual(["solo"]);
  });
});

describe("API client: encounters", () => {
  function client(fetchImpl: typeof fetch) {
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    return createApiClient({ apiUrl: "https://api.wildweb.example", auth, fetchImpl });
  }

  it("sends only the site and slot on catch, and reads the dex", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/me/dex")
        ? jsonResponse(emptyDex())
        : jsonResponse({ outcome: "escaped", speciesId: "bognewt", rarity: "common" }),
    );
    const api = client(fetchMock as unknown as typeof fetch);
    await api.catchEncounter("some-knitting-shop.example", 491_000);
    await expect(api.getDex()).resolves.toMatchObject({ total: 50 });
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls[0]?.[0]).toBe("https://api.wildweb.example/encounter/catch");
    expect(calls[0]?.[1].method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({
      site: "some-knitting-shop.example",
      slot: 491_000,
    });
    expect(calls[1]?.[0]).toBe("https://api.wildweb.example/me/dex");
    expect(calls[1]?.[1].method).toBe("GET");
  });
});

describe("first wild creature (onboarding O3, issue #208)", () => {
  it("guarantees the spawn and skips the day's taper while /me says firstWildReady", async () => {
    const site = classifySite("www.some-knitting-shop.example");
    expect(site).not.toBeNull();
    if (!site) return;
    const siteKey = await siteKeyFor(site);
    const pulse = testPulse(encounterSlot(NOW));
    const spawn = currentSpawn(PLAYER, site, siteKey, NOW, pulse, true);
    expect(spawn).not.toBeNull();
    expect(spawn?.firstWild).toBe(true);
    const state = encounterState({
      playerId: PLAYER,
      site,
      siteKey,
      nowMs: NOW,
      pulse,
      visit: { creditedToday: true, factor: 0 },
      firstWild: true,
    });
    expect(state.kind).toBe("spawn");
    if (state.kind === "spawn") {
      expect(state.spawn.firstWild).toBe(true);
    }
    // Without the guarantee the same hour shows no spawn (empty or tapered quiet).
    const plain = encounterState({
      playerId: PLAYER,
      site,
      siteKey,
      nowMs: NOW,
      pulse,
      visit: { creditedToday: true, factor: 0 },
    }).kind;
    expect(["empty", "quiet"]).toContain(plain);
  });

  it("still needs a real visit before the guaranteed creature shows", async () => {
    const site = classifySite("www.some-knitting-shop.example");
    if (!site) return;
    const siteKey = await siteKeyFor(site);
    const state = encounterState({
      playerId: PLAYER,
      site,
      siteKey,
      nowMs: NOW,
      pulse: testPulse(encounterSlot(NOW)),
      visit: { creditedToday: false, factor: 0 },
      firstWild: true,
    });
    expect(state.kind).toBe("settling");
  });

  it("leaves a normal spawn unmarked once the guarantee is spent", async () => {
    const site = classifySite("www.some-knitting-shop.example");
    if (!site) return;
    const siteKey = await siteKeyFor(site);
    const pulse = testPulse(encounterSlot(NOW));
    const spawn = currentSpawn(PLAYER, site, siteKey, NOW, pulse, false);
    expect(spawn?.firstWild).toBeUndefined();
  });
});
