import {
  type CreatureProgressFields,
  computeStats,
  geneGrade,
  levelProgress,
  readProgress,
} from "./creature-stats";
import { STAT7_KEYS, STAT7_NAMES, type Stat7Key } from "./species-stats-rules";

// One displayed set of stats for a creature (issue #210). The Hub card and the
// side panel show battle v2 stats (seven stats at the creature's level, with a
// gene grade); the hatch result showed the legacy four-stat row instead, so a
// new player saw two different creatures on two screens. This is the pure
// view model both can call: the same seven rows the Hub computes, plus a plain
//-words line for a text card.

export interface DisplayStatRow {
  key: Stat7Key;
  name: string;
  value: number;
  /** Gene letter grade (Dull .. Perfect). */
  grade: string;
  gradeName: string;
}

export interface DisplayStats {
  level: number;
  xpInto: number;
  xpNeeded: number;
  rows: DisplayStatRow[];
  /** "Vigor 17 · Stamina 11 · Bite 8 · Guard 9 · Spark 9 · Ward 9 · Wits 9" */
  line: string;
}

/** The seven battle-v2 stats of one creature, as the Hub shows them. */
export function displayStatsFor(
  creature: CreatureProgressFields & {
    speciesId: string;
    /** The genome's size gene (ADR-0040), when the caller has it. */
    genome?: unknown;
  },
): DisplayStats | null {
  const size = creature.size ?? genomeSize(creature.genome);
  const progress = readProgress({ ...creature, size });
  const stats = computeStats({ speciesId: creature.speciesId, ...progress });
  if (!stats) {
    return null;
  }
  const lp = levelProgress(progress.xp);
  const rows = STAT7_KEYS.map((key): DisplayStatRow => {
    const grade = geneGrade(progress.genes[key]);
    return {
      key,
      name: STAT7_NAMES[key],
      value: stats[key],
      grade: grade.letter,
      gradeName: grade.name,
    };
  });
  return {
    level: lp.level,
    xpInto: lp.into,
    xpNeeded: lp.needed,
    rows,
    line: displayStatsLine(rows),
  };
}

function genomeSize(genome: unknown): number | null {
  const size = (genome as { size?: unknown } | null | undefined)?.size;
  return typeof size === "number" ? size : null;
}

/** A plain-words line of the seven stats, in bar order. */
export function displayStatsLine(rows: readonly DisplayStatRow[]): string {
  return rows.map((row) => `${row.name} ${row.value}`).join(" · ");
}
