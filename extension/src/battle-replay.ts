import {
  type BattleEventV2,
  type BattleLog,
  type BattleLogFighter,
  type BattleLogV2,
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
/** v2 replays advance per action (ADR-0118), about 0.35 s each (design 10.1). */
export const REPLAY_ACTION_MS = 350;

export interface ReplayFrame {
  /** 0 is the line-up before the first blow. */
  round: number;
  /** HP of every fighter (log order) at the end of this round/action. */
  hp: number[];
  /** Blows landed this round/action, in order, for hit numbers. */
  hits: Array<{ actor: number; target: number; damage: number }>;
  /** Optional per-action caption (v2, ADR-0118). */
  label?: string;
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

/** True when a v2 replay log has the expected shape and real fighter indices. */
export function isValidBattleLogV2(log: unknown): log is BattleLogV2 {
  if (typeof log !== "object" || log === null) {
    return false;
  }
  const candidate = log as Partial<BattleLogV2>;
  if (
    candidate.v !== 2 ||
    (candidate.winner !== "attacker" && candidate.winner !== "defender") ||
    typeof candidate.turns !== "number" ||
    !Array.isArray(candidate.combatants) ||
    !Array.isArray(candidate.events) ||
    candidate.combatants.length === 0
  ) {
    return false;
  }
  const combatants = candidate.combatants;
  if (
    !combatants.every(
      (c) =>
        typeof c?.id === "string" &&
        (c.side === "attacker" || c.side === "defender") &&
        typeof c.speciesId === "string" &&
        typeof c.maxHp === "number" &&
        c.maxHp > 0 &&
        typeof c.maxStamina === "number" &&
        Array.isArray(c.techniques),
    )
  ) {
    return false;
  }
  const indexOk = (idx: unknown) =>
    typeof idx === "number" && Number.isInteger(idx) && combatants[idx] !== undefined;
  for (const event of candidate.events) {
    if (!Array.isArray(event) || event.length < 2) {
      return false;
    }
    const [turn, kind] = event;
    if (typeof turn !== "number" || !Number.isFinite(turn) || typeof kind !== "string") {
      return false;
    }
    if (kind === "hit") {
      if (!indexOk(event[2]) || !indexOk(event[3]) || typeof event[5] !== "number") {
        return false;
      }
      if (combatants[event[2] as number]?.side === combatants[event[3] as number]?.side) {
        return false;
      }
    } else if (kind === "ko" || kind === "enter") {
      if (!indexOk(event[2])) {
        return false;
      }
    } else if (kind === "end") {
      if (event[2] !== "attacker" && event[2] !== "defender") {
        return false;
      }
    }
  }
  return true;
}

/** True for a valid v1 or v2 battle log. */
export function isValidAnyBattleLog(log: unknown): log is BattleLog | BattleLogV2 {
  return isValidBattleLog(log) || isValidBattleLogV2(log);
}

/** Narrows a union log to its v2 shape (v1 keeps `v: number` for frozen compatibility). */
export function isBattleLogV2(log: BattleLog | BattleLogV2): log is BattleLogV2 {
  const candidate = log as Partial<BattleLogV2>;
  return (
    candidate.v === 2 && Array.isArray(candidate.combatants) && Array.isArray(candidate.events)
  );
}

/** Fighters of either log version, in log order. */
export function logFighters(log: BattleLog | BattleLogV2): BattleLogFighter[] {
  if (!isBattleLogV2(log)) {
    return log.fighters;
  }
  return log.combatants.map((combatant) => ({
    id: combatant.id,
    side: combatant.side,
    speciesId: combatant.speciesId,
    maxHp: combatant.maxHp,
  }));
}

function speciesLabel(speciesId: string): string {
  return speciesId.replaceAll("-", " ");
}

function v2FighterLabels(combatants: BattleLogV2["combatants"]): string[] {
  const totals = new Map<string, number>();
  for (const c of combatants) {
    const key = `${c.side}:${c.speciesId}`;
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return combatants.map((c) => {
    const key = `${c.side}:${c.speciesId}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const species = speciesLabel(c.speciesId);
    const side = c.side === "attacker" ? "Attacker" : "Defender";
    return (totals.get(key) ?? 0) > 1 ? `${side} ${species} ${n}` : `${side} ${species}`;
  });
}

/**
 * Per-action replay frames for a v2 log (ADR-0118): one frame per action
 * (technique, Rest or Withdraw), with HP and hit numbers updated by the events
 * that follow it. The opening line-up frame comes first.
 */
export function buildReplayV2(log: BattleLogV2): Replay {
  const fighters = logFighters(log);
  const labels = v2FighterLabels(log.combatants);
  const hp = fighters.map((fighter) => fighter.maxHp);
  const frames: ReplayFrame[] = [{ round: 0, hp: [...hp], hits: [] }];
  let current: ReplayFrame | null = null;
  const ensureCurrent = (turn: number): ReplayFrame => {
    if (!current) {
      current = { round: turn, hp: [...hp], hits: [], label: `Turn ${turn}` };
      frames.push(current);
    }
    return current;
  };
  for (const event of log.events) {
    const turn = event[0] as number;
    const kind = event[1];
    if (kind === "tech") {
      const actor = event[2] as number;
      const tech = event[3] as number;
      const combatant = log.combatants[actor];
      const techId = combatant?.techniques[tech] ?? "technique";
      current = {
        round: turn,
        hp: [...hp],
        hits: [],
        label: `Turn ${turn}: ${labels[actor] ?? "Unknown"} used ${speciesLabel(techId)}`,
      };
      frames.push(current);
      continue;
    }
    if (kind === "rest" || kind === "withdraw") {
      const actor = event[2] as number;
      current = {
        round: turn,
        hp: [...hp],
        hits: [],
        label: `Turn ${turn}: ${labels[actor] ?? "Unknown"} ${kind === "rest" ? "rested" : "withdrew"}`,
      };
      frames.push(current);
      continue;
    }
    if (kind === "round") {
      continue;
    }
    const frame = ensureCurrent(turn);
    if (kind === "hit") {
      const actor = event[2] as number;
      const target = event[3] as number;
      const damage = event[5] as number;
      const hpAfter = event[6] as number;
      hp[target] = Math.max(0, hpAfter);
      frame.hits.push({ actor, target, damage });
      frame.hp = [...hp];
    } else if (kind === "tick" || kind === "heal") {
      const actor = event[2] as number;
      const hpAfter = kind === "tick" ? (event[5] as number) : (event[4] as number);
      hp[actor] = Math.max(0, hpAfter);
      frame.hp = [...hp];
    } else if (kind === "hazard-hit") {
      const actor = event[2] as number;
      hp[actor] = Math.max(0, event[5] as number);
      frame.hp = [...hp];
    } else if (kind === "recoil") {
      const actor = event[2] as number;
      hp[actor] = Math.max(0, event[4] as number);
      frame.hp = [...hp];
    } else if (kind === "passive-hit") {
      const actor = event[2] as number;
      hp[actor] = Math.max(0, event[5] as number);
      frame.hp = [...hp];
    } else if (kind === "enter") {
      const actor = event[2] as number;
      hp[actor] = Math.max(0, event[3] as number);
      frame.hp = [...hp];
    } else if (kind === "ko") {
      const actor = event[2] as number;
      hp[actor] = 0;
      frame.hp = [...hp];
    }
  }
  return { fighters, frames };
}

/** Replay frames for either engine version. */
export function buildReplayAny(log: BattleLog | BattleLogV2): Replay {
  return isBattleLogV2(log) ? buildReplayV2(log) : buildReplay(log);
}

export function hpPercent(hp: number, maxHp: number): number {
  if (maxHp <= 0) {
    return 0;
  }
  return Math.round((Math.max(0, Math.min(hp, maxHp)) / maxHp) * 100);
}

export function outcomeText(
  log: BattleLog | BattleLogV2,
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
  const hadFight = isBattleLogV2(log)
    ? log.turns > 0 && log.events.some((event) => event[1] === "hit")
    : log.rounds > 0 && log.hits.length > 0;
  return {
    title: "Defeat",
    detail: hadFight
      ? "The defenders held the den. Knocked-out creatures recover at home in 8 hours."
      : "The defenders held the den.",
  };
}

/**
 * Plain-words line for the creature that stayed home on a first loss
 * (ADR-0142), or null when nobody did. Pure and DOM-free.
 */
export function stayedHomeLine(names: readonly string[]): string | null {
  if (names.length === 0) {
    return null;
  }
  return `${names.join(", ")} stayed home on this first loss and ${
    names.length === 1 ? "is" : "are"
  } ready to fight again.`;
}

/**
 * Text lines for a stored battle log (ADR-0105): the line-up, every blow in
 * round order, and the outcome. Pure, so the den card's text replay is unit
 * tested without a DOM.
 */
export function battleTextLines(log: BattleLog | BattleLogV2): string[] {
  if (isBattleLogV2(log)) {
    return battleTextLinesV2(log);
  }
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

/** Text lines for a stored v2 battle log (ADR-0118): line-up, key events, outcome. */
export function battleTextLinesV2(log: BattleLogV2): string[] {
  const labels = v2FighterLabels(log.combatants);
  const side = (wanted: "attacker" | "defender") =>
    log.combatants.flatMap((c, i) => (c.side === wanted ? [labels[i] as string] : []));
  const lines = [
    `Attackers: ${side("attacker").join(", ") || "none"} vs Defenders: ${side("defender").join(", ") || "none"}.`,
  ];
  const label = (idx: number) => labels[idx] ?? "Unknown";
  const species = (idx: number) => speciesLabel(log.combatants[idx]?.speciesId ?? "unknown");
  for (const event of log.events) {
    const turn = event[0] as number;
    const kind = event[1];
    if (kind === "hit") {
      lines.push(
        `Turn ${turn}: ${label(event[2] as number)} hits ${label(event[3] as number)} for ${event[5]} (${event[6]} HP left).`,
      );
    } else if (kind === "miss") {
      lines.push(`Turn ${turn}: ${label(event[2] as number)} misses ${label(event[3] as number)}.`);
    } else if (kind === "block") {
      lines.push(
        `Turn ${turn}: ${label(event[3] as number)} blocks ${label(event[2] as number)} (${event[5]}).`,
      );
    } else if (kind === "status") {
      lines.push(`Turn ${turn}: ${label(event[2] as number)} is ${String(event[3])}.`);
    } else if (kind === "heal") {
      lines.push(
        `Turn ${turn}: ${label(event[2] as number)} heals ${event[3]} (${event[4]} HP left).`,
      );
    } else if (kind === "withdraw") {
      lines.push(`Turn ${turn}: ${label(event[2] as number)} withdraws.`);
    } else if (kind === "enter") {
      lines.push(`Turn ${turn}: ${label(event[2] as number)} enters the field.`);
    } else if (kind === "synergy") {
      lines.push(
        `Turn ${turn}: ${label(event[3] as number)} empowers ${label(event[2] as number)}'s ${species(event[2] as number)} technique.`,
      );
    } else if (kind === "ko") {
      lines.push(`Turn ${turn}: ${label(event[2] as number)} is knocked out.`);
    }
  }
  const outcome = log.winner === "attacker" ? "Attackers win" : "Defenders hold";
  lines.push(`${outcome} in ${log.turns} ${log.turns === 1 ? "turn" : "turns"}.`);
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

/**
 * Cycles the 3-creature formation (ADR-0118): with three picked creatures,
 * returns the next active pair so the reserve rotates in. With fewer than
 * three picked there is no choice and the current pair is returned.
 */
export function cycleFormation(
  selected: readonly string[],
  active?: readonly string[] | null,
): string[] {
  if (selected.length < 3) {
    return selected.slice(0, Math.min(2, selected.length));
  }
  const current =
    active && active.length === 2 && active.every((id) => selected.includes(id))
      ? [...active]
      : selected.slice(0, 2);
  const reserve = selected.find((id) => !current.includes(id));
  if (!reserve) {
    return current;
  }
  return [current[1] as string, reserve];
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
