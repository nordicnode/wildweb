// Village prosperity on the world pulse (ADR-0530, ADR-0531; living villages
// C7, docs/design/living-villages/villages.md §6.1). The hourly world tick
// writes one small entry for each village whose growth stage changed that hour
// as `state.villages: [[villageId, stage, fort], ...]` (migrations 0127-0128).
// `villageId` is the village's site-free token — the first 16 hex of
// `sha256("wildweb:village:v1:" + denKey)` (`villageId(denKey)`, ADR-0522) — so
// the public pulse never carries a site key or a domain (ADR-0043). The client
// merges the changed entries onto the map it already has; nothing else about a
// village's prosperity is ever sent.

/** Growth stage: 0 one-street village, 1 growing, 2 thriving, 3 golden. */
export const VILLAGE_STAGE_MAX = 3;
/** Wall level: 0..5 (fort, raised by donations; villages V6). */
export const VILLAGE_FORT_MAX = 5;
/** Longest entry the pulse keeps (the SQL publishes at most 64). */
export const PULSE_VILLAGES_MAX = 64;
const VILLAGE_ID_RE = /^[0-9a-f]{16}$/;

export interface PulseVillage {
  /** The village's public identity token (villageId(denKey), ADR-0522). */
  id: string;
  stage: number;
  fort: number;
}

function isStage(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isVillageEntry(value: unknown): value is [string, number, number] {
  if (!Array.isArray(value) || value.length !== 3) {
    return false;
  }
  const [id, stage, fort] = value;
  return (
    typeof id === "string" &&
    VILLAGE_ID_RE.test(id) &&
    isStage(stage) &&
    stage <= VILLAGE_STAGE_MAX &&
    isStage(fort) &&
    fort <= VILLAGE_FORT_MAX
  );
}

/** Validates the pulse's changed-village list; anything malformed is null. */
export function parsePulseVillages(value: unknown): PulseVillage[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > PULSE_VILLAGES_MAX) {
    return null;
  }
  const out: PulseVillage[] = [];
  for (const raw of value) {
    if (!isVillageEntry(raw)) {
      return null;
    }
    out.push({ id: raw[0], stage: raw[1], fort: raw[2] });
  }
  return out;
}

/** The village stage changes carried by a pulse (empty when it has none). */
export function pulseVillages(
  pulse: { state?: { villages?: PulseVillage[] } } | null | undefined,
): PulseVillage[] {
  return pulse?.state?.villages ?? [];
}

/**
 * Applies a pulse's changed entries onto the villages a client already knows,
 * returning a new map keyed by the village token. Villages not mentioned keep
 * their previous stage and fort.
 */
export function mergeVillages(
  known: Readonly<Record<string, PulseVillage>>,
  changes: readonly PulseVillage[],
): Record<string, PulseVillage> {
  const out: Record<string, PulseVillage> = { ...known };
  for (const change of changes) {
    out[change.id] = { ...change };
  }
  return out;
}
