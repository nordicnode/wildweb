import type { BattleInputV2, BattleLogV2, BattleResultV2, SideInputV2 } from "./engine";
import { battleDataVersion, simulateBattleV2, toBattleLogV2 } from "./engine";
import type { BattleFieldV2 } from "./field";

// Stored v2 battle snapshot (ADR-0118, design 12.4): like the v1
// StoredBattleInput, battles keep the seed (separately) plus the exact input
// snapshot, never the event log. Replays re-run simulateBattleV2, so a stored
// battle always replays exactly with the data version it was fought under.

export interface StoredBattleInputV2 {
  v: 2;
  dataVersion: string;
  field: BattleFieldV2;
  /** [attacker, defender]. */
  sides: [SideInputV2, SideInputV2];
}

function copySide(side: SideInputV2): SideInputV2 {
  return {
    creatures: side.creatures.map((creature) => ({
      ...creature,
      types: [...creature.types],
      stats: { ...creature.stats },
      techniques: [...creature.techniques],
    })),
    active: [...side.active],
    ...(side.reserve !== undefined ? { reserve: [...side.reserve] } : {}),
    defending: side.defending,
    ...(side.home === true ? { home: true } : {}),
  };
}

export function toStoredBattleInputV2(input: BattleInputV2): StoredBattleInputV2 {
  return {
    v: 2,
    dataVersion: battleDataVersion(input),
    field: { ...input.field },
    sides: [copySide(input.sides[0]), copySide(input.sides[1])],
  };
}

/** Rebuilds the engine input for a stored v2 battle; `seed` is kept on the battle row. */
export function battleInputV2FromStored(seed: string, stored: StoredBattleInputV2): BattleInputV2 {
  if (stored.v !== 2) {
    throw new RangeError("battle v2: stored input version must be 2");
  }
  const input: BattleInputV2 = {
    version: 2,
    mode: "den",
    seed,
    field: { ...stored.field },
    sides: [copySide(stored.sides[0]), copySide(stored.sides[1])],
  };
  if (typeof stored.dataVersion === "string" && stored.dataVersion.length > 0) {
    input.dataVersion = stored.dataVersion;
  }
  return input;
}

/** Re-simulates a stored v2 battle for its replay log (mirrors v1 toBattleLog). */
export function battleLogV2For(seed: string, stored: StoredBattleInputV2): BattleLogV2 {
  const input = battleInputV2FromStored(seed, stored);
  return toBattleLogV2(input, simulateBattleV2(input));
}

/** Exported for tests: result of a stored v2 battle re-simulation. */
export function replayStoredBattleV2(
  seed: string,
  stored: StoredBattleInputV2,
): { input: BattleInputV2; result: BattleResultV2 } {
  const input = battleInputV2FromStored(seed, stored);
  return { input, result: simulateBattleV2(input) };
}
