import { evolutionBranches, xpForLevel } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature } from "../src/api";
import {
  creatureEvolved,
  evolutionNotice,
  evolvedDisplayName,
  evolveHeading,
  evolveLines,
} from "../src/evolve-view";

const BRANCHES = evolutionBranches("bognewt");
const WEATHER = BRANCHES[0];
const PHASE = BRANCHES[1];

function creature(over: Partial<Creature> = {}): Creature {
  return {
    id: "c1",
    ownerId: "u1",
    speciesId: "bognewt",
    stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    xp: 0,
    bond: 0,
    heldItem: null,
    ...over,
  };
}

describe("evolution view text (ADR-0176)", () => {
  it("lists four paths with the reason each is not ready", () => {
    const lines = evolveLines(creature(), { biome: "swamp", weather: "clear", phase: "day" });
    expect(lines).toHaveLength(4);
    expect(lines.every((line) => !line.available)).toBe(true);
    expect(lines[0]?.text).toContain("signature move");
    expect(lines[0]?.text).toContain("Still needs:");
  });

  it("offers the path whose gates are all met right now", () => {
    if (!WEATHER) throw new Error("no branch");
    const ready = creature({ xp: xpForLevel(WEATHER.minLevel), bond: WEATHER.minBond });
    const field = {
      biome: "swamp",
      weather: WEATHER.kind === "weather" ? WEATHER.value : "clear",
      phase: WEATHER.kind === "phase" ? WEATHER.value : "day",
    };
    const lines = evolveLines(ready, field);
    expect(lines.find((line) => line.key === WEATHER.key)?.available).toBe(true);
    expect(lines.find((line) => line.key === WEATHER.key)?.text).toContain("Ready to evolve.");
  });

  it("names the evolved form and the heading", () => {
    if (!PHASE) throw new Error("no branch");
    const evolved = creature({ stage: 1, evolution: PHASE.key });
    expect(creatureEvolved(evolved)).toBe(true);
    expect(evolvedDisplayName(evolved)).toBe(PHASE.name);
    expect(evolveHeading(evolved)).toContain(PHASE.name);
    expect(evolveHeading(creature())).toBe("Evolution paths:");
    expect(evolvedDisplayName(creature())).toBe("Bognewt");
  });

  it("writes the plain-words outcome", () => {
    expect(evolutionNotice("evolved", "Bognewt", "Storm Bognewt")).toContain(
      "evolved into Storm Bognewt",
    );
    expect(evolutionNotice("already_evolved", "Bognewt", "Storm Bognewt")).toContain(
      "already evolved",
    );
  });
});
