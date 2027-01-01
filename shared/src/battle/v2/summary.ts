import { speciesName } from "../../creature-species";
import { effectivenessBp, type TypeId, typeDisplay } from "../../type-chart";
import type { BattleEventV2, BattleLogV2 } from "./engine";
import { getStatus } from "./statuses";
import { getTechnique } from "./techniques";

// "Why you won or lost" (audit #7, ADR-0172): three plain-words lines built
// from the v2 event log only — the biggest hit, the type edge that decided the
// fight, and what knocked the last creature out. Pure, and v1 logs are left
// exactly as they were.

export type BattleSummarySide = "attacker" | "defender";

/**
 * Whose eyes the summary is read from. `"none"` is for a reader who fought
 * neither side: it names "the attacker's" and "the defender's" creatures
 * instead of calling either side "your".
 */
export type BattleSummaryPerspective = BattleSummarySide | "none";

export interface BattleSummary {
  /** Up to three lines: biggest hit, type edge, knockout cause. */
  lines: string[];
}

interface CombatantInfo {
  name: string;
  side: BattleSummarySide;
  types: readonly TypeId[];
  techniques: readonly string[];
}

interface HitRecord {
  actor: number;
  target: number;
  tech: string | undefined;
  damage: number;
  bp: number;
}

function techniqueName(id: string | undefined): string {
  const tech = id ? getTechnique(id) : undefined;
  return tech?.name ?? "a technique";
}

function techniqueTypeLabel(id: string | undefined): string {
  const tech = id ? getTechnique(id) : undefined;
  return tech ? typeDisplay(tech.type).name : "a";
}

function techniqueType(id: string | undefined): TypeId | null {
  const tech = id ? getTechnique(id) : undefined;
  if (!tech || tech.type === "plain" || tech.type === "blight") {
    return null;
  }
  return tech.type;
}

function multiplierLabel(bp: number): string {
  return `×${(bp / 10_000).toFixed(1).replace(/\.0$/, "")}`;
}

function typeNames(types: readonly TypeId[]): string {
  return types.map((type) => typeDisplay(type).name).join(" / ");
}

function readCombatants(log: BattleLogV2): CombatantInfo[] {
  return log.combatants.map((combatant) => ({
    name: speciesName(combatant.speciesId),
    side: combatant.side,
    types: [...combatant.types],
    techniques: [...combatant.techniques],
  }));
}

/**
 * Builds the three-line summary of a v2 battle log from one point of view:
 * "your" creatures are the side the reader fought on. `"attacker"` by default
 * (the challenger); `"defender"` for the den's holder; `"none"` when the
 * reader fought neither side.
 */
export function battleSummaryV2(
  log: BattleLogV2,
  perspective: BattleSummaryPerspective = "attacker",
): BattleSummary {
  const combatants = readCombatants(log);
  const at = (index: number): CombatantInfo | undefined => combatants[index];
  const possessive = (side: BattleSummarySide | undefined) => {
    if (perspective === "none") {
      return side === "attacker" ? "the attacker's" : "the defender's";
    }
    return side === perspective ? "your" : "their";
  };
  const nameOf = (index: number) => at(index)?.name ?? "a creature";
  const sidesOf = (index: number) => at(index)?.side;
  const lines: string[] = [];

  const hits: HitRecord[] = [];
  for (const event of log.events) {
    if (event[1] !== "hit") {
      continue;
    }
    const [, , actor, target, techIndex, damage] = event;
    const targetInfo = at(target);
    const tech = at(actor)?.techniques[techIndex];
    const type = techniqueType(tech);
    let bp = 10_000;
    if (type && targetInfo && targetInfo.types.length > 0) {
      bp = effectivenessBp(type, targetInfo.types);
    }
    hits.push({ actor, target, tech, damage, bp });
  }

  if (hits.length > 0) {
    const biggest = [...hits].sort((a, b) => b.damage - a.damage)[0];
    if (biggest) {
      lines.push(
        `Biggest hit: ${possessive(sidesOf(biggest.actor))} ${nameOf(biggest.actor)}'s ${techniqueName(biggest.tech)} dealt ${biggest.damage} to ${possessive(sidesOf(biggest.target))} ${nameOf(biggest.target)}.`,
      );
    }
    const strongest = [...hits].sort((a, b) => b.bp - a.bp)[0];
    const weakest = [...hits].sort((a, b) => a.bp - b.bp)[0];
    if (strongest && strongest.bp > 10_000) {
      const targetInfo = at(strongest.target);
      const typeName = techniqueTypeLabel(strongest.tech);
      const versus = targetInfo ? ` (${typeName} vs ${typeNames(targetInfo.types)})` : "";
      lines.push(
        `Type edge: ${possessive(sidesOf(strongest.actor))} ${nameOf(strongest.actor)}'s ${techniqueName(strongest.tech)} landed ${multiplierLabel(strongest.bp)}${versus} for ${strongest.damage}.`,
      );
    } else if (weakest && weakest.bp < 10_000) {
      const targetInfo = at(weakest.target);
      const versus = targetInfo
        ? ` (${techniqueTypeLabel(weakest.tech)} vs ${typeNames(targetInfo.types)})`
        : "";
      lines.push(
        `Type edge: ${possessive(sidesOf(weakest.target))} ${nameOf(weakest.target)} resisted ${possessive(sidesOf(weakest.actor))} ${nameOf(weakest.actor)}'s ${techniqueName(weakest.tech)} at ${multiplierLabel(weakest.bp)}${versus} for ${weakest.damage}.`,
      );
    } else {
      lines.push("No type edge: every hit landed for neutral damage.");
    }
  }

  const koEvents = log.events.filter((event): event is [number, "ko", number] => event[1] === "ko");
  const lastKo = koEvents[koEvents.length - 1];
  if (lastKo) {
    const victim = lastKo[2];
    let sentence: string | null = null;
    for (const event of log.events) {
      if (event === lastKo) {
        break;
      }
      const next = knockSentence(event, victim, at, possessive, nameOf);
      if (next !== null) {
        sentence = next;
      }
    }
    const victimLabel = `${possessive(sidesOf(victim))} ${nameOf(victim)}`;
    lines.push(sentence ? `Knockout: ${sentence}` : `Knockout: ${victimLabel} was knocked out.`);
  }

  return { lines: lines.slice(0, 3) };
}

/** The plain-words sentence when this event knocked the victim down, else null. */
function knockSentence(
  event: BattleEventV2,
  victim: number,
  at: (index: number) => CombatantInfo | undefined,
  possessive: (side: BattleSummarySide | undefined) => string,
  nameOf: (index: number) => string,
): string | null {
  const victimLabel = `${possessive(at(victim)?.side)} ${nameOf(victim)}`;
  switch (event[1]) {
    case "hit": {
      if (event[3] !== victim) {
        return null;
      }
      const actor = event[2];
      const tech = at(actor)?.techniques[event[4]];
      return `${possessive(at(actor)?.side)} ${nameOf(actor)}'s ${techniqueName(tech)} knocked out ${victimLabel}.`;
    }
    case "tick": {
      if (event[2] !== victim) {
        return null;
      }
      const status = getStatus(event[3])?.name ?? String(event[3]);
      return `${victimLabel} went down to ${status}.`;
    }
    case "recoil": {
      return event[2] === victim ? `${victimLabel} knocked itself out with recoil.` : null;
    }
    case "hazard-hit": {
      return event[2] === victim ? `${victimLabel} was knocked out by a hazard.` : null;
    }
    case "passive-hit": {
      if (event[2] !== victim) {
        return null;
      }
      const source = event[3];
      return `${possessive(at(source)?.side)} ${nameOf(source)}'s passive knocked out ${victimLabel}.`;
    }
    default:
      return null;
  }
}

/** Convenience: the three lines only. */
export function battleSummaryLinesV2(
  log: BattleLogV2,
  perspective: BattleSummaryPerspective = "attacker",
): string[] {
  return battleSummaryV2(log, perspective).lines;
}
