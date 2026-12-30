import { type CreatureProgress, computeStatsFrom, NEUTRAL_TEMPERAMENT } from "./creature-stats";
import { speciesBaseStats7 } from "./species-stats";
import type { Stats7 } from "./species-stats-rules";
import type { StatBlock } from "./types";

// The D2 bridge (ADR-0040): battle sim v1 (ADR-0022) reads four small stats
// (Vigor, Bite, Guard, Wits, about 2-7 each). Until engine v2 (D3) reads the
// seven stats directly, new challenges feed v1 a StatBlock derived from the
// creature's seven final stats. The sim itself, BATTLE and BATTLE_VERSION are
// untouched, and every stored battle keeps the stats it was fought with in its
// snapshot (ADR-0031), so old replays are exact. Only which numbers enter a
// new battle changes.
//
//   effective level E = 25 + floor(L / 2)        (den soft sync, design 11.1)
//   S = computeStats at level E
//   Vigor = round(9 * S.vigor / ref.vigor) / 2   (halves, so HP = 10 + 2V is whole)
//   Bite  = 4.5 * max(S.bite, S.spark) / ref     (v1 has one attack: the better one)
//   Guard = 4.5 * (S.guard + S.ward) / 2 / ref   (v1 hits are neither physical nor special)
//   Wits  = 4.5 * S.wits / ref
// rounded to tenths, where `ref` is a reference creature (every base 62, genes
// 8, no TP, Steady) at level 30, the effective level of a level-10 creature.
// 4.5 is the average founder v1 stat, so a level-10 average creature fights
// like today's founders; level 1 is about 0.85x and level 50 about 1.6x.
// Stamina has no v1 input; it waits for techniques in D3. The genome's size
// lean (ADR-0040) applies here too, through computeStatsFrom.

export const STATS_BRIDGE = {
  version: 1,
  /** Average v1 stat of the founders (18 / 4). */
  scale: 4.5,
  syncBase: 25,
  referenceBase: 62,
  referenceGene: 8,
  referenceLevel: 30,
} as const;

/** Den soft sync (design 11.1): level 1 fights as 25, level 10 as 30, level 50 as 50. */
export function effectiveLevel(level: number): number {
  const l = Math.min(50, Math.max(1, Math.floor(Number.isFinite(level) ? level : 1)));
  return STATS_BRIDGE.syncBase + Math.floor(l / 2);
}

const REFERENCE: Stats7 = (() => {
  const b = STATS_BRIDGE.referenceBase;
  const g = STATS_BRIDGE.referenceGene;
  return computeStatsFrom(
    { vigor: b, stamina: b, bite: b, guard: b, spark: b, ward: b, wits: b },
    {
      genes: { vigor: g, stamina: g, bite: g, guard: g, spark: g, ward: g, wits: g },
      temperament: NEUTRAL_TEMPERAMENT,
      tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
      level: STATS_BRIDGE.referenceLevel,
    },
  );
})();

function tenths(value: number): number {
  return Math.round(value * 10) / 10;
}

/** v1 battle stats of a creature from its seven-stat profile; null for an unknown species. */
export function bridgeBattleStats(
  speciesId: string,
  progress: Pick<CreatureProgress, "genes" | "temperament" | "tp" | "level"> & {
    size?: number | null;
  },
): StatBlock | null {
  const base = speciesBaseStats7(speciesId);
  if (!base) {
    return null;
  }
  const s = computeStatsFrom(base, { ...progress, level: effectiveLevel(progress.level) });
  const k = STATS_BRIDGE.scale;
  return {
    vigor: Math.round((2 * k * s.vigor) / REFERENCE.vigor) / 2,
    bite: tenths((k * Math.max(s.bite, s.spark)) / REFERENCE.bite),
    guard: tenths((k * (s.guard + s.ward)) / 2 / REFERENCE.guard),
    wits: tenths((k * s.wits) / REFERENCE.wits),
  };
}
