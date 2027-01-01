import { describe, expect, it } from "vitest";
import { DEN_SNAPSHOT_KEY } from "../src/dens";
import {
  activityNotifyEvents,
  addMyDen,
  checkDenFlips,
  checkRecoveries,
  denFlipEvents,
  KO_WATCH_KEY,
  MY_DENS_KEY,
  type MyDen,
  NOTIFY_LIMITS,
  NOTIFY_LOG_KEY,
  type NotifyDeps,
  type NotifyEvent,
  notifyActivityFeed,
  recoveryEvents,
  rememberDen,
  retakeUrl,
  setKoWatch,
  throttle,
} from "../src/notify";
import { SETTINGS_KEY } from "../src/settings";
import { MemoryKeyValueStore } from "./fakes";

const NOW = Date.UTC(2027, 0, 1, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;

const den = (key: string, label = key, since = NOW - HOUR): MyDen => ({
  key,
  label,
  tribe: "mossborn",
  since,
});

const event = (key: string): NotifyEvent => ({
  key,
  kind: "recovered",
  title: "t",
  message: "m",
});

describe("notification events (ADR-0036)", () => {
  it("announces a den another tribe took, keeps held dens, forgets faded ones quietly", () => {
    const { events, remaining } = denFlipEvents(
      [
        den("youtube.com"),
        den("github.com"),
        den("wilds:reef:ab", "old.example"),
        den("new.com", "new.com", NOW - MIN),
      ],
      { "youtube.com": "emberclaw", "github.com": "mossborn" },
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "den_flipped", title: "Your den was taken" });
    expect(events[0]?.message).toContain("Emberclaw");
    expect(events[0]?.message).toContain("youtube.com");
    // github.com is still ours; new.com was guarded a minute ago (snapshot may lag).
    expect(remaining.map((d) => d.key)).toEqual(["github.com", "new.com"]);
  });

  it("offers Scout and retake on a single den-taken notice with the site to reopen (ADR-0155)", () => {
    const { events } = denFlipEvents([den("youtube.com")], { "youtube.com": "emberclaw" }, NOW);
    expect(events[0]?.message).toContain("Scout and retake");
    expect(events[0]?.action).toEqual({
      label: "Scout and retake",
      url: "https://youtube.com",
    });
    // A wild den's secret key is never turned into a URL.
    expect(retakeUrl("wilds:reef:ab")).toBeNull();
    expect(retakeUrl("old.example")).toBe("https://old.example");
  });

  it("batches several flips into one notification", () => {
    const { events } = denFlipEvents(
      [den("a.com"), den("b.com")],
      { "a.com": "emberclaw", "b.com": "tidewalkers" },
      NOW,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe("2 of your dens were taken");
    expect(events[0]?.action).toBeUndefined();
  });

  it("announces recovered creatures in one batch and reports the next wake-up", () => {
    const watch = [
      { id: "a", name: "Bognewt", koUntil: NOW - MIN },
      { id: "b", name: "Glowmoth", koUntil: NOW - 2 * MIN },
      { id: "c", name: "Reef Puffer", koUntil: NOW + HOUR },
    ];
    const result = recoveryEvents(watch, NOW);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.title).toBe("2 creatures are rested");
    expect(result.remaining.map((e) => e.id)).toEqual(["c"]);
    expect(result.nextWake).toBe(NOW + HOUR);
    const single = recoveryEvents([{ id: "a", name: "Bognewt", koUntil: NOW }], NOW);
    expect(single.events[0]?.title).toBe("Bognewt is rested");
    expect(single.nextWake).toBeNull();
  });

  it("remembers at most maxDens dens, newest last, without duplicates", () => {
    let dens: MyDen[] = [];
    for (let i = 0; i < NOTIFY_LIMITS.maxDens + 5; i++) {
      dens = addMyDen(dens, den(`d${i}.com`));
    }
    dens = addMyDen(dens, den("d10.com"));
    expect(dens).toHaveLength(NOTIFY_LIMITS.maxDens);
    expect(dens.at(-1)?.key).toBe("d10.com");
    expect(new Set(dens.map((d) => d.key)).size).toBe(dens.length);
  });
});

describe("notification throttling", () => {
  it("never repeats the same event within the dedupe window", () => {
    let log = throttle([], event("x"), NOW).log;
    expect(throttle(log, event("x"), NOW + HOUR).allow).toBe(false);
    log = throttle(log, event("x"), NOW + NOTIFY_LIMITS.dedupeMs + 1).log;
    expect(log.filter((e) => e.key === "x")).toHaveLength(2);
  });

  it("caps notifications per hour and per day", () => {
    let log: ReturnType<typeof throttle>["log"] = [];
    const allowed: boolean[] = [];
    for (let i = 0; i < NOTIFY_LIMITS.perHour + 2; i++) {
      const decision = throttle(log, event(`h${i}`), NOW + i * MIN);
      log = decision.log;
      allowed.push(decision.allow);
    }
    expect(allowed.filter(Boolean)).toHaveLength(NOTIFY_LIMITS.perHour);

    log = [];
    let shown = 0;
    // 48 distinct events, one every 30 minutes, over 24 hours.
    for (let i = 0; i < 48; i++) {
      const decision = throttle(log, event(`d${i}`), NOW + i * 30 * MIN);
      log = decision.log;
      shown += decision.allow ? 1 : 0;
    }
    expect(shown).toBe(NOTIFY_LIMITS.perDay);
  });
});

describe("background checks", () => {
  function deps(store: MemoryKeyValueStore, now = NOW) {
    const shown: NotifyEvent[] = [];
    return {
      shown,
      deps: {
        store,
        now: () => now,
        show: async (e: NotifyEvent) => {
          shown.push(e);
        },
      },
    };
  }

  it("notifies once about a flipped den from the stored snapshot", async () => {
    const store = new MemoryKeyValueStore();
    await rememberDen(store, den("youtube.com"));
    store.data.set(DEN_SNAPSHOT_KEY, { fetchedAt: NOW, owners: { "youtube.com": "emberclaw" } });
    const run = deps(store);
    expect(await checkDenFlips(run.deps)).toHaveLength(1);
    expect(run.shown).toHaveLength(1);
    expect(store.data.get(MY_DENS_KEY)).toEqual([]);
    expect(await checkDenFlips(run.deps)).toHaveLength(0);
  });

  it("stays silent when notifications are off, but still clears what it checked", async () => {
    const store = new MemoryKeyValueStore();
    store.data.set(SETTINGS_KEY, { notifications: false, reduceMotion: false });
    await setKoWatch(store, [{ id: "a", name: "Bognewt", koUntil: NOW - 1 }]);
    const run = deps(store);
    const result = await checkRecoveries(run.deps);
    expect(result.shown).toEqual([]);
    expect(run.shown).toEqual([]);
    expect(store.data.get(KO_WATCH_KEY)).toEqual([]);
    expect(store.data.get(NOTIFY_LOG_KEY)).toBeUndefined();
  });

  it("sends the recovered notification and returns when to wake next", async () => {
    const store = new MemoryKeyValueStore();
    const next = await setKoWatch(store, [
      { id: "a", name: "Bognewt", koUntil: NOW - 1 },
      { id: "b", name: "Glowmoth", koUntil: NOW + 2 * HOUR },
    ]);
    expect(next).toBe(NOW - 1);
    const run = deps(store);
    const result = await checkRecoveries(run.deps);
    expect(run.shown.map((e) => e.title)).toEqual(["Bognewt is rested"]);
    expect(result.nextWake).toBe(NOW + 2 * HOUR);
  });

  it("drops malformed stored entries", async () => {
    const store = new MemoryKeyValueStore();
    store.data.set(KO_WATCH_KEY, [{ id: 1 }, "x", { id: "a", name: "Bognewt", koUntil: NOW - 1 }]);
    const run = deps(store);
    await checkRecoveries(run.deps);
    expect(run.shown).toHaveLength(1);
  });
});

describe("activity Log notifications (ADR-0156)", () => {
  it("notifies only the top three Log kinds", () => {
    const events = activityNotifyEvents([
      { id: "event:1", kind: "den_taken", text: "The Emberclaw tribe took your Swamp den." },
      {
        id: "event:2",
        kind: "den_held",
        text: "The Emberclaw tribe challenged your Swamp den — your guards held.",
      },
      { id: "egg:e1", kind: "egg_ready", text: "A Bognewt egg is ready to hatch." },
      { id: "event:3", kind: "den_yield", text: "Your Swamp den paid 2 Shells." },
      { id: "quests:claimable", kind: "quest_claimable", text: "2 quests are ready to claim." },
    ]);
    expect(events.map((event) => event.kind)).toEqual(["activity", "activity", "activity"]);
    expect(events.map((event) => event.title)).toEqual([
      "Your den was taken",
      "Your guards held",
      "An egg is ready",
    ]);
    expect(events.every((event) => event.key.startsWith("activity:"))).toBe(true);
  });

  it("honours the Settings toggle and the daily cap", async () => {
    const store = new MemoryKeyValueStore();
    const shown: NotifyEvent[] = [];
    const run: NotifyDeps = {
      store,
      now: () => NOW,
      show: async (event) => {
        shown.push(event);
      },
    };
    // Notifications off: nothing is shown or logged.
    await store.set(SETTINGS_KEY, { notifications: false });
    expect(
      await notifyActivityFeed(run, [
        { id: "egg:1", kind: "egg_ready", text: "A Bognewt egg is ready to hatch." },
      ]),
    ).toEqual([]);
    expect(shown).toHaveLength(0);

    // Notifications on: the existing caps apply (at most 3 in an hour, 10 a day).
    await store.set(SETTINGS_KEY, { notifications: true });
    for (let i = 0; i < 12; i++) {
      await notifyActivityFeed(run, [
        { id: `egg:${i}`, kind: "egg_ready", text: "A Bognewt egg is ready to hatch." },
      ]);
    }
    expect(shown).toHaveLength(NOTIFY_LIMITS.perHour);
    expect(NOTIFY_LIMITS.perHour).toBeLessThanOrEqual(NOTIFY_LIMITS.perDay);
  });
});
