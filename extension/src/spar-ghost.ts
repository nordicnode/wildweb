import { BATTLE_CONTENT_VERSION } from "@wildweb/shared";
import type { DenGuard } from "./api";

// Scouted den ghosts are stored on the device so sparring works offline
// (ADR-0117). A stored snapshot carries the snapshot version and the battle
// content version it was scouted under (backlog B-23, ADR-0410): a stale
// snapshot (the game's battle data moved on) is refused with plain words
// instead of quietly sparring against ghosts that no longer match the den.

export const SPAR_GHOST_SNAPSHOT_VERSION = 1;

export interface SparGhostSnapshot {
  version: number;
  /** `BATTLE_CONTENT_VERSION` when the den was scouted. */
  contentVersion: string;
  /** The den the ghosts were scouted from. */
  denKey: string;
  guards: DenGuard[];
  /** When the snapshot was taken (ISO). */
  scoutedAt: string;
}

export type GhostSnapshotProblem = "missing" | "invalid" | "unsupported" | "stale";

export type GhostSnapshotRead =
  | { ok: true; snapshot: SparGhostSnapshot }
  | { ok: false; reason: GhostSnapshotProblem; error: string; text: string };

const SCOUT_AGAIN = "Scout the den again to practice against its guards.";

/** Stores the guards of a scouting report with the versions they belong to. */
export function buildGhostSnapshot(
  denKey: string,
  guards: readonly DenGuard[],
  scoutedAt: string = new Date().toISOString(),
  contentVersion: string = BATTLE_CONTENT_VERSION,
): SparGhostSnapshot {
  return {
    version: SPAR_GHOST_SNAPSHOT_VERSION,
    contentVersion,
    denKey,
    guards: guards.map((guard) => ({ ...guard })),
    scoutedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGuard(value: unknown): value is DenGuard {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.creatureId === "string" &&
    value.creatureId.length > 0 &&
    typeof value.playerId === "string" &&
    typeof value.speciesId === "string" &&
    value.speciesId.length > 0 &&
    typeof value.postedAt === "string"
  );
}

/**
 * Reads a stored ghost snapshot. Anything that is not a complete snapshot of
 * the current snapshot and battle content version is refused with the reason
 * and a plain-words line the panel can show.
 */
export function readGhostSnapshot(
  raw: unknown,
  currentContentVersion: string = BATTLE_CONTENT_VERSION,
): GhostSnapshotRead {
  if (raw === null || raw === undefined) {
    return {
      ok: false,
      reason: "missing",
      error: `No scouting report yet. ${SCOUT_AGAIN}`,
      text: `Practice fight: ${SCOUT_AGAIN}`,
    };
  }
  if (!isRecord(raw) || typeof raw.version !== "number" || !Array.isArray(raw.guards)) {
    return {
      ok: false,
      reason: "invalid",
      error: `That scouting report could not be read. ${SCOUT_AGAIN}`,
      text: `Practice fight: ${SCOUT_AGAIN}`,
    };
  }
  if (raw.version !== SPAR_GHOST_SNAPSHOT_VERSION) {
    return {
      ok: false,
      reason: "unsupported",
      error: `This scouting report is from another version of the game. ${SCOUT_AGAIN}`,
      text: `Practice fight: this scouting report is out of date. ${SCOUT_AGAIN}`,
    };
  }
  if (typeof raw.contentVersion !== "string" || typeof raw.denKey !== "string") {
    return {
      ok: false,
      reason: "invalid",
      error: `That scouting report could not be read. ${SCOUT_AGAIN}`,
      text: `Practice fight: ${SCOUT_AGAIN}`,
    };
  }
  if (raw.contentVersion !== currentContentVersion) {
    return {
      ok: false,
      reason: "stale",
      error: `The battle data changed since you scouted this den. ${SCOUT_AGAIN}`,
      text: `Practice fight: the battle data changed since you scouted this den. ${SCOUT_AGAIN}`,
    };
  }
  if (raw.guards.length === 0 || !raw.guards.every(isGuard)) {
    return {
      ok: false,
      reason: "invalid",
      error: `That scouting report could not be read. ${SCOUT_AGAIN}`,
      text: `Practice fight: ${SCOUT_AGAIN}`,
    };
  }
  return {
    ok: true,
    snapshot: {
      version: raw.version,
      contentVersion: raw.contentVersion,
      denKey: raw.denKey,
      guards: raw.guards.map((guard) => ({ ...guard })),
      scoutedAt: typeof raw.scoutedAt === "string" ? raw.scoutedAt : "",
    },
  };
}
