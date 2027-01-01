import {
  BATTLE_CONTENT_VERSION,
  type BattleFieldV2,
  type BattleInputV2,
  baseTypes,
  type CombatantV2,
  computeStats,
  defaultLoadout,
  genomeTypes,
  readProgress,
  type Stats7,
  simulateBattleV2,
  speciesBaseStats7,
  speciesName,
  type TypeId,
  xpForLevel,
} from "@wildweb/shared";
import type { Creature, DenGuard } from "./api";
import { creatureLoadout } from "./loadout";
import { creatureOrders } from "./orders";
import { readGhostSnapshot } from "./spar-ghost";

// Free client-side sparring against scouted den ghosts (design 10.3, D5/B3,
// ADR-0117). Pure: no network, no server writes, no KO or rewards. Ghosts use
// the scouted guard species at level 10 with default stats and loadout and the
// default AI (real guard stats, loadout and orders are private).

export const SPAR_GHOST_LEVEL = 10;

const FALLBACK_STATS: Stats7 = {
  vigor: 60,
  stamina: 30,
  bite: 40,
  guard: 40,
  spark: 40,
  ward: 40,
  wits: 40,
};

function typesFor(speciesId: string, genome?: Creature["genome"]): TypeId[] {
  const base = baseTypes(speciesId);
  if (base) {
    return [...base];
  }
  if (genome) {
    const generated = genomeTypes(genome);
    if (generated) {
      return [...generated];
    }
  }
  return ["mire"];
}

function fallbackStats(speciesId: string): Stats7 {
  return speciesBaseStats7(speciesId) ?? { ...FALLBACK_STATS };
}

/** A v2 combatant for a player creature (as owned: no level sync). */
export function buildAttackerCombatant(creature: Creature): CombatantV2 {
  const progress = readProgress({
    ...creature,
    size: typeof creature.genome?.size === "number" ? creature.genome.size : null,
  });
  const stats =
    computeStats({ speciesId: creature.speciesId, ...progress }) ??
    fallbackStats(creature.speciesId);
  const combatant: CombatantV2 = {
    id: creature.id,
    ownerId: creature.ownerId,
    speciesId: creature.speciesId,
    types: typesFor(creature.speciesId, creature.genome),
    level: progress.level,
    stats,
    techniques: creatureLoadout(creature),
    orders: creatureOrders(creature),
  };
  if (creature.heldItem) {
    combatant.item = creature.heldItem;
  }
  return combatant;
}

/** A ghost combatant for a scouted guard: species defaults at level 10, default AI. */
export function buildGhostCombatant(guard: DenGuard): CombatantV2 {
  const progress = readProgress({ xp: xpForLevel(SPAR_GHOST_LEVEL) });
  const stats =
    computeStats({ speciesId: guard.speciesId, ...progress }) ?? fallbackStats(guard.speciesId);
  return {
    id: `ghost:${guard.creatureId}`,
    ownerId: guard.playerId,
    speciesId: guard.speciesId,
    types: typesFor(guard.speciesId),
    level: SPAR_GHOST_LEVEL,
    stats,
    techniques: defaultLoadout(guard.speciesId),
  };
}

export interface SparOptions {
  seed: string;
  field: BattleFieldV2;
}

export type SparOutcome =
  | {
      ok: true;
      winner: "attacker" | "defender";
      turns: number;
      knockedOut: string[];
      text: string;
    }
  | { ok: false; error: string; text: string };

function splitLineup(combatants: CombatantV2[]): {
  creatures: CombatantV2[];
  active: string[];
} {
  const active = combatants.slice(0, 2);
  const reserve = combatants.slice(2);
  return {
    creatures: [...active, ...reserve],
    active: active.map((combatant) => combatant.id),
  };
}

/** Simulates a free spar against ghosts of the scouted den guards. Pure. */
export function sparAgainstGuards(
  attackers: readonly Creature[],
  guards: readonly DenGuard[],
  options: SparOptions,
): SparOutcome {
  const squad = attackers.slice(0, 3);
  if (squad.length === 0) {
    return {
      ok: false,
      error: "You need a healthy creature for a practice fight.",
      text: "Practice fight: you need a healthy creature first.",
    };
  }
  const ghostGuards = guards.slice(0, 3);
  if (ghostGuards.length === 0) {
    return {
      ok: false,
      error: "Scout the den first to practice against its guards.",
      text: "Practice fight: scout the den first.",
    };
  }
  const attackerLineup = splitLineup(squad.map(buildAttackerCombatant));
  const ghostLineup = splitLineup(ghostGuards.map(buildGhostCombatant));
  const input: BattleInputV2 = {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "spar",
    seed: options.seed,
    field: options.field,
    sides: [
      {
        creatures: attackerLineup.creatures,
        active: attackerLineup.active,
        defending: false,
      },
      {
        creatures: ghostLineup.creatures,
        active: ghostLineup.active,
        defending: true,
      },
    ],
  };
  const result = simulateBattleV2(input);
  const names = new Map<string, string>();
  for (const creature of squad) {
    names.set(creature.id, speciesName(creature.speciesId));
  }
  for (const guard of ghostGuards) {
    names.set(`ghost:${guard.creatureId}`, speciesName(guard.speciesId));
  }
  const guardCount = ghostGuards.length;
  const guardLabel = guardCount === 1 ? "the guard" : `${guardCount} guards`;
  const outcome = result.winner === "attacker" ? "you win" : "the den holds";
  const turns = `${result.turns} turn${result.turns === 1 ? "" : "s"}`;
  const knocked = result.knockedOut.map((id) => names.get(id) ?? id).join(", ");
  const text =
    `Practice fight vs ${guardLabel}: ${outcome} in ${turns}. ` +
    (knocked.length > 0 ? `Knocked out: ${knocked}.` : "Nobody was knocked out.");
  return {
    ok: true,
    winner: result.winner,
    turns: result.turns,
    knockedOut: result.knockedOut,
    text,
  };
}

/**
 * Spars against a stored scouting snapshot (ADR-0410, backlog B-23). A
 * snapshot taken under older battle data or an older snapshot version is
 * refused with its plain-words line instead of fighting stale ghosts.
 */
export function sparFromSnapshot(
  attackers: readonly Creature[],
  raw: unknown,
  options: SparOptions,
): SparOutcome {
  const read = readGhostSnapshot(raw);
  if (!read.ok) {
    return { ok: false, error: read.error, text: read.text };
  }
  return sparAgainstGuards(attackers, read.snapshot.guards, options);
}
