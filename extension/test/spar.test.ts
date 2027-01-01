import {
  BATTLE_CONTENT_VERSION,
  baseTypes,
  computeStats,
  defaultLoadout,
  parseOrders,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature, DenGuard } from "../src/api";
import {
  buildAttackerCombatant,
  buildGhostCombatant,
  SPAR_GHOST_LEVEL,
  sparAgainstGuards,
  sparFromSnapshot,
} from "../src/spar";
import {
  buildGhostSnapshot,
  readGhostSnapshot,
  SPAR_GHOST_SNAPSHOT_VERSION,
} from "../src/spar-ghost";

const FIELD = {
  biome: "swamp" as const,
  weather: "clear",
  phase: "day" as const,
  homeground: "swamp" as const,
};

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
    genes: "8888888",
    temperament: "steady",
    xp: xpForLevel(20),
    tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
    tpUnspent: 0,
    loadout: ["maul", "tackle", "brace"],
    // Taught by scrolls so the fixture knows them (loadouts are known-only, ADR-0195).
    taught: ["maul", "tackle", "brace"],
    ...over,
  };
}

function guard(over: Partial<DenGuard> = {}): DenGuard {
  return {
    creatureId: "g1",
    playerId: "p1",
    speciesId: "bognewt",
    postedAt: "2027-01-01T00:00:00.000Z",
    ...over,
  };
}

describe("client-side sparring vs den ghosts (ADR-0117)", () => {
  it("builds an owned attacker combatant with stats, loadout, item and effective orders", () => {
    const c = creature({ heldItem: "storm-totem", orders: { rules: [{ do: "brace" }] } });
    const combatant = buildAttackerCombatant(c);
    expect(combatant.id).toBe("c1");
    expect(combatant.ownerId).toBe("u1");
    expect(combatant.level).toBe(20);
    expect(combatant.types).toEqual([...(baseTypes("bognewt") ?? [])]);
    expect(combatant.techniques).toEqual(["maul", "tackle", "brace"]);
    expect(combatant.item).toBe("storm-totem");
    expect(combatant.orders).toEqual({ rules: [{ do: "brace" }] });
    const expected = computeStats({
      speciesId: "bognewt",
      genes: { vigor: 8, stamina: 8, bite: 8, guard: 8, spark: 8, ward: 8, wits: 8 },
      temperament: "steady",
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      level: 20,
    });
    expect(combatant.stats).toEqual(expected);

    const auto = buildAttackerCombatant(creature({ loadout: ["patch", "tackle"] }));
    const parsedAuto = parseOrders(auto.orders);
    expect(parsedAuto.ok).toBe(true);
    if (parsedAuto.ok) {
      expect(parsedAuto.orders.rules.length).toBeGreaterThan(0);
    }
    expect(auto.item).toBeUndefined();
  });

  it("builds a ghost combatant from a scouted guard species with default AI", () => {
    const ghost = buildGhostCombatant(guard());
    expect(ghost.id).toBe("ghost:g1");
    expect(ghost.speciesId).toBe("bognewt");
    expect(ghost.level).toBe(SPAR_GHOST_LEVEL);
    expect(ghost.techniques).toEqual(defaultLoadout("bognewt"));
    expect(ghost.orders).toBeUndefined();
    expect(ghost.types).toEqual([...(baseTypes("bognewt") ?? [])]);
    expect(ghost.stats.vigor).toBeGreaterThan(0);
  });

  it("returns friendly errors when there is no squad or no scouted guards", () => {
    expect(sparAgainstGuards([], [guard()], { seed: "s", field: FIELD })).toMatchObject({
      ok: false,
      text: "Practice fight: you need a healthy creature first.",
    });
    expect(sparAgainstGuards([creature()], [], { seed: "s", field: FIELD })).toMatchObject({
      ok: false,
      text: "Practice fight: scout the den first.",
    });
  });

  it("simulates locally, deterministically, with no server writes", () => {
    const attackers = [
      creature({ id: "c1", loadout: ["maul", "tackle", "brace"] }),
      creature({ id: "c2", speciesId: "glowmoth", loadout: ["prism-beam", "tackle"] }),
    ];
    const guards = [guard(), guard({ creatureId: "g2", playerId: "p2", speciesId: "glowmoth" })];
    const first = sparAgainstGuards(attackers, guards, { seed: "spar-seed", field: FIELD });
    const second = sparAgainstGuards(attackers, guards, { seed: "spar-seed", field: FIELD });
    expect(first).toEqual(second);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.turns).toBeGreaterThanOrEqual(1);
      expect(first.turns).toBeLessThanOrEqual(12);
      expect(first.winner === "attacker" || first.winner === "defender").toBe(true);
      expect(first.text).toContain("Practice fight vs 2 guards:");
      expect(first.text).toMatch(/turn(s)?\./);
    }

    const one = sparAgainstGuards([creature()], [guard()], { seed: "spar-one", field: FIELD });
    expect(one.ok).toBe(true);
    if (one.ok) {
      expect(one.text).toContain("Practice fight vs the guard:");
    }
  });

  it("caps both sides at three creatures for a spar", () => {
    const attackers = [1, 2, 3, 4].map((n) => creature({ id: `c${n}` }));
    const guards = [1, 2, 3, 4].map((n) =>
      guard({ creatureId: `g${n}`, playerId: `p${n}`, speciesId: "glowmoth" }),
    );
    const result = sparAgainstGuards(attackers, guards, { seed: "spar-cap", field: FIELD });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toContain("Practice fight vs 3 guards:");
      expect(result.knockedOut.length).toBeLessThanOrEqual(6);
    }
  });
});

describe("ghost snapshots for sparring (backlog B-23, ADR-0410)", () => {
  it("stores a snapshot with the snapshot and battle content versions", () => {
    const snapshot = buildGhostSnapshot(
      "wilds:swamp:abc",
      [guard()],
      "2027-01-01T00:00:00.000Z",
      "battle-v2:techniques-80",
    );
    expect(snapshot.version).toBe(SPAR_GHOST_SNAPSHOT_VERSION);
    expect(snapshot.contentVersion).toBe("battle-v2:techniques-80");
    expect(snapshot.denKey).toBe("wilds:swamp:abc");
    expect(snapshot.guards).toEqual([guard()]);
    const read = readGhostSnapshot(snapshot, "battle-v2:techniques-80");
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.snapshot.guards).toEqual([guard()]);
    }
  });

  it("refuses a snapshot taken under older battle data and says what to do", () => {
    const snapshot = buildGhostSnapshot("den", [guard()], "2027-01-01T00:00:00.000Z", "old");
    const read = readGhostSnapshot(snapshot, "new");
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toBe("stale");
      expect(read.text).toContain("Scout the den again");
    }
  });

  it("refuses a snapshot from another snapshot version", () => {
    const snapshot = { ...buildGhostSnapshot("den", [guard()]), version: 99 };
    const read = readGhostSnapshot(snapshot);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toBe("unsupported");
    }
  });

  it("refuses a missing or damaged snapshot", () => {
    expect(readGhostSnapshot(null)).toMatchObject({ ok: false, reason: "missing" });
    expect(readGhostSnapshot(undefined)).toMatchObject({ ok: false, reason: "missing" });
    expect(
      readGhostSnapshot({
        version: 1,
        contentVersion: BATTLE_CONTENT_VERSION,
        denKey: "d",
        guards: [{ creatureId: "g1" }],
      }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(
      readGhostSnapshot({
        version: 1,
        contentVersion: BATTLE_CONTENT_VERSION,
        denKey: "d",
        guards: [],
      }),
    ).toMatchObject({ ok: false, reason: "invalid" });
    expect(readGhostSnapshot("not a snapshot")).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("will not spar against a stale snapshot, and spars against a fresh one", () => {
    const stale = buildGhostSnapshot("den", [guard()], "2027-01-01T00:00:00.000Z", "old");
    const refused = sparFromSnapshot([creature()], stale, { seed: "spar-stale", field: FIELD });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toContain("Scout the den again");
    }
    const fresh = buildGhostSnapshot("den", [guard()]);
    const played = sparFromSnapshot([creature()], fresh, { seed: "spar-fresh", field: FIELD });
    expect(played.ok).toBe(true);
    if (played.ok) {
      expect(played.text).toContain("Practice fight vs the guard:");
    }
  });
});
