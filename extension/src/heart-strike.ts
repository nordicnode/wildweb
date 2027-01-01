import type { Creature, HeartStrikeResult } from "./api";

// Heart strikes on the device (ADR-0215, cohesion audit #14). A strike is a
// short battle: the client sends the Heart and up to three healthy creatures,
// the Worker fights the Heart's defenders and returns the damage and the
// replay log. Everything here is DOM-free so it is unit-tested. The phase
// names and thresholds mirror shared/src/heart-strike.ts without importing it,
// so the side-panel bundle does not pay for the shared raid rules.

type HeartPhase = 1 | 2 | 3;

const MAX_SQUAD = 3;
const PHASE_NAMES: Readonly<Record<HeartPhase, string>> = {
  1: "Waking",
  2: "Raging",
  3: "Last stand",
};
const PHASE_GUARDS: Readonly<Record<HeartPhase, number>> = { 1: 2, 2: 3, 3: 3 };

function heartPhaseOf(hp: number, maxHp: number): HeartPhase {
  if (!(maxHp > 0)) return 3;
  const safeHp = Math.max(0, hp);
  if (safeHp * 3 > maxHp * 2) return 1;
  if (safeHp * 3 > maxHp) return 2;
  return 3;
}

// Mirrors heartOrdinal in shared/src/heart-strike.ts (#245): words for the
// first three, then 4th, 11th-13th, 21st, 22nd, 23rd, 101st, 111th.
function ordinal(n: number): string {
  if (n === 1) return "first";
  if (n === 2) return "second";
  if (n === 3) return "third";
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function storyBeat(chapter: number): string {
  const n = Math.max(1, Math.floor(Number.isFinite(chapter) ? chapter : 1));
  return `Season story, chapter ${n}: the ${ordinal(n)} Blight Heart falls.`;
}

/** Up to three healthy creatures to bring to a Heart strike. */
export function heartStrikeSquad(creatures: readonly Creature[], nowMs: number): Creature[] {
  return creatures
    .filter(
      (creature) =>
        !(
          creature.status === "ko" &&
          creature.koUntil !== null &&
          Date.parse(creature.koUntil) > nowMs
        ),
    )
    .slice(0, MAX_SQUAD);
}

/** One id per strike attempt, so a retried request never hits the Heart twice. */
export function newStrikeRequestId(): string {
  return crypto.randomUUID();
}

export const HEART_STRIKE_EMPTY =
  "All your creatures are resting. Tend them or wait for them to recover, then strike the Heart.";

/** One plain-words line on the Heart's phase for the Blight panel. */
export function heartPhaseLine(hp: number, maxHp: number): string {
  const phase = heartPhaseOf(hp, maxHp);
  const guards = PHASE_GUARDS[phase];
  return `${PHASE_NAMES[phase]} · ${guards} guard${guards === 1 ? "" : "s"}`;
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
    parts.push(storyBeat(result.chapter));
    parts.push("The land around it clears at the next pulse.");
    return parts.join(" ");
  }
  const opening =
    result.winner === "attacker"
      ? "Your squad won the fight."
      : "Your squad fell back, but still chipped the Heart.";
  const phase = result.phaseChanged
    ? ` The Heart is now in its ${PHASE_NAMES[result.phaseAfter]} phase.`
    : "";
  return `${opening} You dealt ${result.damage} damage.${phase} ${heart.hp} / ${heart.maxHp} HP left.`;
}
