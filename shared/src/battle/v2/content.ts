import { STATUS_MAP, type StatusDefinition } from "./statuses";
import { TECHNIQUE_MAP, type Technique } from "./techniques";

// The battle v2 content bundle (design 12.3): techniques and statuses now,
// traits, quirks and items from B2b. The engine takes a bundle so tests can
// pass focused content and a stored battle records the bundle version.

export interface BattleContent {
  techniques: ReadonlyMap<string, Technique>;
  statuses: ReadonlyMap<string, StatusDefinition>;
}

export const BATTLE_CONTENT: BattleContent = {
  techniques: TECHNIQUE_MAP,
  statuses: STATUS_MAP,
};

/** Test/helper bundle: the given techniques plus the bundled statuses unless overridden. */
export function contentWithTechniques(
  list: readonly Technique[],
  statuses?: readonly StatusDefinition[],
): BattleContent {
  return {
    techniques: new Map(list.map((tech) => [tech.id, tech])),
    statuses: statuses ? new Map(statuses.map((status) => [status.id, status])) : STATUS_MAP,
  };
}

/** Test/helper bundle: the bundled techniques plus the given statuses. */
export function contentWithStatuses(list: readonly StatusDefinition[]): BattleContent {
  return {
    techniques: TECHNIQUE_MAP,
    statuses: new Map(list.map((status) => [status.id, status])),
  };
}
