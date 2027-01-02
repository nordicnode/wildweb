import { parseVillageFavour, TRIBES, type TribeId, villageFavourLine } from "@wildweb/shared";

// Village favour line on the den card (task #30, ADR-0546, ADR-0606).
//
// The favour itself is server state: the card reads it from
// POST /village/favour (or the Scout answer) and only draws the shared
// plain-words line. It appears from day 3+ (hatched at least two days ago,
// the same day count the clans trail uses) once a tribe is chosen, and
// stays hidden before that so a new player's card is not crowded.
// Pure and DOM-free, so the gate is unit tested.

const DAY_MS = 86_400_000;

export interface VillageFavourCardView {
  /** The shared plain-words line, e.g. "Mossborn is this village's favourite (34 favour this week)". */
  line: string;
  /** The favoured tribe, or null when nobody is favoured yet. */
  leader: TribeId | null;
  /** Leader tribe colour for the chip, or null with no leader. */
  colour: string | null;
}

export interface VillageFavourProfile {
  tribeId: TribeId | null;
  hatchedAt: string | null;
}

/**
 * What the den card shows for a village's favour, or null to hide the row:
 * before a tribe is chosen, before day 3, or on a malformed server answer.
 */
export function villageFavourCardView(
  favourRaw: unknown,
  profile: VillageFavourProfile | null,
  now: number,
): VillageFavourCardView | null {
  if (!profile?.tribeId || !profile.hatchedAt) return null;
  const hatchedAt = Date.parse(profile.hatchedAt);
  if (!Number.isFinite(hatchedAt) || now - hatchedAt < 2 * DAY_MS) return null;
  const favour = parseVillageFavour(favourRaw);
  if (!favour) return null;
  return {
    line: villageFavourLine(favour),
    leader: favour.leader,
    colour: favour.leader ? TRIBES[favour.leader].colour : null,
  };
}
