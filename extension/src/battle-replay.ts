import {
  type BattleLog,
  type BattleLogFighter,
  CHALLENGE,
  type CreatureStatus,
  koStateAt,
  type TribeId,
} from "@wildweb/shared";

// Challenge picker and battle replay logic for the side panel (M4-1, ADR-0031).
// Pure apart from the scheduler the player is given, so it is unit-tested
// without a DOM. The server already decided the battle; this only replays the
// round-by-round log it returned.

/** How long each round shows on screen. */
export const REPLAY_ROUND_MS = 450;

export interface ReplayFrame {
  /** 0 is the line-up before the first blow. */
  round: number;
  /** HP of every fighter (log order) at the end of this round. */
  hp: number[];
  /** Blows landed this round, in order, for hit numbers. */
  hits: Array<{ actor: number; target: number; damage: number }>;
}

export interface Replay {
  fighters: BattleLogFighter[];
  frames: ReplayFrame[];
}

/** True when every hit points at a real fighter on the other side. Guards the UI against a bad body. */
export function isValidBattleLog(log: unknown): log is BattleLog {
  if (typeof log !== "object" || log === null) {
    return false;
  }
  const candidate = log as Partial<BattleLog>;
  if (
    !Array.isArray(candidate.fighters) ||
    !Array.isArray(candidate.hits) ||
    (candidate.winner !== "attacker" && candidate.winner !== "defender")
  ) {
    return false;
  }
  const fighters = candidate.fighters;
  if (
    !fighters.every(
      (f) =>
        typeof f?.id === "string" &&
        (f.side === "attacker" || f.side === "defender") &&
        typeof f.maxHp === "number" &&
        f.maxHp > 0,
    )
  ) {
    return false;
  }
  return candidate.hits.every(
    (hit) =>
      Array.isArray(hit) &&
      hit.length === 5 &&
      hit.every((n) => typeof n === "number" && Number.isFinite(n)) &&
      fighters[hit[1]] !== undefined &&
      fighters[hit[2]] !== undefined &&
      fighters[hit[1]]?.side !== fighters[hit[2]]?.side,
  );
}

/** One frame per round, plus the opening line-up. */
export function buildReplay(log: BattleLog): Replay {
  const hp = log.fighters.map((fighter) => fighter.maxHp);
  const frames: ReplayFrame[] = [{ round: 0, hp: [...hp], hits: [] }];
  let current: ReplayFrame | null = null;
  for (const [round, actor, target, damage, hpAfter] of log.hits) {
    if (!current || current.round !== round) {
      if (current) {
        frames.push(current);
      }
      current = { round, hp: [], hits: [] };
    }
    hp[target] = Math.max(0, hpAfter);
    current.hits.push({ actor, target, damage });
    current.hp = [...hp];
  }
  if (current) {
    frames.push(current);
  }
  return { fighters: log.fighters, frames };
}

export function hpPercent(hp: number, maxHp: number): number {
  if (maxHp <= 0) {
    return 0;
  }
  return Math.round((Math.max(0, Math.min(hp, maxHp)) / maxHp) * 100);
}

export function outcomeText(
  log: BattleLog,
  flipped: boolean,
  ownerTribeName: string,
): { title: string; detail: string } {
  if (log.winner === "attacker") {
    return {
      title: "Victory!",
      detail: flipped
        ? `The den is now held by ${ownerTribeName}. Your standing creatures guard it.`
        : "Your creatures won.",
    };
  }
  return {
    title: "Defeat",
    detail:
      log.rounds > 0 && log.hits.length > 0
        ? "The defenders held the den. Knocked-out creatures recover at home in 8 hours."
        : "The defenders held the den.",
  };
}

/**
 * Text lines for a stored battle log (ADR-0105): the line-up, every blow in
 * round order, and the outcome. Pure, so the den card's text replay is unit
 * tested without a DOM.
 */
export function battleTextLines(log: BattleLog): string[] {
  const totals = new Map<string, number>();
  for (const fighter of log.fighters) {
    const key = `${fighter.side}:${fighter.speciesId}`;
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const labels = log.fighters.map((fighter) => {
    const key = `${fighter.side}:${fighter.speciesId}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const species = fighter.speciesId.replaceAll("-", " ");
    const side = fighter.side === "attacker" ? "Attacker" : "Defender";
    return (totals.get(key) ?? 0) > 1 ? `${side} ${species} ${n}` : `${side} ${species}`;
  });
  const side = (wanted: BattleLogFighter["side"]) =>
    log.fighters.flatMap((fighter, i) => (fighter.side === wanted ? [labels[i] as string] : []));
  const lines = [
    `Attackers: ${side("attacker").join(", ") || "none"} vs Defenders: ${side("defender").join(", ") || "none"}.`,
  ];
  for (const [round, actor, target, damage, hpAfter] of log.hits) {
    lines.push(
      `Round ${round}: ${labels[actor] ?? "Unknown"} hits ${labels[target] ?? "Unknown"} for ${damage} (${hpAfter} HP left).`,
    );
  }
  const outcome = log.winner === "attacker" ? "Attackers win" : "Defenders hold";
  lines.push(`${outcome} in ${log.rounds} ${log.rounds === 1 ? "round" : "rounds"}.`);
  return lines;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Steps through frames every `roundMs`. `skip()` jumps to the last frame.
 * `onFrame` receives the index; `onDone` fires once, after the last frame.
 */
export function createReplayPlayer(options: {
  frames: number;
  onFrame: (index: number) => void;
  onDone: () => void;
  roundMs?: number;
  scheduler?: Scheduler;
}) {
  const scheduler: Scheduler = options.scheduler ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const roundMs = options.roundMs ?? REPLAY_ROUND_MS;
  const last = Math.max(0, options.frames - 1);
  let index = 0;
  let handle: unknown = null;
  let finished = false;

  const finish = () => {
    if (finished) {
      return;
    }
    finished = true;
    if (handle !== null) {
      scheduler.clearTimeout(handle);
      handle = null;
    }
    options.onDone();
  };

  const step = () => {
    handle = null;
    if (index >= last) {
      finish();
      return;
    }
    index += 1;
    options.onFrame(index);
    handle = scheduler.setTimeout(step, roundMs);
  };

  return {
    start() {
      options.onFrame(0);
      handle = scheduler.setTimeout(step, roundMs);
    },
    skip() {
      if (finished) {
        return;
      }
      index = last;
      options.onFrame(last);
      finish();
    },
    get index() {
      return index;
    },
    get finished() {
      return finished;
    },
  };
}

// --- Picker ---------------------------------------------------------------

export interface PickerCreature {
  id: string;
  status: CreatureStatus;
  koUntil: string | null;
}

export type Availability =
  | { available: true }
  | { available: false; reason: "ko"; koRemainingMs: number }
  | { available: false; reason: "posted" };

/** Whether a creature can join a challenge at `now` (KO recovery computed on read). */
export function availabilityOf(creature: PickerCreature, now: number): Availability {
  const ko = koStateAt(creature.status, creature.koUntil, now);
  if (ko.status === "ko") {
    return { available: false, reason: "ko", koRemainingMs: ko.koRemainingMs };
  }
  if (ko.status === "posted") {
    return { available: false, reason: "posted" };
  }
  return { available: true };
}

/** Most picker rows shown at once; rosters can reach 200 (ADR-0030). */
export const MAX_PICKER_ROWS = 12;
/** Most creature cards on the home screen. */
export const MAX_HOME_CARDS = 4;

/**
 * Picker rows: healthy creatures first (strongest Bite + Vigor first), then
 * recovering ones by time left, then posted ones; capped so a big roster does
 * not bury the panel. Order is stable.
 */
export function challengeChoices<
  T extends PickerCreature & { stats: { bite: number; vigor: number } },
>(creatures: readonly T[], now: number, max = MAX_PICKER_ROWS): T[] {
  const keyed = creatures.map((creature, index) => {
    const a = availabilityOf(creature, now);
    const rank = a.available ? 0 : a.reason === "ko" ? 1 : 2;
    const sub = a.available
      ? -(creature.stats.bite + creature.stats.vigor)
      : a.reason === "ko"
        ? a.koRemainingMs
        : 0;
    return { creature, index, rank, sub };
  });
  keyed.sort((x, y) => x.rank - y.rank || x.sub - y.sub || x.index - y.index);
  return keyed.slice(0, max).map((entry) => entry.creature);
}

/**
 * Home cards: the first creature (the starter) always, then recovering
 * creatures soonest-back first so their countdowns show, then Blighted
 * creatures in care, capped.
 */
export function homeCards<T extends PickerCreature>(
  creatures: readonly T[],
  now: number,
  max = MAX_HOME_CARDS,
): T[] {
  const [first, ...rest] = creatures;
  if (!first) {
    return [];
  }
  const recovering = rest
    .map((creature) => ({ creature, a: availabilityOf(creature, now) }))
    .filter((entry) => !entry.a.available && entry.a.reason === "ko")
    .sort(
      (x, y) =>
        (x.a.available || x.a.reason !== "ko" ? 0 : x.a.koRemainingMs) -
        (y.a.available || y.a.reason !== "ko" ? 0 : y.a.koRemainingMs),
    )
    .map((entry) => entry.creature);
  // Blighted creatures still in care keep a card so their care days show (ADR-0057).
  const sick = rest.filter(
    (creature) =>
      !recovering.includes(creature) && (creature as { blighted?: boolean }).blighted === true,
  );
  return [first, ...recovering, ...sick].slice(0, Math.max(1, max));
}

/** Toggles a creature in the pick, never past the 3-creature limit. */
export function togglePick(
  selected: readonly string[],
  id: string,
  max: number = CHALLENGE.maxAttackers,
): string[] {
  if (selected.includes(id)) {
    return selected.filter((x) => x !== id);
  }
  return selected.length >= max ? [...selected] : [...selected, id];
}

/** A den can be challenged when another tribe holds it. */
export function canChallengeDen(myTribe: TribeId | null, ownerTribe: TribeId | null): boolean {
  return myTribe !== null && ownerTribe !== null && ownerTribe !== myTribe;
}

/** Fresh idempotency key for one challenge attempt (reused if that attempt is retried). */
export function newRequestId(): string {
  return globalThis.crypto.randomUUID();
}
