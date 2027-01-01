// The plain text a creature card shows for bond (ADR-0175): pure helpers, no
// DOM and no styling, so the UI side can print them as-is.
import { BOND_HOW_TO, bondText } from "@wildweb/shared";

/** One line for a creature card: "Bond 34 · Trusted (26 to Devoted)". */
export function bondCardLine(creature: { bond?: number }): string {
  return bondText(creature.bond ?? 0);
}

/** The title a creature shows: its nickname when it has one, else its species name. */
export function namedTitle(creature: { nickname?: string | null }, fallback: string): string {
  const nickname = typeof creature.nickname === "string" ? creature.nickname.trim() : "";
  return nickname.length > 0 ? nickname : fallback;
}

/** The plain-words "how bond grows" line for the hatch reveal. */
export function bondHowTo(): string {
  return BOND_HOW_TO;
}
