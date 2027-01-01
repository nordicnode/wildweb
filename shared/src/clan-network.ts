import type { BiomeId, StatBlock } from "./types";

// Clan den network and coordination signals (ADR-0181, ADR-0182; clans.md
// phase 2). Pure rules shared by the Worker, Postgres parity tests and the
// extension. A den flies a clan's banner when one clan holds a strict majority
// of its active guards; three or more such banner dens in the map cells around
// a den make a stronghold whose guards fight 10% stronger. Pings are preset
// only ("Hold", "Help", "Strike") at a curated landmark or the clan's own den;
// nothing here ever carries a domain, URL or free text (ADR-0043).

export const CLAN_NETWORK = {
  /** Active guard posts counted: the same 72 h fade as den strength. */
  guardWindowHours: 72,
  /** A clan needs more than half of the active guard posts to fly its banner. */
  bannerShareBp: 5_001,
  /** Three or more banner dens nearby make a stronghold. */
  strongholdMinDens: 3,
  /** Map cell radius counted as "nearby" (1 = the 3x3 block of cells). */
  strongholdRadiusCells: 1,
  /** A stronghold's guards fight with 10% stronger stats. */
  strongholdStatBp: 11_000,
} as const;

export interface ClanDenNetwork {
  clanId: string | null;
  clanName: string | null;
  bannerSeed: string | null;
  /** Active guards on this den from the banner clan (0 when none). */
  guards: number;
  /** All active guards on this den. */
  totalGuards: number;
  banner: boolean;
  /** Banner dens of the same clan within the neighbourhood, this one included. */
  nearbyDens: number;
  stronghold: boolean;
}

export const CLAN_NETWORK_NONE: ClanDenNetwork = {
  clanId: null,
  clanName: null,
  bannerSeed: null,
  guards: 0,
  totalGuards: 0,
  banner: false,
  nearbyDens: 0,
  stronghold: false,
};

function int(value: unknown, min = 0, max = 1_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 80 ? value : null;
}

/** Strict parser for the den-network payload (server JSON, never throws). */
export function parseClanDenNetwork(raw: unknown): ClanDenNetwork | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const banner = r.banner === true;
  return {
    clanId: text(r.clanId),
    clanName: text(r.clanName),
    bannerSeed: text(r.bannerSeed),
    guards: int(r.guards, 0, 100),
    totalGuards: int(r.totalGuards, 0, 100),
    banner,
    nearbyDens: int(r.nearbyDens, 0, 1000),
    stronghold: r.stronghold === true,
  };
}

/** Stats of guards in a stronghold den (x1.10, floored, at least 1 each). */
export function strongholdStats(stats: StatBlock): StatBlock {
  const out = { ...stats };
  for (const key of Object.keys(out) as Array<keyof StatBlock>) {
    const value = out[key];
    if (typeof value === "number") {
      out[key] = Math.max(1, Math.floor((value * CLAN_NETWORK.strongholdStatBp) / 10_000));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Coordination pings (preset only: no free-text chat)

export const CLAN_PING_KINDS = ["hold", "help", "strike"] as const;
export type ClanPingKind = (typeof CLAN_PING_KINDS)[number];

export interface ClanPingDef {
  kind: ClanPingKind;
  label: string;
}

export const CLAN_PINGS: readonly ClanPingDef[] = [
  { kind: "hold", label: "Hold" },
  { kind: "help", label: "Help" },
  { kind: "strike", label: "Strike" },
];

export const CLAN_PING = {
  /** One ping per member per this many milliseconds. */
  cooldownMs: 10 * 60 * 1000,
  /** At most this many pings per clan in a rolling hour. */
  hourlyPerClan: 6,
  /** The clan keeps at most this many recent pings. */
  ringSize: 50,
  /** Pings count after 24 h in the clan (same delay as contributions). */
  minMembershipHours: 24,
} as const;

export type ClanPingTargetKind = "landmark" | "den";

/** Preset labels for the clan's own dens, one per biome. */
export const CLAN_PING_DEN_LABELS: Record<BiomeId, string> = {
  swamp: "Swamp den",
  bazaar: "Bazaar den",
  caverns: "Caverns den",
  reef: "Reef den",
  jungle: "Jungle den",
  highlands: "Highlands den",
};

export function isClanPingKind(value: unknown): value is ClanPingKind {
  return typeof value === "string" && (CLAN_PING_KINDS as readonly string[]).includes(value);
}

export function clanPingLabel(kind: string): string {
  return CLAN_PINGS.find((p) => p.kind === kind)?.label ?? "Call";
}

export function clanPingDenLabel(biome: BiomeId): string {
  return CLAN_PING_DEN_LABELS[biome];
}

/** Curated landmark name shape ("Prefix Suffix", same word lists as regions). */
const LANDMARK_NAME_RE = /^[A-Z][a-z]{2,15} [A-Z][a-z]{2,15}$/;

/**
 * Whether a preset target is allowed: a curated landmark name or one of the
 * six den labels. Free text never passes, so a ping can never carry anything
 * a player typed (no domains, no chat).
 */
export function isClanPingTarget(targetKind: string, label: string): boolean {
  if (targetKind === "den") {
    return (Object.values(CLAN_PING_DEN_LABELS) as string[]).includes(label);
  }
  if (targetKind === "landmark") {
    return LANDMARK_NAME_RE.test(label);
  }
  return false;
}

/** Plain-words ping sentence for the activity Log and the clan card. */
export function clanPingText(input: {
  clanName: string;
  kind: string;
  target: string;
}): string {
  return `The ${input.clanName} call ${clanPingLabel(input.kind)} at ${input.target}.`;
}
