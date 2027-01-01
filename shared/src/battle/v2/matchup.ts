import { CREATURE_SPECIES } from "../../creature-species";
import { baseTypes } from "../../creature-types";
import { effectivenessBp, TYPE_CHART, TYPE_IDS, type TypeId, typeDisplay } from "../../type-chart";

// Den matchup hints (audit #7, ADR-0171): the defenders' types and a plain-words
// "bring X" hint from the type chart alone. Pure, shared by the den card and
// tests; nothing here depends on a battle or a player's choices being stored.

export interface MatchupDefenderInput {
  speciesId: string;
  /** Overrides the species' own types when a caller already knows them. */
  types?: readonly TypeId[] | null;
}

export interface MatchupTypeView {
  id: TypeId;
  name: string;
  colour: string;
}

export interface MatchupDefenderView {
  speciesId: string;
  name: string;
  types: MatchupTypeView[];
}

export interface MatchupBring {
  id: TypeId;
  name: string;
  colour: string;
  /** Average effectiveness in basis points over the defenders (10,000 = neutral). */
  averageBp: number;
  /** Number of defenders hit for x2 or better. */
  strongAgainst: number;
}

export interface DenMatchup {
  defenders: MatchupDefenderView[];
  /** Every type the guards carry, most common first. */
  defenderTypes: (MatchupTypeView & { count: number })[];
  /** The best attacking type against this guard, or null with no defenders. */
  bring: MatchupBring | null;
  /** Next-best attacking types (at most two). */
  alsoGood: MatchupBring[];
  /** Plain-words line for the den card: "Their guard is Gilt / Gale. Bring Crystal." */
  line: string;
  /** Plain-words note when nothing beats neutral. */
  note: string | null;
}

function speciesTypes(speciesId: string): TypeId[] {
  const known = CREATURE_SPECIES.get(speciesId)?.types ?? baseTypes(speciesId);
  return known ? [...known] : [];
}

function typeView(id: TypeId): MatchupTypeView {
  const display = typeDisplay(id);
  return { id, name: display.name, colour: display.colour };
}

function defenderView(defender: MatchupDefenderInput): MatchupDefenderView {
  const types = (defender.types ?? speciesTypes(defender.speciesId)) as readonly TypeId[];
  return {
    speciesId: defender.speciesId,
    name: CREATURE_SPECIES.get(defender.speciesId)?.name ?? defender.speciesId,
    types: types.map(typeView),
  };
}

/** Scores every attacking type against the defenders, best first. */
export function rankAttackTypes(defenders: readonly (readonly TypeId[])[]): MatchupBring[] {
  const typed = defenders.filter((types) => types.length > 0);
  if (typed.length === 0) {
    return [];
  }
  const ranked: MatchupBring[] = TYPE_IDS.map((id) => {
    let total = 0;
    let strongAgainst = 0;
    for (const types of typed) {
      const bp = effectivenessBp(id, types);
      total += bp;
      if (bp > 10_000) {
        strongAgainst += 1;
      }
    }
    const view = typeView(id);
    return {
      id,
      name: view.name,
      colour: view.colour,
      averageBp: Math.round(total / typed.length),
      strongAgainst,
    };
  });
  ranked.sort(
    (a, b) =>
      b.averageBp - a.averageBp ||
      b.strongAgainst - a.strongAgainst ||
      TYPE_IDS.indexOf(a.id) - TYPE_IDS.indexOf(b.id),
  );
  return ranked;
}

const NEUTRAL_BP = 10_000;

/**
 * Builds the den card's matchup hint: the defenders' types and the best attack
 * type to bring, from the type chart and the den's defenders only.
 */
export function buildDenMatchup(defenders: readonly MatchupDefenderInput[]): DenMatchup {
  const views = defenders.map(defenderView);
  const counts = new Map<TypeId, number>();
  for (const defender of views) {
    for (const type of defender.types) {
      counts.set(type.id, (counts.get(type.id) ?? 0) + 1);
    }
  }
  const defenderTypes = [...counts.entries()]
    .map(([id, count]) => ({ ...typeView(id), count }))
    .sort((a, b) => b.count - a.count || TYPE_IDS.indexOf(a.id) - TYPE_IDS.indexOf(b.id));
  const ranked = rankAttackTypes(views.map((defender) => defender.types.map((t) => t.id)));
  const good = ranked.filter((entry) => entry.averageBp > NEUTRAL_BP);
  const bring = good[0] ?? null;
  const alsoGood = good.slice(1, 3);
  const guardLine =
    defenderTypes.length > 0
      ? `Their guard is ${defenderTypes.map((type) => type.name).join(" / ")}.`
      : "No guards are posted here yet.";
  const line = bring ? `${guardLine} Bring ${bring.name}.` : guardLine;
  const note =
    defenderTypes.length === 0 || bring
      ? null
      : "Their guard has no clear weakness. Bring your strongest creature.";
  return { defenders: views, defenderTypes, bring, alsoGood, line, note };
}

/** Plain-words line for one type from the chart ("Crystal: strong against Mire, Feral."). */
export function typeAdviceLine(id: TypeId): string {
  const info = TYPE_CHART.types[id];
  return `${info.name}: strong against ${info.strong.map((t) => TYPE_CHART.types[t].name).join(", ")}.`;
}
