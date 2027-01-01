// Onboarding v2 O4 (ADR-0128, docs/design/onboarding-v2.md §6.3 and §10):
// tutorial progress saved to the account, day-one quests limited to the
// systems the player has unlocked, and the count-only First Trail funnel.
//
// Pure and import-free, so `scripts/funnel-report.ts` can load it with Node's
// type stripping. Nothing here holds browsing data: trail numbers, step bits,
// one timestamp and one setting. No site, den key, domain or URL (ADR-0043).

// ---------------------------------------------------------------------------
// The account's trail record

/** Trails 1-9 (design doc §6.3; `TRAILS` in extension/src/trail.ts, O2). */
export const TRAIL_COUNT = 9;
/** Finished trails as a bitmask: bit n-1 for trail n (O2's `completedMask`). */
export const TRAIL_DONE_MAX = (1 << TRAIL_COUNT) - 1;

/**
 * The First Trail's own steps after hatching, in order (trail 1 "first-steps"
 * in O2's trail.ts). Steps can finish in any order, so they are bits, not a
 * "highest step" number.
 */
export const FIRST_TRAIL_STEPS = ["catch", "dex", "scout", "guard", "map"] as const;
export type FirstTrailStep = (typeof FIRST_TRAIL_STEPS)[number];
export const TRAIL_STEPS_MAX = (1 << FIRST_TRAIL_STEPS.length) - 1;

/** What the account remembers about the tutorial (profiles.trail_*, migration 0061). */
export interface TrailRecord {
  /** Finished trails, bit n-1 for trail n (0..511). */
  done: number;
  /** First Trail steps done, bit i for FIRST_TRAIL_STEPS[i] (0..31). */
  steps: number;
  /** When "Skip tutorial" was pressed (ISO), or null. Set once. */
  skippedAt: string | null;
  /** The "Show everything" setting: every system visible, no trail runs. */
  showEverything: boolean;
}

export const EMPTY_TRAIL_RECORD: TrailRecord = {
  done: 0,
  steps: 0,
  skippedAt: null,
  showEverything: false,
};

/** The bit of trail `n` (1-9) in `TrailRecord.done`. */
export function trailBit(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > TRAIL_COUNT) {
    throw new Error(`trail number must be 1-${TRAIL_COUNT}`);
  }
  return 1 << (n - 1);
}

/** The bit of a First Trail step in `TrailRecord.steps`. */
export function firstTrailStepBit(step: FirstTrailStep): number {
  return 1 << FIRST_TRAIL_STEPS.indexOf(step);
}

/** A change sent by the panel (`POST /me/trail`). Bits only ever add. */
export interface TrailUpdate {
  done?: number;
  steps?: number;
  skipped?: true;
  showEverything?: boolean;
}

export type TrailUpdateParse = { ok: true; update: TrailUpdate } | { ok: false; message: string };

function isMask(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

const TRAIL_UPDATE_KEYS = new Set(["done", "steps", "skipped", "showEverything"]);

/** Validates a `POST /me/trail` body. Unknown keys are refused so typos fail loudly. */
export function parseTrailUpdate(body: unknown): TrailUpdateParse {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "Send a JSON object" };
  }
  const raw = body as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((key) => !TRAIL_UPDATE_KEYS.has(key));
  if (unknown.length > 0) {
    return { ok: false, message: `Unknown field ${unknown[0]}` };
  }
  const update: TrailUpdate = {};
  if (raw.done !== undefined) {
    if (!isMask(raw.done, TRAIL_DONE_MAX)) {
      return { ok: false, message: `done must be a whole number from 0 to ${TRAIL_DONE_MAX}` };
    }
    update.done = raw.done;
  }
  if (raw.steps !== undefined) {
    if (!isMask(raw.steps, TRAIL_STEPS_MAX)) {
      return { ok: false, message: `steps must be a whole number from 0 to ${TRAIL_STEPS_MAX}` };
    }
    update.steps = raw.steps;
  }
  if (raw.skipped !== undefined) {
    if (raw.skipped !== true) {
      return { ok: false, message: "skipped can only be true (skipping cannot be undone)" };
    }
    update.skipped = true;
  }
  if (raw.showEverything !== undefined) {
    if (typeof raw.showEverything !== "boolean") {
      return { ok: false, message: "showEverything must be true or false" };
    }
    update.showEverything = raw.showEverything;
  }
  if (Object.keys(update).length === 0) {
    return { ok: false, message: "Send done, steps, skipped or showEverything" };
  }
  return { ok: true, update };
}

/**
 * The record after an update, as `trail_save` (migration 0061) computes it:
 * finished trails and steps are OR-ed in and never cleared (a replay or an
 * older device cannot un-finish anything), the skip time is set once, and
 * Show everything takes the value sent.
 */
export function mergeTrailRecord(
  record: TrailRecord,
  update: TrailUpdate,
  nowIso: string,
): TrailRecord {
  return {
    done: (record.done | (update.done ?? 0)) & TRAIL_DONE_MAX,
    steps: (record.steps | (update.steps ?? 0)) & TRAIL_STEPS_MAX,
    skippedAt: record.skippedAt ?? (update.skipped ? nowIso : null),
    showEverything: update.showEverything ?? record.showEverything,
  };
}

// ---------------------------------------------------------------------------
// Which quest systems a player has unlocked

/** Game systems a quest can ask for. */
export type QuestSystem = "catch" | "dex" | "scout" | "guard" | "tend" | "challenge" | "blight";

export const QUEST_SYSTEMS: readonly QuestSystem[] = [
  "catch",
  "dex",
  "scout",
  "guard",
  "tend",
  "challenge",
  "blight",
];

export const QUEST_SYSTEM_BITS: Readonly<Record<QuestSystem, number>> = {
  catch: 1,
  dex: 2,
  scout: 4,
  guard: 8,
  tend: 16,
  challenge: 32,
  blight: 64,
};

export const ALL_QUEST_SYSTEMS = (1 << QUEST_SYSTEMS.length) - 1;

/** What the First Trail teaches (catch, dex, scout, guard): every player has these from hatching. */
export const STARTER_QUEST_SYSTEMS =
  QUEST_SYSTEM_BITS.catch |
  QUEST_SYSTEM_BITS.dex |
  QUEST_SYSTEM_BITS.scout |
  QUEST_SYSTEM_BITS.guard;

/** Systems a finished trail adds for quests (trail number → bits). Other trails add UI only. */
export const TRAIL_QUEST_SYSTEMS: Readonly<Record<number, number>> = {
  1: STARTER_QUEST_SYSTEMS,
  // Rivals: practice fight, challenge, KO and Tend.
  4: QUEST_SYSTEM_BITS.challenge | QUEST_SYSTEM_BITS.tend,
  // The Blight: cleanse.
  6: QUEST_SYSTEM_BITS.blight,
};

/**
 * Quest days (UTC days, the quest and World Pulse day) a new player's quests
 * stay limited: the hatch day and the two after it (design doc §6.3).
 */
export const STARTER_QUEST_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The systems a quest counter needs, or null for a counter this table does not
 * know (quests.ts refuses such a template, so every new metric is classified).
 */
export function metricSystems(metric: string): number | null {
  const starts = (prefix: string) => metric === prefix || metric.startsWith(`${prefix}.`);
  if (starts("catch.blighted")) {
    return QUEST_SYSTEM_BITS.catch | QUEST_SYSTEM_BITS.blight;
  }
  if (starts("catch") || starts("spot")) {
    return QUEST_SYSTEM_BITS.catch;
  }
  if (starts("dex")) {
    return QUEST_SYSTEM_BITS.dex;
  }
  if (starts("scout")) {
    return QUEST_SYSTEM_BITS.scout;
  }
  if (starts("guard") || starts("hold")) {
    return QUEST_SYSTEM_BITS.guard;
  }
  if (starts("cleanse")) {
    return QUEST_SYSTEM_BITS.blight;
  }
  if (starts("tend")) {
    return QUEST_SYSTEM_BITS.tend;
  }
  if (starts("win") || starts("flip")) {
    return QUEST_SYSTEM_BITS.challenge;
  }
  return null;
}

/** True while a player's quests are still limited: not hatched, or hatched within the last STARTER_QUEST_DAYS quest days. */
export function inStarterWindow(hatchedAt: string | null, day: number): boolean {
  if (hatchedAt === null) {
    return true;
  }
  const hatchedMs = Date.parse(hatchedAt);
  if (!Number.isFinite(hatchedMs)) {
    return false;
  }
  return day - Math.floor(hatchedMs / DAY_MS) < STARTER_QUEST_DAYS;
}

export interface QuestUnlockInput {
  hatchedAt: string | null;
  trail: TrailRecord;
  /** The quest day (UTC day index) being generated. */
  day: number;
}

export interface QuestUnlocks {
  /** Systems quests may use; ALL_QUEST_SYSTEMS means no limit. */
  systems: number;
  /**
   * True inside the starter days: the Worker pins this value for the day
   * (and for the week, on the week's first read), so a set never changes
   * under the player mid-period when they finish a trail or flip a setting.
   */
  pin: boolean;
}

/**
 * The quest systems a player has now. Outside the starter days, or after
 * "Skip tutorial" or with "Show everything", nothing is limited. Inside it:
 * the First Trail's systems plus those of finished trails.
 */
export function questUnlocks(input: QuestUnlockInput): QuestUnlocks {
  if (!inStarterWindow(input.hatchedAt, input.day)) {
    return { systems: ALL_QUEST_SYSTEMS, pin: false };
  }
  if (input.trail.skippedAt !== null || input.trail.showEverything) {
    return { systems: ALL_QUEST_SYSTEMS, pin: true };
  }
  let systems = STARTER_QUEST_SYSTEMS;
  for (const [n, bits] of Object.entries(TRAIL_QUEST_SYSTEMS)) {
    if ((input.trail.done & trailBit(Number(n))) !== 0) {
      systems |= bits;
    }
  }
  return { systems: systems & ALL_QUEST_SYSTEMS, pin: true };
}

/** The named systems in a mask, in QUEST_SYSTEMS order. */
export function questSystemNames(mask: number): QuestSystem[] {
  return QUEST_SYSTEMS.filter((system) => (mask & QUEST_SYSTEM_BITS[system]) !== 0);
}

// ---------------------------------------------------------------------------
// The First Trail funnel (counts only)

/**
 * Rows of `onboarding_funnel` (migration 0061, extended by 0106 for ADR-0320),
 * in order. Steps 1-3 and "first catch" come from rows the server already
 * keeps; "opened the dex" to "saw the map" from the account's step bits;
 * "finished" from trail bit 1; "held a den", "traded" and "came back on a
 * second day" from the server's `den_guards`, `trades` and `quest_activity`
 * rows. Counts only: no ids, no times, nothing about sites.
 * The real-visit meter (step 4 of §6.2) is on the device and not measured.
 */
export const FUNNEL_STEPS = [
  { key: "signed_up", label: "Signed up" },
  { key: "picked_tribe", label: "Picked a tribe" },
  { key: "hatched", label: "Hatched a starter" },
  { key: "first_catch", label: "Caught a first wild creature" },
  { key: "opened_dex", label: "Opened the dex" },
  { key: "scouted", label: "Scouted a den" },
  { key: "guarded", label: "Guarded a den" },
  { key: "saw_map", label: "Saw their den on the map" },
  { key: "finished_first_trail", label: "Finished the First Trail" },
  { key: "first_den", label: "Held a den" },
  { key: "first_trade", label: "Traded at the Trader" },
  { key: "day_2_return", label: "Came back on a second day" },
] as const;

export type FunnelStepKey = (typeof FUNNEL_STEPS)[number]["key"] | "skipped_tutorial";

export interface FunnelRow {
  step_no: number;
  step: string;
  players: number;
}

function percent(part: number, whole: number): string {
  if (whole <= 0) {
    return "-";
  }
  return `${Math.round((part / whole) * 1000) / 10}%`;
}

/**
 * Plain-text report of funnel rows: each step's count, its share of sign-ups
 * and of the step before. Counts only; there is nothing per player to show.
 */
export function formatFunnelReport(
  rows: readonly FunnelRow[],
  range: { from: string; to: string },
): string {
  const count = (key: string): number => {
    const value = rows.find((row) => row.step === key)?.players;
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  };
  const signedUp = count("signed_up");
  const lines = [
    `Wildweb First Trail funnel: players who signed up from ${range.from} to ${range.to}`,
    "",
    `${"Step".padEnd(34)}${"Players".padStart(8)}${"of sign-ups".padStart(13)}${"of previous".padStart(13)}`,
  ];
  let previous: number | null = null;
  FUNNEL_STEPS.forEach((step, i) => {
    const n = count(step.key);
    lines.push(
      `${`${i + 1}. ${step.label}`.padEnd(34)}${String(n).padStart(8)}${percent(n, signedUp).padStart(13)}${(previous === null ? "" : percent(n, previous)).padStart(13)}`,
    );
    previous = n;
  });
  const skipped = count("skipped_tutorial");
  lines.push("", `Skipped the tutorial: ${skipped} (${percent(skipped, signedUp)} of sign-ups)`);
  lines.push("Steps are counted separately: a player who skipped can still reach later steps.");
  return `${lines.join("\n")}\n`;
}
