import { describe, expect, it } from "vitest";
import {
  ALL_FEATURES,
  activeTrail,
  completedMask,
  currentTrailStep,
  emptyTrailProgress,
  guideEntries,
  isVeteran,
  loadTrailProgress,
  mergeServerTrail,
  parseTrailProgress,
  recordTrailEvent,
  replayTrail,
  saveTrailProgress,
  skipTutorial,
  stopReplay,
  syncTrails,
  TRAIL_KEY,
  TRAIL_VERSION,
  TRAILS,
  TRAILS_RELEASED_AT,
  type TrailEvent,
  type TrailFacts,
  type TrailProgress,
  unlockedFeatures,
} from "../src/trail";
import { MemoryKeyValueStore } from "./fakes";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const HATCH = Date.UTC(2027, 0, 10, 12);

function facts(patch: Partial<TrailFacts> = {}): TrailFacts {
  return {
    hatched: true,
    hatchedAt: HATCH,
    catches: 0,
    eggs: 0,
    challenges: 0,
    scoutedEnemyDen: false,
    blightSeen: false,
    restingCreatures: 0,
    breedReadyCreatures: 0,
    denFlipped: false,
    inClan: false,
    guardBlockedHere: false,
    ...patch,
  };
}

/** A new player who has just hatched, as the panel would see them. */
function freshHatched(now = HATCH): TrailProgress {
  return syncTrails(emptyTrailProgress(), facts(), now);
}

function play(
  progress: TrailProgress,
  events: readonly TrailEvent[],
  f: TrailFacts,
  now = HATCH + HOUR,
): TrailProgress {
  return events.reduce((p, e) => recordTrailEvent(p, e, f, now), progress);
}

const FIRST_STEPS: readonly TrailEvent[] = ["catch", "open-dex", "scout", "guard", "open-map"];

class FailingStore extends MemoryKeyValueStore {
  override async get(): Promise<unknown> {
    throw new Error("storage gone");
  }
  override async set(): Promise<void> {
    throw new Error("quota");
  }
}

class CountingStore extends MemoryKeyValueStore {
  writes = 0;
  override async set(key: string, value: unknown): Promise<void> {
    this.writes++;
    await super.set(key, value);
  }
}

describe("trail definitions (ADR-0124)", () => {
  it("has the nine trails of the design doc, numbered in order with 1-5 steps", () => {
    expect(TRAILS.map((t) => [t.number, t.id])).toEqual([
      [1, "first-steps"],
      [2, "team"],
      [3, "quests"],
      [4, "rivals"],
      [5, "eggs"],
      [6, "blight"],
      [7, "battle-prep"],
      [8, "breeding"],
      [9, "clans"],
    ]);
    for (const trail of TRAILS) {
      expect(trail.steps.length, trail.id).toBeGreaterThanOrEqual(1);
      expect(trail.steps.length, trail.id).toBeLessThanOrEqual(5);
      const ids = trail.steps.map((s) => s.id);
      expect(new Set(ids).size, trail.id).toBe(ids.length);
      for (const s of trail.steps) {
        expect(s.doneOn.length, `${trail.id}:${s.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("unlocks every feature through exactly one trail", () => {
    const owners = new Map<string, string[]>();
    for (const trail of TRAILS) {
      for (const f of trail.unlocks) {
        owners.set(f, [...(owners.get(f) ?? []), trail.id]);
      }
    }
    expect([...owners.keys()].sort()).toEqual([...ALL_FEATURES].sort());
    for (const [feature, trails] of owners) {
      expect(trails, feature).toHaveLength(1);
    }
    expect(TRAILS[0]?.unlocks).toEqual(["here", "dex", "map"]);
  });

  it("teaches trail 1 in the First Trail order: catch, dex, scout, guard, map", () => {
    expect(TRAILS[0]?.steps.map((s) => s.id)).toEqual(["catch", "dex", "scout", "guard", "map"]);
  });

  it("is unreleased until O10 sets the release time", () => {
    expect(TRAILS_RELEASED_AT).toBeNull();
  });
});

describe("a new player's first trail", () => {
  it("does nothing and unlocks nothing before the starter hatches", () => {
    const p = syncTrails(emptyTrailProgress(), facts({ hatched: false, hatchedAt: null }), HATCH);
    expect(p).toEqual(emptyTrailProgress());
    expect(activeTrail(p)).toBeNull();
    expect(unlockedFeatures(p).size).toBe(0);
  });

  it("starts First steps on hatch, unlocking only Here, Dex and Map", () => {
    const p = freshHatched();
    expect(p.started["first-steps"]).toBe(HATCH);
    expect(activeTrail(p)?.id).toBe("first-steps");
    expect([...unlockedFeatures(p)].sort()).toEqual(["dex", "here", "map"]);
    expect(currentTrailStep(p, facts())).toMatchObject({
      step: { id: "catch" },
      index: 0,
      count: 5,
      replay: false,
    });
  });

  it("walks the steps in order and then starts Daily quests", () => {
    const f = facts({ catches: 1 });
    let p = freshHatched();
    const seen: string[] = [];
    for (const event of FIRST_STEPS) {
      seen.push(currentTrailStep(p, f)?.step.id ?? "none");
      p = recordTrailEvent(p, event, f, HATCH + 10 * 60_000);
    }
    expect(seen).toEqual(["catch", "dex", "scout", "guard", "map"]);
    expect(p.completed["first-steps"]).toBe(HATCH + 10 * 60_000);
    expect(activeTrail(p)?.id).toBe("quests");
    expect(currentTrailStep(p, f)?.step.id).toBe("open");
    expect(unlockedFeatures(p).has("quests")).toBe(true);
    expect(unlockedFeatures(p).has("team")).toBe(false);
  });

  it("accepts steps done out of order", () => {
    let p = play(freshHatched(), ["scout", "guard"], facts());
    expect(currentTrailStep(p, facts())?.step.id).toBe("catch");
    p = play(p, ["catch"], facts());
    expect(currentTrailStep(p, facts())?.step.id).toBe("dex");
    p = play(p, ["open-dex"], facts());
    expect(currentTrailStep(p, facts())?.step.id).toBe("map");
  });

  it("ignores repeated and unrelated events", () => {
    const once = play(freshHatched(), ["catch"], facts());
    const twice = play(once, ["catch", "train", "breed"], facts());
    expect(twice.done).toEqual({ "first-steps": ["catch"] });
  });

  it("passes over guarding where another tribe holds the den, and comes back to it elsewhere", () => {
    const enemy = facts({ guardBlockedHere: true });
    const p = play(freshHatched(), ["catch", "open-dex", "scout"], enemy);
    expect(currentTrailStep(p, enemy)?.step.id).toBe("map");
    expect(currentTrailStep(p, facts())?.step.id).toBe("guard");
    const done = play(p, ["open-map"], enemy);
    expect(done.completed["first-steps"]).toBeDefined();
    expect(done.done["first-steps"]).not.toContain("guard");
  });

  it("does not count actions toward trails that have not started", () => {
    const f = facts({ catches: 3 });
    let p = play(freshHatched(), ["catch", "train", "open-team"], f);
    p = play(p, ["open-dex", "scout", "guard", "open-map"], f);
    expect(activeTrail(p)?.id).toBe("team");
    expect(currentTrailStep(p, f)?.step.id).toBe("open");
    expect(p.done.team).toBeUndefined();
  });

  it("is idempotent", () => {
    const f = facts({ catches: 2, eggs: 1 });
    const p = play(freshHatched(), FIRST_STEPS, f);
    expect(syncTrails(p, f, HATCH + 5 * DAY)).toEqual(
      syncTrails(syncTrails(p, f, HATCH + 5 * DAY), f, HATCH + 6 * DAY),
    );
  });
});

describe("later trails", () => {
  it("queue while First steps runs, then start one at a time in trail order", () => {
    const busy = facts({ catches: 2, eggs: 1, blightSeen: true, challenges: 1 });
    let p = syncTrails(freshHatched(), busy, HATCH + HOUR);
    expect(activeTrail(p)?.id).toBe("first-steps");
    expect(unlockedFeatures(p).has("team")).toBe(false);
    expect(unlockedFeatures(p).has("eggs")).toBe(false);

    p = play(p, FIRST_STEPS, busy);
    expect(activeTrail(p)?.id).toBe("team");
    p = play(p, ["open-team", "train"], busy);
    expect(activeTrail(p)?.id).toBe("quests");
    p = play(p, ["open-quests", "claim-quest"], busy);
    // Rivals has not triggered (no enemy den, no rest, same day), so Eggs is next.
    expect(activeTrail(p)?.id).toBe("eggs");
    p = play(p, ["open-eggs", "hatch-egg"], busy);
    expect(activeTrail(p)?.id).toBe("blight");
    p = play(p, ["open-blight", "cleanse"], busy);
    expect(activeTrail(p)?.id).toBe("battle-prep");
    p = play(p, ["open-battle-prep", "set-loadout"], busy);
    expect(activeTrail(p)).toBeNull();
    expect(unlockedFeatures(p).has("challenge")).toBe(false);
    expect(unlockedFeatures(p).has("battle-prep")).toBe(true);
  });

  it("starts Your team on the second catch, not the first", () => {
    const base = play(freshHatched(), FIRST_STEPS, facts({ catches: 1 }));
    const onQuests = play(base, ["open-quests", "claim-quest"], facts({ catches: 1 }));
    expect(activeTrail(onQuests)).toBeNull();
    expect(activeTrail(syncTrails(onQuests, facts({ catches: 2 }), HATCH + HOUR))?.id).toBe("team");
  });

  it("starts Rivals on day 2, an enemy den scouted, or a creature resting", () => {
    const idle = play(
      play(freshHatched(), FIRST_STEPS, facts()),
      ["open-quests", "claim-quest"],
      facts(),
    );
    expect(activeTrail(syncTrails(idle, facts(), HATCH + DAY - 1))).toBeNull();
    expect(activeTrail(syncTrails(idle, facts(), HATCH + DAY))?.id).toBe("rivals");
    expect(activeTrail(syncTrails(idle, facts({ scoutedEnemyDen: true }), HATCH))?.id).toBe(
      "rivals",
    );
    expect(activeTrail(syncTrails(idle, facts({ restingCreatures: 1 }), HATCH))?.id).toBe("rivals");
  });

  it("teaches Tend only when a creature is resting", () => {
    const rivals = syncTrails(
      play(play(freshHatched(), FIRST_STEPS, facts()), ["open-quests", "claim-quest"], facts()),
      facts({ scoutedEnemyDen: true }),
      HATCH + HOUR,
    );
    const practised = play(rivals, ["practice"], facts({ scoutedEnemyDen: true }));
    const lost = facts({ scoutedEnemyDen: true, restingCreatures: 2, challenges: 1 });
    const afterLoss = play(practised, ["challenge"], lost);
    expect(currentTrailStep(afterLoss, lost)?.step.id).toBe("tend");
    expect([...unlockedFeatures(afterLoss)]).toEqual(
      expect.arrayContaining(["practice", "challenge", "tend"]),
    );
    const won = facts({ scoutedEnemyDen: true, challenges: 1 });
    const afterWin = play(practised, ["challenge"], won);
    expect(afterWin.completed.rivals).toBeDefined();
    // Battle prep follows the first challenge.
    expect(activeTrail(afterWin)?.id).toBe("battle-prep");
  });

  it("starts Clans on day 3 or a den flip, and passes over joining for clan members", () => {
    const idle = play(
      play(freshHatched(), FIRST_STEPS, facts()),
      ["open-quests", "claim-quest"],
      facts(),
    );
    const day2 = syncTrails(idle, facts(), HATCH + DAY);
    const rivalsDone = play(day2, ["practice", "challenge"], facts({ challenges: 1 }));
    const prepDone = play(
      rivalsDone,
      ["open-battle-prep", "set-loadout"],
      facts({ challenges: 1 }),
    );
    expect(activeTrail(prepDone)).toBeNull();
    expect(
      activeTrail(syncTrails(prepDone, facts({ challenges: 1 }), HATCH + 2 * DAY - 1)),
    ).toBeNull();
    const clans = syncTrails(prepDone, facts({ challenges: 1 }), HATCH + 2 * DAY);
    expect(activeTrail(clans)?.id).toBe("clans");
    expect(activeTrail(syncTrails(prepDone, facts({ denFlipped: true }), HATCH))?.id).toBe("clans");
    const member = facts({ challenges: 1, inClan: true });
    expect(play(clans, ["open-clans"], member).completed.clans).toBeDefined();
    expect(currentTrailStep(play(clans, ["open-clans"], facts()), facts())?.step.id).toBe("join");
  });

  it("starts Breeding once two healthy creatures reach level 5", () => {
    const base = play(
      play(freshHatched(), FIRST_STEPS, facts()),
      ["open-quests", "claim-quest"],
      facts(),
    );
    expect(activeTrail(syncTrails(base, facts({ breedReadyCreatures: 1 }), HATCH))).toBeNull();
    expect(activeTrail(syncTrails(base, facts({ breedReadyCreatures: 2 }), HATCH))?.id).toBe(
      "breeding",
    );
  });
});

describe("skip, veterans and Show everything", () => {
  it("skipping unlocks everything, runs no trail and keeps the first skip time", () => {
    const p = skipTutorial(freshHatched(), HATCH + 60_000);
    expect(p.skippedAt).toBe(HATCH + 60_000);
    expect(skipTutorial(p, HATCH + DAY).skippedAt).toBe(HATCH + 60_000);
    expect(activeTrail(p)).toBeNull();
    expect(currentTrailStep(p, facts())).toBeNull();
    expect(unlockedFeatures(p).size).toBe(ALL_FEATURES.length);
    const later = syncTrails(p, facts({ catches: 5, eggs: 2 }), HATCH + 3 * DAY);
    expect(later.started).toEqual(p.started);
    expect(guideEntries(p).every((e) => e.state === "open")).toBe(true);
  });

  it("skipping before hatch still unlocks everything", () => {
    const p = skipTutorial(emptyTrailProgress(), HATCH);
    expect(unlockedFeatures(p).size).toBe(ALL_FEATURES.length);
  });

  it("treats everyone already hatched as a veteran until release, and earlier hatches after", () => {
    expect(isVeteran(facts(), null)).toBe(true);
    expect(isVeteran(facts({ hatched: false, hatchedAt: null }), null)).toBe(false);
    expect(isVeteran(facts(), HATCH + 1)).toBe(true);
    expect(isVeteran(facts(), HATCH)).toBe(false);
    expect(isVeteran(facts({ hatchedAt: null }), HATCH)).toBe(false);
  });

  it("Show everything unlocks every feature but leaves the trail running", () => {
    const p = freshHatched();
    expect(unlockedFeatures(p, { showEverything: true }).size).toBe(ALL_FEATURES.length);
    expect(currentTrailStep(p, facts())?.step.id).toBe("catch");
    expect(unlockedFeatures(p, { showEverything: false }).size).toBe(3);
  });
});

describe("existing testers on first load", () => {
  it("makes a hatched player with no trail record a veteran who sees everything", async () => {
    const store = new MemoryKeyValueStore();
    const p = await loadTrailProgress(store, facts({ catches: 12 }), {
      now: HATCH + 30 * DAY,
      releasedAt: null,
    });
    expect(p.veteranAt).toBe(HATCH + 30 * DAY);
    expect(activeTrail(p)).toBeNull();
    expect(unlockedFeatures(p).size).toBe(ALL_FEATURES.length);
    expect(parseTrailProgress(store.data.get(TRAIL_KEY))).toEqual(p);
  });

  it("defaults to TRAILS_RELEASED_AT (null today), so current testers are veterans", async () => {
    const p = await loadTrailProgress(new MemoryKeyValueStore(), facts(), { now: HATCH + DAY });
    expect(p.veteranAt).not.toBeNull();
  });

  it("gives a player who hatched after release the First Trail", async () => {
    const p = await loadTrailProgress(new MemoryKeyValueStore(), facts(), {
      now: HATCH + 60_000,
      releasedAt: HATCH - DAY,
    });
    expect(p.veteranAt).toBeNull();
    expect(activeTrail(p)?.id).toBe("first-steps");
  });

  it("never turns a player who had a record before hatching into a veteran", async () => {
    const store = new MemoryKeyValueStore();
    await loadTrailProgress(store, facts({ hatched: false, hatchedAt: null }), {
      now: HATCH - 60_000,
      releasedAt: null,
    });
    const p = await loadTrailProgress(store, facts(), { now: HATCH, releasedAt: null });
    expect(p.veteranAt).toBeNull();
    expect(activeTrail(p)?.id).toBe("first-steps");
  });
});

describe("Guide replays", () => {
  it("replays a finished trail without losing its checkmark, then ends the replay", () => {
    const f = facts({ catches: 1 });
    const finished = play(freshHatched(), FIRST_STEPS, f);
    const doneAt = finished.completed["first-steps"];
    let p = replayTrail(finished, "first-steps");
    expect(currentTrailStep(p, f)).toMatchObject({ step: { id: "catch" }, replay: true });
    expect(p.completed["first-steps"]).toBe(doneAt);
    expect(guideEntries(p).find((e) => e.id === "first-steps")?.state).toBe("active");
    p = play(p, FIRST_STEPS, f, HATCH + 2 * DAY);
    expect(p.replaying).toBeNull();
    expect(p.completed["first-steps"]).toBe(doneAt);
    expect(activeTrail(p)?.id).toBe("quests");
  });

  it("works for skipped players and for trails never played", () => {
    const skipped = skipTutorial(freshHatched(), HATCH);
    const p = replayTrail(skipped, "eggs");
    expect(currentTrailStep(p, facts())?.trail.id).toBe("eggs");
    const done = play(p, ["open-eggs", "hatch-egg"], facts());
    expect(done.replaying).toBeNull();
    expect(done.completed.eggs).toBeDefined();
    expect(currentTrailStep(done, facts())).toBeNull();
  });

  it("can be stopped", () => {
    const p = replayTrail(skipTutorial(freshHatched(), HATCH), "rivals");
    expect(stopReplay(p).replaying).toBeNull();
    expect(stopReplay(stopReplay(p))).toEqual(stopReplay(p));
  });

  it("lists every trail with locked, active and done states", () => {
    const p = play(freshHatched(), FIRST_STEPS, facts());
    expect(guideEntries(p).map((e) => [e.number, e.state])).toEqual([
      [1, "done"],
      [2, "locked"],
      [3, "active"],
      [4, "locked"],
      [5, "locked"],
      [6, "locked"],
      [7, "locked"],
      [8, "locked"],
      [9, "locked"],
    ]);
  });
});

describe("storage and cross-device progress", () => {
  it("round-trips through the store and rewrites only when something changed", async () => {
    const store = new CountingStore();
    const f = facts();
    const first = await loadTrailProgress(store, f, { now: HATCH, releasedAt: HATCH - DAY });
    expect(store.writes).toBe(1);
    const again = await loadTrailProgress(store, f, { now: HATCH + HOUR, releasedAt: HATCH - DAY });
    expect(again).toEqual(first);
    expect(store.writes).toBe(1);
    await saveTrailProgress(store, play(again, ["catch"], f));
    const reloaded = await loadTrailProgress(store, f, { now: HATCH + HOUR, releasedAt: null });
    expect(reloaded.done["first-steps"]).toEqual(["catch"]);
    expect(reloaded.veteranAt).toBeNull();
  });

  it("rejects unusable records and drops unknown trails and steps", () => {
    expect(parseTrailProgress(undefined)).toBeNull();
    expect(parseTrailProgress("x")).toBeNull();
    expect(parseTrailProgress({ version: TRAIL_VERSION + 1 })).toBeNull();
    expect(
      parseTrailProgress({
        version: TRAIL_VERSION,
        started: { "first-steps": 5, bogus: 1, team: "soon" },
        completed: null,
        done: { "first-steps": ["catch", "catch", "fly", 7], nope: ["x"] },
        skippedAt: Number.NaN,
        veteranAt: 3,
        replaying: "nowhere",
      }),
    ).toEqual({
      version: TRAIL_VERSION,
      started: { "first-steps": 5 },
      completed: {},
      done: { "first-steps": ["catch"] },
      skippedAt: null,
      veteranAt: 3,
      replaying: null,
    });
  });

  it("survives a broken store", async () => {
    const p = await loadTrailProgress(new FailingStore(), facts(), {
      now: HATCH,
      releasedAt: HATCH - DAY,
    });
    expect(activeTrail(p)?.id).toBe("first-steps");
    await expect(saveTrailProgress(new FailingStore(), p)).resolves.toBeUndefined();
  });

  it("stores no browsing data: only ids, step ids and times", () => {
    const p = play(freshHatched(), FIRST_STEPS, facts({ catches: 2 }));
    const json = JSON.stringify(p);
    expect(json).not.toMatch(/https?:|\.com|\.org|wilds:/);
    expect(Object.keys(p).sort()).toEqual(
      ["completed", "done", "replaying", "skippedAt", "started", "veteranAt", "version"].sort(),
    );
  });

  it("packs finished trails into a bitmask and merges it on another device", () => {
    const p = play(freshHatched(), FIRST_STEPS, facts());
    expect(completedMask(p)).toBe(0b1);
    const other = mergeServerTrail(
      freshHatched(),
      { completedMask: 0b101, skippedAt: null },
      HATCH + HOUR,
    );
    expect(other.completed["first-steps"]).toBe(HATCH + HOUR);
    expect(other.completed.quests).toBe(HATCH + HOUR);
    expect(completedMask(other)).toBe(0b101);
    // With trails 1 and 3 done elsewhere, the next triggered trail starts here.
    expect(activeTrail(syncTrails(other, facts({ eggs: 1 }), HATCH + HOUR))?.id).toBe("eggs");
    // Merging never un-finishes or moves a local finish time.
    const kept = mergeServerTrail(p, { completedMask: 0, skippedAt: 42 }, HATCH + 9 * DAY);
    expect(kept.completed["first-steps"]).toBe(p.completed["first-steps"]);
    expect(kept.skippedAt).toBe(42);
  });
});
