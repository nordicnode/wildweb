import { effectivenessBp, type TypeId, typeDisplay } from "../../type-chart";
import { BATTLE_V2 } from "./rules";
import { getStatus } from "./statuses";
import { TECHNIQUES, type Technique, type TechniqueClass } from "./techniques";

// Technique picker view-model (backlog B-21, ADR-0400): one row per launch
// technique with its type, cost, power and plain-words reasons to pick it or
// leave it. Pure, so the loadout editor and the prep screen share it.

export type TechniqueVerdict = "good" | "mixed" | "poor";

export interface TechniquePickerOptions {
  /** The creature's types (same-type bonus). */
  types?: readonly TypeId[];
  /** Its current loadout ids (rows come back with `equipped`). */
  loadout?: readonly string[];
  /** The defenders' types, when a target is known (effectiveness notes). */
  targetTypes?: readonly TypeId[];
}

export interface TechniquePickerRow {
  id: string;
  name: string;
  typeId: string;
  typeName: string;
  typeColour: string;
  klass: TechniqueClass;
  power: number;
  stamina: number;
  accuracy: number;
  cooldown: number;
  priority: string;
  equipped: boolean;
  /** True when the technique shares a type with the creature. */
  sameType: boolean;
  /** Effectiveness in basis points against the target, or null without one. */
  vsTargetBp: number | null;
  vsTarget: "strong" | "neutral" | "weak" | null;
  /** Plain-words reasons to pick it. */
  whyGood: string[];
  /** Plain-words reasons to think twice. */
  whyBad: string[];
  verdict: TechniqueVerdict;
  /** Headline row text: "Sludge Spit · Mire special · 40 power · 6 STA". */
  line: string;
}

function multiplierLabel(bp: number): string {
  return `×${(bp / 10_000).toFixed(1).replace(/\.0$/, "")}`;
}

function sameType(tech: Technique, types: readonly TypeId[]): boolean {
  return (
    tech.type !== "plain" &&
    tech.type !== "blight" &&
    (types as readonly string[]).includes(tech.type)
  );
}

function effectNotes(tech: Technique): { good: string[]; bad: string[] } {
  const good: string[] = [];
  const bad: string[] = [];
  let statusName: string | null = null;
  for (const effect of tech.effects) {
    switch (effect.kind) {
      case "status":
        statusName = getStatus(effect.status)?.name ?? effect.status;
        break;
      case "recoil":
        bad.push("Hurts the user too (recoil).");
        break;
      case "drain":
        good.push(`Heals for ${effect.pct}% of the damage dealt.`);
        break;
      case "heal":
        good.push(`Restores ${effect.pct}% of max HP.`);
        break;
      case "multi-hit":
        good.push(`Hits ${effect.hits} times.`);
        break;
      case "high-crit":
        good.push("High chance of a critical hit.");
        break;
      case "conditional-power":
        good.push(`Stronger in the right moment (+${effect.pct}%).`);
        break;
      case "stage":
        good.push(
          effect.delta > 0
            ? `Raises ${effect.stat} for the rest of the fight.`
            : `Lowers the target's ${effect.stat}.`,
        );
        break;
      default:
        break;
    }
  }
  if (tech.class === "status") {
    if (statusName) {
      good.push(`Inflicts ${statusName}.`);
    } else {
      good.push("Sets up the field or supports the team.");
    }
    bad.push("Deals no damage.");
  }
  return { good, bad };
}

function verdictFor(
  power: number,
  klass: TechniqueClass,
  good: string[],
  bad: string[],
  targetStrong: boolean,
  targetWeak: boolean,
): TechniqueVerdict {
  if (klass === "status") {
    return targetWeak ? "mixed" : "good";
  }
  if (power === 0) {
    return "poor";
  }
  if (bad.length >= 2 || (targetWeak && !targetStrong && good.length === 0)) {
    return "poor";
  }
  if (targetStrong || (good.length > 0 && bad.length === 0)) {
    return "good";
  }
  return "mixed";
}

/** Builds the picker rows: one per launch technique, best first. */
export function buildTechniquePicker(
  options: TechniquePickerOptions = {},
  techniques: readonly Technique[] = TECHNIQUES,
): TechniquePickerRow[] {
  const types = options.types ?? [];
  const loadout = options.loadout ?? [];
  const targetTypes = options.targetTypes ?? [];
  const stabBonus = Math.round((BATTLE_V2.stabBp / 10_000 - 1) * 100);
  const rows = techniques.map((tech): TechniquePickerRow => {
    const display = typeDisplay(tech.type);
    const stab = sameType(tech, types);
    const good: string[] = [];
    const bad: string[] = [];
    let vsTargetBp: number | null = null;
    let vsTarget: TechniquePickerRow["vsTarget"] = null;
    if (targetTypes.length > 0) {
      vsTargetBp = effectivenessBp(tech.type, targetTypes);
      vsTarget = vsTargetBp > 10_000 ? "strong" : vsTargetBp < 10_000 ? "weak" : "neutral";
    }
    if (tech.power >= 70) {
      good.push(`Hits hard (${tech.power} power).`);
    }
    if (tech.stamina <= 5 && tech.power > 0) {
      good.push(`Cheap to use (${tech.stamina} stamina).`);
    }
    if (tech.priority === "swift" || tech.priority === "quick") {
      good.push("Strikes first.");
    }
    if (tech.accuracy < 100) {
      bad.push(`Can miss (${tech.accuracy}% accurate).`);
    }
    if (tech.cooldown > 0) {
      bad.push(`Needs ${tech.cooldown} turn${tech.cooldown === 1 ? "" : "s"} between uses.`);
    }
    if (tech.stamina >= 12) {
      bad.push(`Costs a lot of stamina (${tech.stamina}).`);
    }
    const notes = effectNotes(tech);
    good.push(...notes.good);
    bad.push(...notes.bad);
    if (stab) {
      good.unshift(`Same type: +${stabBonus}% damage.`);
    }
    if (vsTarget === "strong" && vsTargetBp !== null) {
      good.unshift(`Super effective against them (${multiplierLabel(vsTargetBp)}).`);
    }
    if (vsTarget === "weak" && vsTargetBp !== null) {
      bad.unshift(`They resist it (${multiplierLabel(vsTargetBp)}).`);
    }
    const verdict = verdictFor(
      tech.power,
      tech.class,
      good,
      bad,
      vsTarget === "strong",
      vsTarget === "weak",
    );
    return {
      id: tech.id,
      name: tech.name,
      typeId: String(tech.type),
      typeName: display.name,
      typeColour: display.colour,
      klass: tech.class,
      power: tech.power,
      stamina: tech.stamina,
      accuracy: tech.accuracy,
      cooldown: tech.cooldown,
      priority: tech.priority,
      equipped: loadout.includes(tech.id),
      sameType: stab,
      vsTargetBp,
      vsTarget,
      whyGood: good,
      whyBad: bad,
      verdict,
      line: `${tech.name} · ${display.name} ${tech.class}${tech.power > 0 ? ` · ${tech.power} power` : ""} · ${tech.stamina} STA`,
    };
  });
  const rank = { good: 0, mixed: 1, poor: 2 } as const;
  rows.sort(
    (a, b) =>
      Number(b.equipped) - Number(a.equipped) ||
      rank[a.verdict] - rank[b.verdict] ||
      b.power - a.power ||
      a.stamina - b.stamina ||
      a.name.localeCompare(b.name),
  );
  return rows;
}

/** Count of rows per verdict, for a plain-words summary line ("12 good picks"). */
export function techniquePickerCounts(
  rows: readonly TechniquePickerRow[],
): Record<TechniqueVerdict, number> {
  const counts: Record<TechniqueVerdict, number> = { good: 0, mixed: 0, poor: 0 };
  for (const row of rows) {
    counts[row.verdict] += 1;
  }
  return counts;
}
