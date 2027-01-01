import {
  type CreatureProgressFields,
  computeStats,
  computeStatsFrom,
  geneGrade,
  getTemperament,
  levelProgress,
  readProgress,
} from "./creature-stats";
import { BASE_STAT_RULES, STAT7_KEYS, STAT7_NAMES, type Stat7Key } from "./species-stats-rules";

// One displayed set of stats for a creature (issue #210). The Hub card, the
// side panel and the hatch result all show battle v2 stats (seven stats at the
// creature's level, with a gene grade). This module is the single source of
// that view model: `extension/src/stat-panel.ts` renders it and the hatch card
// reads it, so two screens cannot describe the same creature differently.

export interface DisplayStatRow {
  key: Stat7Key;
  name: string;
  value: number;
  /** Bar fill 0-100: the value against the best possible creature at this level. */
  pct: number;
  gene: number;
  /** Gene letter grade (Dull .. Perfect). */
  grade: string;
  gradeName: string;
  tp: number;
  /** +1 or -1 when the temperament raises or lowers this stat, else 0. */
  mood: 1 | -1 | 0;
}

export interface DisplayStats {
  level: number;
  xpInto: number;
  xpNeeded: number;
  temperament: string;
  temperamentNote: string;
  tpUnspent: number;
  rows: DisplayStatRow[];
  /** "Vigor 17 · Stamina 11 · Bite 8 · Guard 9 · Spark 9 · Ward 9 · Wits 9" */
  line: string;
}

const TOP_BASE = Object.fromEntries(STAT7_KEYS.map((k) => [k, BASE_STAT_RULES.max])) as Record<
  Stat7Key,
  number
>;
const TOP_GENES = Object.fromEntries(STAT7_KEYS.map((k) => [k, 15])) as Record<Stat7Key, number>;
const TOP_TP = Object.fromEntries(STAT7_KEYS.map((k) => [k, 40])) as Record<Stat7Key, number>;

function genomeSize(genome: unknown): number | null {
  const size = (genome as { size?: unknown } | null | undefined)?.size;
  return typeof size === "number" ? size : null;
}

/** The seven battle-v2 stats of one creature, as every screen shows them. */
export function displayStatsFor(
  creature: CreatureProgressFields & {
    speciesId: string;
    /** The genome's size gene leans Vigor/Wits (ADR-0040), when the caller has it. */
    genome?: unknown;
  },
): DisplayStats | null {
  const progress = readProgress({
    ...creature,
    size: creature.size ?? genomeSize(creature.genome),
  });
  const stats = computeStats({ speciesId: creature.speciesId, ...progress });
  if (!stats) {
    return null;
  }
  const best = computeStatsFrom(TOP_BASE, {
    genes: TOP_GENES,
    tp: TOP_TP,
    temperament: "steady",
    level: progress.level,
  });
  const temperament = getTemperament(progress.temperament);
  const lp = levelProgress(progress.xp);
  const rows = STAT7_KEYS.map((key): DisplayStatRow => {
    const gene = progress.genes[key];
    const grade = geneGrade(gene);
    const top = Math.max(1, best[key]);
    return {
      key,
      name: STAT7_NAMES[key],
      value: stats[key],
      pct: Math.max(4, Math.min(100, Math.round((stats[key] / top) * 100))),
      gene,
      grade: grade.letter,
      gradeName: grade.name,
      tp: progress.tp[key],
      mood: temperament.up === key ? 1 : temperament.down === key ? -1 : 0,
    };
  });
  return {
    level: lp.level,
    xpInto: lp.into,
    xpNeeded: lp.needed,
    temperament: temperament.name,
    temperamentNote:
      temperament.up && temperament.down
        ? `+${STAT7_NAMES[temperament.up]} −${STAT7_NAMES[temperament.down]}`
        : "no lean",
    tpUnspent: progress.tpUnspent,
    rows,
    line: displayStatsLine(rows),
  };
}

/** A plain-words line of the seven stats, in bar order. */
export function displayStatsLine(rows: readonly { name: string; value: number }[]): string {
  return rows.map((row) => `${row.name} ${row.value}`).join(" · ");
}
