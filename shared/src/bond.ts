// Bond between a player and a creature (cohesion audit #10, ADR-0175).
//
// Bond is a 0-100 number on every creature that rises as the two of you spend
// time together: guarding a den, fighting side by side, being tended after a
// knock-out, and working together on a catch. It is stored on the creature row
// and only ever changes through `award_bond` / `set_creature_nickname` in
// Postgres (the Worker passes the numbers, never the client).
//
// Bond never decays below the tier it has reached (migration 0058's trigger
// clamps any decrease to the floor of the highest tier reached). Tiers unlock
// things: a nickname at Trusted (30), order slots at Devoted (60, already coded
// in data/orders.json `slots.bondUnlock`) and evolution branches (ADR-0176).

export const BOND = {
  max: 100,
  /** Largest single award accepted by `award_bond` (Postgres clamps to this too). */
  awardMax: 5,
  /** Most bond one creature can gain in one UTC day. */
  dailyCap: 12,
  /** Bond needed to give a creature a nickname. */
  nicknameAt: 30,
} as const;

export type BondTier = 0 | 1 | 2 | 3 | 4;

export interface BondTierDef {
  tier: BondTier;
  /** Lowest bond that holds this tier. */
  min: number;
  /** Plain-words name shown on the creature card (onboarding-v2 glossary: no ids). */
  name: string;
}

export const BOND_TIERS: readonly BondTierDef[] = [
  { tier: 0, min: 0, name: "New companion" },
  { tier: 1, min: 10, name: "Warming up" },
  { tier: 2, min: 30, name: "Trusted" },
  { tier: 3, min: 60, name: "Devoted" },
  { tier: 4, min: 85, name: "Inseparable" },
];

/** Bond awarded by each kind of time spent together. */
export const BOND_AWARDS = {
  tend: 2,
  guard: 1,
  battleWin: 2,
  battleLoss: 1,
  catchCaught: 2,
  catchEscaped: 1,
} as const;

export type BondSource = keyof typeof BOND_AWARDS;

/** Reads anything (a row, a request body, an old server) as a bond 0-100. */
export function normaliseBond(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.min(BOND.max, Math.max(0, Math.floor(n)));
}

export function bondTierOf(bond: number): BondTier {
  const value = normaliseBond(bond);
  let tier: BondTier = 0;
  for (const def of BOND_TIERS) {
    if (value >= def.min) {
      tier = def.tier;
    }
  }
  return tier;
}

/** The lowest bond a creature that reached `tier` can fall to (it never decays below it). */
export function bondTierFloor(tier: BondTier): number {
  return BOND_TIERS[tier]?.min ?? 0;
}

export function bondTierName(bond: number): string {
  return bondTierDef(bond).name;
}

export function bondTierDef(bond: number): BondTierDef {
  const tier = bondTierOf(bond);
  return BOND_TIERS.find((def) => def.tier === tier) ?? (BOND_TIERS[0] as BondTierDef);
}

/** The next tier and how much bond is still needed, or null at the top. */
export function bondNextTier(
  bond: number,
): { name: string; min: number; remaining: number } | null {
  const value = normaliseBond(bond);
  const next = BOND_TIERS.find((def) => def.min > value);
  return next ? { name: next.name, min: next.min, remaining: next.min - value } : null;
}

/**
 * The preview of what an award would do (the Worker's actual award goes through
 * `award_bond`): clamped to the per-award cap, the daily cap and 100.
 */
export function bondAfterAward(
  bond: number,
  amount: number,
  dayGain = 0,
): { bond: number; added: number } {
  const start = normaliseBond(bond);
  const wanted = Math.min(BOND.awardMax, Math.max(0, Math.floor(Number(amount) || 0)));
  const roomToday = Math.max(0, BOND.dailyCap - Math.max(0, Math.floor(Number(dayGain) || 0)));
  const added = Math.min(wanted, roomToday, BOND.max - start);
  return { bond: start + added, added };
}

/** One plain line for a creature card: "Bond 34 · Trusted (26 to Devoted)". */
export function bondText(bond: number): string {
  const value = normaliseBond(bond);
  const next = bondNextTier(value);
  const head = `Bond ${value} · ${bondTierName(value)}`;
  return next ? `${head} (${next.remaining} to ${next.name})` : head;
}

/** What keeping a creature's bond rising asks of the player, in plain words. */
export const BOND_HOW_TO =
  "Bond rises when you guard a den together, fight side by side, tend a knocked-out creature and go on catches together. It never drops below a tier you have reached.";

export function nicknameAllowed(bond: number): boolean {
  return normaliseBond(bond) >= BOND.nicknameAt;
}

export const NICKNAME_MAX = 16;

export type NicknameCheck =
  { ok: true; nickname: string | null } | { ok: false; reason: "too_long" | "bad_characters" };

/**
 * Code points a nickname may not carry: C0 controls, DEL, zero-width joiner
 * marks and the bidi overrides that could flip text another player reads.
 */
const NICKNAME_BAD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x1f],
  [0x7f, 0x7f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

/**
 * Clean a player-typed nickname: trimmed, 1-16 characters, no control
 * characters. An empty string clears it (null).
 */
export function parseNickname(value: unknown): NicknameCheck {
  if (value === null || value === undefined) {
    return { ok: true, nickname: null };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "bad_characters" };
  }
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length === 0) {
    return { ok: true, nickname: null };
  }
  if (trimmed.length > NICKNAME_MAX) {
    return { ok: false, reason: "too_long" };
  }
  for (const char of trimmed) {
    const code = char.codePointAt(0) ?? 0;
    if (NICKNAME_BAD_RANGES.some(([lo, hi]) => code >= lo && code <= hi)) {
      return { ok: false, reason: "bad_characters" };
    }
  }
  return { ok: true, nickname: trimmed };
}
