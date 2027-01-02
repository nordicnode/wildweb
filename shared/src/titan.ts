// Titan hunt rules (docs/design/titans.md sections 3.3-3.5, ADR-0572).
//
// A Titan is a world boss with one shared HP pool the whole playerbase
// drains together, and personal loot: each player earns on their own
// actions, so a newcomer is never shut out and there is no kill to steal.
// This module is the pure model only — turnout scaling, phases, contribution
// modifiers, the daily cap, the participation window and loot tiers. It is
// server-authoritative by construction: the Worker will run the bout, apply
// these numbers and own HP, energy, caps and timers; the client only
// previews. Nothing here knows a site, domain or URL (ADR-0043): reach is a
// biome/far flag derived on-device, so a strike never tells the server where
// the player is browsing. KO-only, as everywhere: nothing is ever lost.
//
// Wired by world boss v1 (ADR-0573): shared/src/world-boss.ts and
// server/src/world-boss.ts run the strike bout, turnout-scaled HP
// (titanHpMax from real 7-day actives), phases, shield, daily cap and
// personal loot tiers against one shared HP pool. Still PARTIAL: no
// Capital calendar, support roles, squad bouts, Far Echo, egg chest or
// card yet (titans.md milestones T2-T3).

export const TITAN = {
  /** Strike bout energy (titans.md 3.3). */
  strikeEnergyCost: 3,
  /** Support role energy: Ward, Scout, Cleanse, Tend (3.3). */
  supportEnergyCost: 2,
  /** Bout length cap in rounds; Cautious stance halves it (3.3). */
  maxRounds: 8,
  cautiousMaxRounds: 4,
  /** Hard cap on Titan actions per account per day, same for everyone (3.3). */
  dailyActionCap: 6,
  /** Attempts per player the HP pool is sized for (3.4). */
  attemptsPerPlayer: 4,
  /** Share of expected turnout damage the pool holds, in basis points (3.4). */
  hpTurnoutBp: 6_500,
  /** Next-Titan HP adjustment after an early kill or a survival, bp (3.4). */
  hpAdjustBp: 1_500,
  /** A Calm Titan (Cleanse finished) starts this much lighter, bp (3.1). */
  calmHpBp: 1_500,
  /** Damage from outside the Titan's biome ("Far Echo"), bp (3.2). */
  farEchoBp: 6_000,
  /** Squad bout bonus, bp (3.3). */
  squadBonusBp: 12_000,
  /** Surge Hour contribution bonus, bp (3.1). */
  surgeBonusBp: 12_500,
  /** Bulwark shield: damage kept while the Ward meter is unfilled, bp (3.4). */
  bulwarkShieldBp: 2_500,
  /** Actions this long after the kill still count toward participation (3.4). */
  killGraceMs: 10 * 60_000,
  /** Accounts younger than this earn T1 only (3.5). */
  newAccountDays: 3,
  /** Actions needed for loot tiers 2 and 3; tier 1 is a single action (3.5). */
  tier2Actions: 4,
  tier3Actions: 10,
  /** Events without a Titan-touched egg before T3 guarantees one (3.5). */
  eggPityEvents: 3,
} as const;

export type TitanPhase = "awakening" | "bulwark" | "frenzy" | "defeated";

/** Where a strike comes from, derived on-device; never a site or domain. */
export type TitanReach = "biome" | "far";

export type TitanOutcome = "kill" | "survived";
export type TitanPreviousOutcome = "early-kill" | "kill" | "survived";

const TITAN_PHASE_LINES: Readonly<Record<TitanPhase, string>> = {
  awakening: "The Titan has woken. Every strike counts toward your own reward.",
  bulwark: "Its shield is up. Fill the Ward meter together, or strikes land soft.",
  frenzy: "It is cornered and lashing out. Keep going — the end is close.",
  defeated: "The Titan sleeps again. Everyone who helped earns their own chest.",
};

export function titanPhaseLine(phase: TitanPhase): string {
  return TITAN_PHASE_LINES[phase];
}

function safeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * The shared HP pool, scaled to turnout (3.4):
 * `activePlayers7d x 4 attempts x medianBoutDamage x 0.65`, so a normal
 * turnout lands the kill late in the Hunt. An early kill makes the next
 * Titan 15% tougher, a survival 15% lighter, and a Calm Titan (the Cleanse
 * meter finished) starts 15% lighter. Returns 0 when turnout data is
 * missing — the server must not spawn a Titan it cannot size.
 */
export function titanHpMax(input: {
  activePlayers7d: number;
  medianBoutDamage: number;
  previousOutcome?: TitanPreviousOutcome | null;
  calm?: boolean;
}): number {
  const players = safeCount(input.activePlayers7d);
  const median = Number.isFinite(input.medianBoutDamage) ? Math.max(0, input.medianBoutDamage) : 0;
  if (players === 0 || median === 0) {
    return 0;
  }
  let hp = (players * TITAN.attemptsPerPlayer * median * TITAN.hpTurnoutBp) / 10_000;
  if (input.previousOutcome === "early-kill") {
    hp *= 1 + TITAN.hpAdjustBp / 10_000;
  } else if (input.previousOutcome === "survived") {
    hp *= 1 - TITAN.hpAdjustBp / 10_000;
  }
  if (input.calm) {
    hp *= 1 - TITAN.calmHpBp / 10_000;
  }
  return Math.max(1, Math.round(hp));
}

/** Phase from the shared pool: Awakening above 60%, Bulwark to 25%, Frenzy below (3.4). */
export function titanPhase(hp: number, maxHp: number): TitanPhase {
  if (!(maxHp > 0) || !(hp > 0)) {
    return "defeated";
  }
  if (hp * 5 > maxHp * 3) {
    return "awakening";
  }
  if (hp * 4 > maxHp) {
    return "bulwark";
  }
  return "frenzy";
}

/**
 * What one bout contributes to the shared pool (3.2-3.4): full damage from
 * the Titan's biome, 60% as a Far Echo from anywhere else, a quarter while
 * the Bulwark shield stands (until the Ward meter fills), +20% in a squad
 * and +25% in a Surge Hour. A landed hit always chips at least 1; a
 * defeated Titan takes nothing.
 */
export function titanContribution(input: {
  rawDamage: number;
  phase: TitanPhase;
  reach: TitanReach;
  wardMeterFull?: boolean;
  squad?: boolean;
  surge?: boolean;
}): number {
  const raw = Number.isFinite(input.rawDamage) ? Math.floor(input.rawDamage) : 0;
  if (raw <= 0 || input.phase === "defeated") {
    return 0;
  }
  let bp = input.reach === "far" ? TITAN.farEchoBp : 10_000;
  if (input.phase === "bulwark" && !input.wardMeterFull) {
    bp = (bp * TITAN.bulwarkShieldBp) / 10_000;
  }
  if (input.squad) {
    bp = (bp * TITAN.squadBonusBp) / 10_000;
  }
  if (input.surge) {
    bp = (bp * TITAN.surgeBonusBp) / 10_000;
  }
  return Math.max(1, Math.round((raw * bp) / 10_000));
}

/** Apply contribution to the shared pool, clamped at zero; overkill is reported, never banked. */
export function applyTitanDamage(input: { hp: number; maxHp: number; damage: number }): {
  hp: number;
  dealt: number;
  overkill: number;
  defeated: boolean;
  phaseBefore: TitanPhase;
  phaseAfter: TitanPhase;
} {
  const hp = safeCount(input.hp);
  const damage = safeCount(input.damage);
  const dealt = Math.min(hp, damage);
  const nextHp = hp - dealt;
  return {
    hp: nextHp,
    dealt,
    overkill: damage - dealt,
    defeated: nextHp === 0,
    phaseBefore: titanPhase(hp, input.maxHp),
    phaseAfter: titanPhase(nextHp, input.maxHp),
  };
}

/** The 6-a-day cap is the real limiter, and it is the same for every account (3.3). */
export function titanActionAllowed(input: { actionsToday: number }): boolean {
  return safeCount(input.actionsToday) < TITAN.dailyActionCap;
}

/**
 * Whether an action counts toward participation (3.4): inside the Hunt
 * window, or in the 10 minutes after the kill so nobody misses out by
 * seconds. The server's clock decides; these are its timestamps.
 */
export function titanParticipationCounts(input: {
  actedAtMs: number;
  startsAtMs: number;
  endsAtMs: number;
  defeatedAtMs?: number | null;
}): boolean {
  if (!Number.isFinite(input.actedAtMs) || input.actedAtMs < input.startsAtMs) {
    return false;
  }
  if (input.actedAtMs <= input.endsAtMs) {
    return true;
  }
  return (
    input.defeatedAtMs != null &&
    Number.isFinite(input.defeatedAtMs) &&
    input.actedAtMs <= input.defeatedAtMs + TITAN.killGraceMs
  );
}

export type TitanLootTier = 0 | 1 | 2 | 3;

/**
 * Personal loot tier from actions, never damage (3.5), so a newcomer earns
 * what a veteran earns: T1 at 1 action, T2 at 4, T3 at 10 across the Surge
 * and Hunt. Accounts under 3 days old earn T1 only.
 */
export function titanLootTier(input: { actions: number; accountAgeDays: number }): TitanLootTier {
  const actions = safeCount(input.actions);
  if (actions === 0) {
    return 0;
  }
  if (!(input.accountAgeDays >= TITAN.newAccountDays)) {
    return 1;
  }
  if (actions >= TITAN.tier3Actions) {
    return 3;
  }
  if (actions >= TITAN.tier2Actions) {
    return 2;
  }
  return 1;
}

/**
 * What a player earns, as a tier and a chest fraction — the chest contents
 * themselves are an economy call for the server slice, not invented here.
 * A kill pays the full chest for your tier and T2+ rolls for the
 * Titan-touched egg (guaranteed at T3 after 3 events without one); a
 * survival still pays half the T1 chest. Loot is never taken back.
 */
export function titanReward(input: {
  actions: number;
  accountAgeDays: number;
  outcome: TitanOutcome;
  eventsSinceEgg?: number;
}): { tier: TitanLootTier; chestFractionBp: number; eggRoll: boolean; eggGuaranteed: boolean } {
  const tier = titanLootTier(input);
  if (tier === 0) {
    return { tier, chestFractionBp: 0, eggRoll: false, eggGuaranteed: false };
  }
  if (input.outcome === "survived") {
    return { tier, chestFractionBp: 5_000, eggRoll: false, eggGuaranteed: false };
  }
  return {
    tier,
    chestFractionBp: 10_000,
    eggRoll: tier >= 2,
    eggGuaranteed: tier === 3 && safeCount(input.eventsSinceEgg ?? 0) >= TITAN.eggPityEvents,
  };
}
