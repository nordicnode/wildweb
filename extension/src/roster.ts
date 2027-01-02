import {
  type CreatureSpeciesId,
  type CreatureStatus,
  isCreatureSpeciesId,
  type StatBlock,
} from "@wildweb/shared";
import type { Creature } from "./api";
import type { KeyValueStore } from "./session";

// On-device roster cache for the Hub's Creatures tab (ADR-0033). The side
// panel writes the signed-in player's creatures here after each /me; the Hub
// reads it without signing in. Only creature data the server already returns
// is kept (no browsing data), and it is cleared on sign-out.

export const ROSTER_KEY = "wildweb.roster";
const MAX_CREATURES = 200;

export type RosterCreature = {
  id: string;
  speciesId: CreatureSpeciesId;
  status: CreatureStatus;
  care: number;
  stats: StatBlock;
  genome?: unknown;
  /** D2 fields (ADR-0040), kept so the Hub can draw the stat panel. */
  genes?: string;
  temperament?: string;
  xp?: number;
  tp?: Record<string, number>;
  tpUnspent?: number;
  /** Bond and nickname (ADR-0175), kept so the Hub card matches the panel. */
  bond?: number;
  bondTier?: number;
  nickname?: string | null;
  /** Held item and evolution (ADR-0176), kept so the Hub card can preview paths. */
  heldItem?: string | null;
  stage?: number;
  evolution?: string | null;
};

export async function writeRoster(
  store: KeyValueStore,
  creatures: readonly Creature[],
): Promise<void> {
  const roster: RosterCreature[] = creatures.slice(0, MAX_CREATURES).map((c) => ({
    id: c.id,
    speciesId: c.speciesId,
    status: c.status,
    care: c.care,
    stats: c.stats,
    ...(c.genome ? { genome: c.genome } : {}),
    ...(c.genes !== undefined ? { genes: c.genes } : {}),
    ...(c.temperament !== undefined ? { temperament: c.temperament } : {}),
    ...(c.xp !== undefined ? { xp: c.xp } : {}),
    ...(c.tp !== undefined ? { tp: { ...c.tp } as Record<string, number> } : {}),
    ...(c.tpUnspent !== undefined ? { tpUnspent: c.tpUnspent } : {}),
    ...(c.bond !== undefined ? { bond: c.bond } : {}),
    ...(c.bondTier !== undefined ? { bondTier: c.bondTier } : {}),
    ...(c.nickname !== undefined ? { nickname: c.nickname } : {}),
    ...(c.heldItem !== undefined ? { heldItem: c.heldItem } : {}),
    ...(c.stage !== undefined ? { stage: c.stage } : {}),
    ...(c.evolution !== undefined ? { evolution: c.evolution } : {}),
  }));
  await store.set(ROSTER_KEY, roster);
}

function isRosterCreature(value: unknown): value is RosterCreature {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Partial<RosterCreature>;
  return (
    typeof c.id === "string" &&
    isCreatureSpeciesId(c.speciesId) &&
    typeof c.care === "number" &&
    typeof c.status === "string" &&
    typeof c.stats === "object" &&
    c.stats !== null
  );
}

export async function readRoster(store: KeyValueStore): Promise<RosterCreature[]> {
  const value = await store.get(ROSTER_KEY);
  return Array.isArray(value) ? value.filter(isRosterCreature).slice(0, MAX_CREATURES) : [];
}
