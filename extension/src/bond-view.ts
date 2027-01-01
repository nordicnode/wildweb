// The plain text a creature card shows for bond (ADR-0175), plus the small
// DOM row both cards render from it (ADR-0560): the bond line and one pip per
// tier reached. No new colours or fonts: the pips reuse the panel/Hub tokens.
import {
  BOND,
  BOND_HOW_TO,
  BOND_TIERS,
  bondText,
  bondTierOf,
  normaliseBond,
} from "@wildweb/shared";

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

/** Pips lit for a bond value: one per tier reached, 0 (New companion) to 4. */
export function bondTierPips(creature: { bond?: number }): number {
  return bondTierOf(creature.bond ?? 0);
}

export interface NicknameRowState {
  /** True from Trusted (bond 30): the Name/Rename row posts api.setNickname. */
  allowed: boolean;
  /** Bond still needed before a name unlocks (0 when allowed). */
  remaining: number;
  /** "Name" with no nickname yet, "Rename" once one is set. */
  actionLabel: "Name" | "Rename";
  /** The locked copy shown before Trusted; null once naming is allowed. */
  lockedText: string | null;
}

/** What the Name/Rename row shows for a creature (ADR-0175, ADR-0560). */
export function nicknameRowState(creature: {
  bond?: number;
  nickname?: string | null;
}): NicknameRowState {
  const bond = normaliseBond(creature.bond ?? 0);
  const remaining = Math.max(0, BOND.nicknameAt - bond);
  const hasName = typeof creature.nickname === "string" && creature.nickname.trim().length > 0;
  return {
    allowed: remaining === 0,
    remaining,
    actionLabel: hasName ? "Rename" : "Name",
    lockedText: remaining === 0 ? null : `A name unlocks at Trusted (${remaining} more bond).`,
  };
}

/**
 * The bond row for a creature card: bondText plus a tier pip per tier (0-4).
 * The same element renders in the side panel and the Hub; each sheet styles
 * `.bond-row` / `.bond-pips` from its existing tokens.
 */
export function renderBondRow(creature: { bond?: number }): HTMLElement {
  const row = document.createElement("div");
  row.className = "bond-row";
  row.dataset.bond = String(normaliseBond(creature.bond ?? 0));
  const line = document.createElement("p");
  line.className = "bond-line";
  line.textContent = bondCardLine(creature);
  const lit = bondTierPips(creature);
  const pips = document.createElement("span");
  pips.className = "bond-pips";
  pips.dataset.bondPips = String(lit);
  pips.setAttribute("role", "img");
  pips.setAttribute(
    "aria-label",
    `Bond tier ${lit} of ${BOND_TIERS.length - 1}: ${BOND_TIERS[lit]?.name ?? ""}`,
  );
  for (let tier = 0; tier < BOND_TIERS.length; tier++) {
    const pip = document.createElement("span");
    pip.className = tier <= lit ? "pip on" : "pip";
    pips.append(pip);
  }
  row.append(line, pips);
  return row;
}
