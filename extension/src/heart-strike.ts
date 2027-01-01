import {
  HEART_STRIKE,
  heartPhase,
  heartPhaseName,
  heartStoryBeat,
  koStateAt,
} from "@wildweb/shared";
import type { Creature, HeartStrikeResult } from "./api";

// Heart strikes on the device (ADR-0215, cohesion audit #14). A strike is a
// short battle: the client sends the Heart and up to three healthy creatures,
// the Worker fights the Heart's defenders and returns the damage and the
// replay log. Everything here is DOM-free so it is unit-tested.

/** Up to three healthy creatures to bring to a Heart strike. */
export function heartStrikeSquad(creatures: readonly Creature[], nowMs: number): Creature[] {
  return creatures
    .filter((creature) => koStateAt(creature.status, creature.koUntil, nowMs).status !== "ko")
    .slice(0, HEART_STRIKE.maxSquad);
}

/** One id per strike attempt, so a retried request never hits the Heart twice. */
export function newStrikeRequestId(): string {
  return crypto.randomUUID();
}

export const HEART_STRIKE_EMPTY =
  "All your creatures are resting. Tend them or wait for them to recover, then strike the Heart.";

/** One plain-words line on the Heart's phase for the Blight panel. */
export function heartPhaseLine(hp: number, maxHp: number): string {
  const phase = heartPhase(hp, maxHp);
  const guards = HEART_STRIKE.defenderCount[phase];
  return `${heartPhaseName(phase)} · ${guards} guard${guards === 1 ? "" : "s"}`;
}

/** What one strike did, in plain words (the strike's feedback line). */
export function strikeNotice(result: HeartStrikeResult): string {
  const heart = result.heart;
  if (result.broke) {
    const parts = [
      `Your squad ${result.winner === "attacker" ? "won the fight" : "fell back"} and dealt ${result.damage} damage. The Blight Heart breaks!`,
    ];
    if (result.namedRegion) {
      parts.push(
        `The ${result.namedRegion.clanName} clan named the freed land ${result.namedRegion.name}.`,
      );
    }
    if (result.blightshards > 0) {
      parts.push(`You earned ${result.blightshards} Blightshards.`);
    }
    if (result.reward) {
      parts.push("Every striker gets an egg and a full energy bar.");
    }
    parts.push(heartStoryBeat(result.chapter));
    parts.push("The land around it clears at the next pulse.");
    return parts.join(" ");
  }
  const opening =
    result.winner === "attacker"
      ? "Your squad won the fight."
      : "Your squad fell back, but still chipped the Heart.";
  const phase = result.phaseChanged
    ? ` The Heart is now in its ${heartPhaseName(result.phaseAfter)} phase.`
    : "";
  return `${opening} You dealt ${result.damage} damage.${phase} ${heart.hp} / ${heart.maxHp} HP left.`;
}
