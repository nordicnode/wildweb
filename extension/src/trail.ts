import type { KeyValueStore } from "./session";

// Onboarding v2 trails (ADR-0124, design docs/design/onboarding-v2.md §6.3).
//
// A trail is a short lesson of 2-5 steps that starts when its trigger happens
// (hatching, a second catch, a first egg...). Only one trail runs at a time;
// triggered trails wait in trail order. A trail's UI features appear when it
// starts and stay. Gating is presentation only: the server allows everything.
//
// Skipping the tutorial, being a veteran (hatched before the release) or the
// "Show everything" setting unlock every feature at once and run no trail,
// though any trail can still be replayed from the Guide.
//
// Pure and DOM-free. The only I/O is `loadTrailProgress`/`saveTrailProgress`
// on a KeyValueStore (chrome.storage.local in the panel). Nothing here holds
// browsing data: only trail ids, step ids and timestamps.

export const TRAIL_KEY = "wildweb.trail";
export const TRAIL_VERSION = 1;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When onboarding v2 ships. Players who hatched before it are veterans and
 * see everything. `null` until release (O10 sets it): before release every
 * player who has already hatched is an existing tester, so any hatched
 * player without a trail record counts as a veteran.
 */
export const TRAILS_RELEASED_AT: number | null = null;

/** UI systems that appear as trails start (design doc §6.3 "Unlocks in the UI"). */
export type FeatureId =
  | "here"
  | "dex"
  | "map"
  | "team"
  | "quests"
  | "practice"
  | "challenge"
  | "tend"
  | "eggs"
  | "blight"
  | "battle-prep"
  | "breed"
  | "clan";

export const ALL_FEATURES: readonly FeatureId[] = [
  "here",
  "dex",
  "map",
  "team",
  "quests",
  "practice",
  "challenge",
  "tend",
  "eggs",
  "blight",
  "battle-prep",
  "breed",
  "clan",
];

/** Player actions the panel reports; each can finish a trail step. */
export type TrailEvent =
  | "catch"
  | "open-dex"
  | "scout"
  | "guard"
  | "open-map"
  | "open-team"
  | "train"
  | "open-quests"
  | "claim-quest"
  | "practice"
  | "challenge"
  | "tend"
  | "open-eggs"
  | "hatch-egg"
  | "open-blight"
  | "cleanse"
  | "open-battle-prep"
  | "set-loadout"
  | "breed"
  | "open-clans"
  | "join-clan";

export type TrailId =
  | "first-steps"
  | "team"
  | "quests"
  | "rivals"
  | "eggs"
  | "blight"
  | "battle-prep"
  | "breeding"
  | "clans";

/**
 * What the panel knows about the player, from GET /me, the current tab and
 * local counters. Counts are totals for the account, not per site.
 */
export interface TrailFacts {
  hatched: boolean;
  /** Epoch ms of the starter hatch (profile.hatchedAt), or null. */
  hatchedAt: number | null;
  /** Wild creatures caught (not counting the starter or hatched eggs). */
  catches: number;
  /** Unhatched eggs the player holds now. */
  eggs: number;
  /** Den challenges the player has made. */
  challenges: number;
  /** A den held by another tribe has been scouted. */
  scoutedEnemyDen: boolean;
  /** The player has met the Blight (a Blighted site or wild creature). */
  blightSeen: boolean;
  /** Creatures resting now (knocked out, recovering). */
  restingCreatures: number;
  /** Healthy creatures at level 5 or above. */
  breedReadyCreatures: number;
  /** A den the player guarded changed hands. */
  denFlipped: boolean;
  inClan: boolean;
  /** The den on this site is held by another tribe, so guarding is not possible here. */
  guardBlockedHere: boolean;
}

export interface TrailStep {
  /** Unique within its trail. */
  id: string;
  /** Any of these events finishes the step, in any order. */
  doneOn: readonly TrailEvent[];
  /** When true now, the step is passed over (it cannot or need not be done). */
  skipWhen?: (facts: TrailFacts) => boolean;
}

export interface Trail {
  id: TrailId;
  /** 1-9, the order in the design doc and in the Guide. */
  number: number;
  name: string;
  /** Features that appear when this trail starts. */
  unlocks: readonly FeatureId[];
  steps: readonly TrailStep[];
  /** Whether the trail has been triggered, given facts and progress so far. */
  trigger: (facts: TrailFacts, progress: TrailProgress, now: number) => boolean;
}

function hatchedFor(facts: TrailFacts, now: number): number {
  return facts.hatched && facts.hatchedAt !== null ? now - facts.hatchedAt : 0;
}

export const TRAILS: readonly Trail[] = [
  {
    id: "first-steps",
    number: 1,
    name: "First steps",
    unlocks: ["here", "dex", "map"],
    steps: [
      { id: "catch", doneOn: ["catch"] },
      { id: "dex", doneOn: ["open-dex"] },
      { id: "scout", doneOn: ["scout"] },
      { id: "guard", doneOn: ["guard"], skipWhen: (f) => f.guardBlockedHere },
      { id: "map", doneOn: ["open-map"] },
    ],
    trigger: (f) => f.hatched,
  },
  {
    id: "team",
    number: 2,
    name: "Your team",
    unlocks: ["team"],
    steps: [
      { id: "open", doneOn: ["open-team"] },
      { id: "train", doneOn: ["train"] },
    ],
    // The first catch is part of trail 1; the second one opens the Team tab.
    trigger: (f) => f.catches >= 2,
  },
  {
    id: "quests",
    number: 3,
    name: "Daily quests",
    unlocks: ["quests"],
    steps: [
      { id: "open", doneOn: ["open-quests"] },
      { id: "claim", doneOn: ["claim-quest"] },
    ],
    trigger: (_f, p) => p.completed["first-steps"] !== undefined,
  },
  {
    id: "rivals",
    number: 4,
    name: "Rivals",
    unlocks: ["practice", "challenge", "tend"],
    steps: [
      { id: "practice", doneOn: ["practice"] },
      { id: "challenge", doneOn: ["challenge"] },
      { id: "tend", doneOn: ["tend"], skipWhen: (f) => f.restingCreatures === 0 },
    ],
    // An enemy den scouted, day 2, or a creature already resting (Tend is taught here).
    trigger: (f, _p, now) =>
      f.scoutedEnemyDen || f.restingCreatures > 0 || hatchedFor(f, now) >= DAY_MS,
  },
  {
    id: "eggs",
    number: 5,
    name: "Eggs",
    unlocks: ["eggs"],
    steps: [
      { id: "open", doneOn: ["open-eggs"] },
      { id: "hatch", doneOn: ["hatch-egg"] },
    ],
    trigger: (f) => f.eggs >= 1,
  },
  {
    id: "blight",
    number: 6,
    name: "The Blight",
    unlocks: ["blight"],
    steps: [
      { id: "open", doneOn: ["open-blight"] },
      { id: "cleanse", doneOn: ["cleanse"] },
    ],
    trigger: (f) => f.blightSeen,
  },
  {
    id: "battle-prep",
    number: 7,
    name: "Battle prep",
    unlocks: ["battle-prep"],
    steps: [
      { id: "open", doneOn: ["open-battle-prep"] },
      { id: "loadout", doneOn: ["set-loadout"] },
    ],
    trigger: (f) => f.challenges >= 1,
  },
  {
    id: "breeding",
    number: 8,
    name: "Breeding",
    unlocks: ["breed"],
    steps: [{ id: "breed", doneOn: ["breed"] }],
    trigger: (f) => f.breedReadyCreatures >= 2,
  },
  {
    id: "clans",
    number: 9,
    name: "Clans",
    unlocks: ["clan"],
    steps: [
      { id: "open", doneOn: ["open-clans"] },
      { id: "join", doneOn: ["join-clan"], skipWhen: (f) => f.inClan },
    ],
    trigger: (f, _p, now) => f.denFlipped || hatchedFor(f, now) >= 2 * DAY_MS,
  },
];

const TRAIL_BY_ID = new Map<TrailId, Trail>(TRAILS.map((t) => [t.id, t]));
const TRAIL_IDS = new Set<string>(TRAILS.map((t) => t.id));

export function trailById(id: TrailId): Trail {
  const trail = TRAIL_BY_ID.get(id);
  if (!trail) {
    throw new Error(`unknown trail ${id}`);
  }
  return trail;
}

export function isTrailId(value: unknown): value is TrailId {
  return typeof value === "string" && TRAIL_IDS.has(value);
}

/** Per-device trail progress, kept in chrome.storage.local under TRAIL_KEY. */
export interface TrailProgress {
  version: typeof TRAIL_VERSION;
  /** When each trail became the active trail (epoch ms). */
  started: Partial<Record<TrailId, number>>;
  /** When each trail was finished (epoch ms). Kept through replays. */
  completed: Partial<Record<TrailId, number>>;
  /** Step ids finished in each trail. */
  done: Partial<Record<TrailId, readonly string[]>>;
  /** "Skip tutorial" was pressed: everything unlocked, no trail runs. */
  skippedAt: number | null;
  /** Hatched before the release: everything unlocked, no trail runs. */
  veteranAt: number | null;
  /** A trail replayed from the Guide, or null. */
  replaying: TrailId | null;
}

export function emptyTrailProgress(): TrailProgress {
  return {
    version: TRAIL_VERSION,
    started: {},
    completed: {},
    done: {},
    skippedAt: null,
    veteranAt: null,
    replaying: null,
  };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timeMap(value: unknown): Partial<Record<TrailId, number>> {
  const out: Partial<Record<TrailId, number>> = {};
  if (typeof value !== "object" || value === null) {
    return out;
  }
  for (const [key, at] of Object.entries(value)) {
    const time = finiteOrNull(at);
    if (isTrailId(key) && time !== null) {
      out[key] = time;
    }
  }
  return out;
}

function doneMap(value: unknown): Partial<Record<TrailId, readonly string[]>> {
  const out: Partial<Record<TrailId, readonly string[]>> = {};
  if (typeof value !== "object" || value === null) {
    return out;
  }
  for (const [key, ids] of Object.entries(value)) {
    if (!isTrailId(key) || !Array.isArray(ids)) {
      continue;
    }
    const known = new Set(trailById(key).steps.map((s) => s.id));
    const kept = [...new Set(ids.filter((id): id is string => typeof id === "string"))].filter(
      (id) => known.has(id),
    );
    if (kept.length > 0) {
      out[key] = kept;
    }
  }
  return out;
}

/**
 * Reads a stored record defensively. Returns null when there is no usable
 * record (missing, not an object, or another version), so the caller can tell
 * a first run apart from a returning player.
 */
export function parseTrailProgress(value: unknown): TrailProgress | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== TRAIL_VERSION) {
    return null;
  }
  const replaying = isTrailId(raw.replaying) ? raw.replaying : null;
  return {
    version: TRAIL_VERSION,
    started: timeMap(raw.started),
    completed: timeMap(raw.completed),
    done: doneMap(raw.done),
    skippedAt: finiteOrNull(raw.skippedAt),
    veteranAt: finiteOrNull(raw.veteranAt),
    replaying,
  };
}

/** True when the player hatched before onboarding v2 shipped (see TRAILS_RELEASED_AT). */
export function isVeteran(facts: TrailFacts, releasedAt: number | null): boolean {
  if (!facts.hatched) {
    return false;
  }
  if (releasedAt === null) {
    return true;
  }
  return facts.hatchedAt !== null && facts.hatchedAt < releasedAt;
}

/** Everything is unlocked and no trail runs on its own. */
export function guideOff(progress: TrailProgress): boolean {
  return progress.skippedAt !== null || progress.veteranAt !== null;
}

function isDone(progress: TrailProgress, trail: Trail, step: TrailStep): boolean {
  return progress.done[trail.id]?.includes(step.id) ?? false;
}

function remainingSteps(progress: TrailProgress, trail: Trail, facts: TrailFacts): TrailStep[] {
  return trail.steps.filter(
    (step) => !isDone(progress, trail, step) && !(step.skipWhen?.(facts) ?? false),
  );
}

/** The trail running now: a replay first, else the started trail not yet finished. */
export function activeTrail(progress: TrailProgress): Trail | null {
  if (progress.replaying !== null) {
    return trailById(progress.replaying);
  }
  if (guideOff(progress)) {
    return null;
  }
  for (const trail of TRAILS) {
    if (progress.started[trail.id] !== undefined && progress.completed[trail.id] === undefined) {
      return trail;
    }
  }
  return null;
}

export interface CurrentTrailStep {
  trail: Trail;
  step: TrailStep;
  /** 0-based position of the step in its trail (for "2 of 5"). */
  index: number;
  count: number;
  replay: boolean;
}

/** The step the guide shows now, or null when no trail is running or all its steps are passed. */
export function currentTrailStep(
  progress: TrailProgress,
  facts: TrailFacts,
): CurrentTrailStep | null {
  const trail = activeTrail(progress);
  if (!trail) {
    return null;
  }
  const step = remainingSteps(progress, trail, facts)[0];
  if (!step) {
    return null;
  }
  return {
    trail,
    step,
    index: trail.steps.indexOf(step),
    count: trail.steps.length,
    replay: progress.replaying === trail.id,
  };
}

/**
 * Moves progress forward with what is true now: finishes the running trail
 * (or replay) when every step left is done or passed over, and starts the
 * next triggered trail in trail order. Idempotent: calling it twice with the
 * same facts changes nothing the second time.
 */
export function syncTrails(progress: TrailProgress, facts: TrailFacts, now: number): TrailProgress {
  let next: TrailProgress = progress;
  if (next.replaying !== null) {
    const replay = trailById(next.replaying);
    if (remainingSteps(next, replay, facts).length === 0) {
      next = {
        ...next,
        replaying: null,
        completed: { ...next.completed, [replay.id]: next.completed[replay.id] ?? now },
      };
    }
  }
  if (guideOff(next) || !facts.hatched) {
    return next;
  }
  // Bounded: each pass either finishes one trail or starts one, or stops.
  for (let pass = 0; pass <= TRAILS.length * 2; pass++) {
    const running = activeTrail(next.replaying === null ? next : { ...next, replaying: null });
    if (running) {
      if (remainingSteps(next, running, facts).length > 0) {
        return next;
      }
      next = { ...next, completed: { ...next.completed, [running.id]: now } };
      continue;
    }
    const waiting = TRAILS.find(
      (t) =>
        next.started[t.id] === undefined &&
        next.completed[t.id] === undefined &&
        // Trail 1 always comes first; the rest wait for it.
        (t.id === "first-steps" || next.completed["first-steps"] !== undefined) &&
        t.trigger(facts, next, now),
    );
    if (!waiting) {
      return next;
    }
    next = { ...next, started: { ...next.started, [waiting.id]: now } };
  }
  return next;
}

/**
 * Records a player action. It finishes every matching step of the running
 * trail and of a replay, in any order, then syncs. Steps of trails that have
 * not started are not touched.
 */
export function recordTrailEvent(
  progress: TrailProgress,
  event: TrailEvent,
  facts: TrailFacts,
  now: number,
): TrailProgress {
  const targets = new Set<Trail>();
  const running = activeTrail({ ...progress, replaying: null });
  if (running) {
    targets.add(running);
  }
  if (progress.replaying !== null) {
    targets.add(trailById(progress.replaying));
  }
  let done = progress.done;
  for (const trail of targets) {
    const matched = trail.steps.filter((s) => s.doneOn.includes(event)).map((s) => s.id);
    const before = done[trail.id] ?? [];
    const added = matched.filter((id) => !before.includes(id));
    if (added.length > 0) {
      done = { ...done, [trail.id]: [...before, ...added] };
    }
  }
  return syncTrails(done === progress.done ? progress : { ...progress, done }, facts, now);
}

/** "Skip tutorial": everything unlocks; still counted (skippedAt) for the funnel. */
export function skipTutorial(progress: TrailProgress, now: number): TrailProgress {
  return { ...progress, skippedAt: progress.skippedAt ?? now, replaying: null };
}

/** Replays a trail from the Guide. Its checkmark stays; its steps start over. */
export function replayTrail(progress: TrailProgress, id: TrailId): TrailProgress {
  const done = { ...progress.done };
  delete done[id];
  return { ...progress, done, replaying: id };
}

export function stopReplay(progress: TrailProgress): TrailProgress {
  return progress.replaying === null ? progress : { ...progress, replaying: null };
}

export interface UnlockOptions {
  /** The "Show everything" setting (O10). */
  showEverything?: boolean;
}

/** UI features to show. Everything for skip, veteran or Show everything. */
export function unlockedFeatures(
  progress: TrailProgress,
  options: UnlockOptions = {},
): ReadonlySet<FeatureId> {
  if (options.showEverything || guideOff(progress)) {
    return new Set(ALL_FEATURES);
  }
  const out = new Set<FeatureId>();
  for (const trail of TRAILS) {
    if (progress.started[trail.id] !== undefined || progress.completed[trail.id] !== undefined) {
      for (const feature of trail.unlocks) {
        out.add(feature);
      }
    }
  }
  return out;
}

export interface GuideEntry {
  id: TrailId;
  number: number;
  name: string;
  /** open: unlocked by skip, veteran or Show everything without being played. */
  state: "locked" | "active" | "done" | "open";
}

/** The Guide page list: every trail with a checkmark state, in order. */
export function guideEntries(progress: TrailProgress): GuideEntry[] {
  const running = activeTrail(progress);
  return TRAILS.map((t) => ({
    id: t.id,
    number: t.number,
    name: t.name,
    state:
      running?.id === t.id
        ? "active"
        : progress.completed[t.id] !== undefined
          ? "done"
          : guideOff(progress)
            ? "open"
            : "locked",
  }));
}

/**
 * Finished trails as a bitmask (bit n-1 for trail n), small enough for one
 * integer column. Trails finish out of order, so a single "highest step"
 * number cannot carry them; O4 can store this across devices.
 */
export function completedMask(progress: TrailProgress): number {
  let mask = 0;
  for (const trail of TRAILS) {
    if (progress.completed[trail.id] !== undefined) {
      mask |= 1 << (trail.number - 1);
    }
  }
  return mask;
}

/** Folds server progress (another device) into this one. Never un-finishes a trail. */
export function mergeServerTrail(
  progress: TrailProgress,
  server: { completedMask: number; skippedAt: number | null },
  now: number,
): TrailProgress {
  const completed = { ...progress.completed };
  const started = { ...progress.started };
  for (const trail of TRAILS) {
    if ((server.completedMask & (1 << (trail.number - 1))) !== 0) {
      completed[trail.id] ??= now;
      started[trail.id] ??= now;
    }
  }
  return {
    ...progress,
    started,
    completed,
    skippedAt: progress.skippedAt ?? server.skippedAt,
  };
}

export interface LoadTrailOptions {
  now: number;
  /** Defaults to TRAILS_RELEASED_AT. */
  releasedAt?: number | null;
}

/**
 * Loads this device's progress, creating it on first run (a veteran record
 * for players who hatched before the release), brings it up to date with
 * `syncTrails`, and saves it when anything changed.
 */
export async function loadTrailProgress(
  store: KeyValueStore,
  facts: TrailFacts,
  options: LoadTrailOptions,
): Promise<TrailProgress> {
  let stored: unknown;
  try {
    stored = await store.get(TRAIL_KEY);
  } catch {
    stored = undefined;
  }
  const parsed = parseTrailProgress(stored);
  const releasedAt = options.releasedAt === undefined ? TRAILS_RELEASED_AT : options.releasedAt;
  let progress = parsed ?? emptyTrailProgress();
  if (parsed === null && isVeteran(facts, releasedAt)) {
    progress = { ...progress, veteranAt: options.now };
  }
  progress = syncTrails(progress, facts, options.now);
  if (parsed === null || JSON.stringify(parsed) !== JSON.stringify(progress)) {
    await saveTrailProgress(store, progress);
  }
  return progress;
}

export async function saveTrailProgress(
  store: KeyValueStore,
  progress: TrailProgress,
): Promise<void> {
  try {
    await store.set(TRAIL_KEY, progress);
  } catch {
    // Storage full or unavailable: progress is rebuilt from facts next time.
  }
}
