// Den stories (ADR-0710, board task #46): one plain-words line telling a
// scouted den's history — how often it has changed hands and when the
// current holder took it. Pure view model over the server's flipCount /
// flippedAt (ADR-0155); older servers omit them and the line stays quiet.
import { TRIBES, type TribeId } from "@wildweb/shared";

export interface DenStoryInput {
  ownerTribe: TribeId | null;
  flipCount?: number | null;
  flippedAt?: string | null;
}

function agoText(flippedAt: string | null | undefined, nowMs: number): string | null {
  if (!flippedAt) return null;
  const at = Date.parse(flippedAt);
  if (!Number.isFinite(at) || at > nowMs) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? "yesterday" : `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "a month ago" : `${months} months ago`;
}

/** The den's story line after a scout, or null when the server sent no history. */
export function denStoryLine(den: DenStoryInput, nowMs: number): string | null {
  if (typeof den.flipCount !== "number" || !Number.isFinite(den.flipCount) || den.flipCount < 0) {
    return null;
  }
  const flips = Math.floor(den.flipCount);
  const owner = den.ownerTribe ? TRIBES[den.ownerTribe]?.name : null;
  if (flips === 0) {
    return owner
      ? `Held by ${owner} — nobody has taken this den from them yet.`
      : "No tribe has held this den yet. Guard it to claim it for yours.";
  }
  const hands = flips === 1 ? "once" : `${flips} times`;
  const ago = agoText(den.flippedAt, nowMs);
  if (owner && ago) {
    return `This den has changed hands ${hands}. ${owner} took it ${ago}.`;
  }
  return `This den has changed hands ${hands}.`;
}

/** "Guarded by Ada and Ben." — display names only, once each (ADR-0710). */
export function guardNamesLine(guards: readonly { playerName?: string | null }[]): string | null {
  const names: string[] = [];
  for (const guard of guards) {
    const name = guard.playerName?.trim();
    if (name && !names.includes(name)) names.push(name);
  }
  if (names.length === 0) return null;
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Guarded by ${list}.`;
}
