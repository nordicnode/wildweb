import { describe, expect, it } from "vitest";
import {
  activeCalendarEvents,
  activeEventsAt,
  CALENDAR_EVENTS,
  CALENDAR_METEOR_CREDIT,
  calendarEventsForYear,
  chooseEventBanner,
  ECLIPSE_WEATHER,
  EVENT_COPY,
  eventBanner,
  eventConditionTags,
  eventCopy,
  eventPriority,
  eventSpawnModifiers,
  eventTagsFor,
  eventTitanbornOdds,
  eventWeatherBoosts,
  eventWeatherId,
  formatEventCountdown,
  generateQuests,
  HOUR_MS,
  MOON_EPOCH_MS,
  MOON_SYNODIC_MS,
  moonPhaseAt,
  parsePulse,
  parsePulseEvents,
  parseWorldEventRecord,
  phaseAtHour,
  principalMoonInstants,
  QUEST_POOL,
  questTags,
  questTemplate,
  rollWeather,
  WORLD_BIOMES,
  WORLD_EVENT_CREDITS,
  type WorldEventRecord,
  type WorldPulse,
  weatherAt,
  worldSpawnModifiers,
} from "../src";

function hex(n: number): string {
  return n.toString(16).padStart(32, "0").slice(-32);
}

function event(overrides: Partial<WorldEventRecord> = {}): WorldEventRecord {
  return {
    id: "test-event",
    kind: "real",
    category: "sky",
    source: "sky",
    startsAt: Date.UTC(2027, 0, 1, 12),
    endsAt: Date.UTC(2027, 0, 1, 15),
    biome: null,
    intensity: 2,
    effect: { tag: "test" },
    copyKey: "eclipse",
    ...overrides,
  };
}

function pulse(hour: number, events?: WorldEventRecord[], seed = hex(hour)): WorldPulse {
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
      ...(events ? { events } : {}),
    },
  };
}

describe("bundled calendar (E1, ADR-0122)", () => {
  it("credits the IMO and keeps only ~10 meteor peaks a year", () => {
    expect(CALENDAR_METEOR_CREDIT).toBe("Source: IMO – imo.net");
    for (const year of [2026, 2027]) {
      const events = calendarEventsForYear(year);
      const meteors = events.filter((e) => e.source === "imo");
      expect(meteors.length).toBeGreaterThanOrEqual(8);
      expect(meteors.length).toBeLessThanOrEqual(12);
      for (const meteor of meteors) {
        expect(meteor.category).toBe("starfall");
        expect(meteor.biome).toBe("highlands");
        expect(meteor.effect.material).toBe("starshard");
        expect(meteor.effect.ambient).toBe("falling-stars");
        expect(meteor.endsAt - meteor.startsAt).toBe(24 * HOUR_MS);
      }
    }
  });

  it("every calendar event has curated copy and valid shape", () => {
    expect(CALENDAR_EVENTS.length).toBeGreaterThan(100);
    for (const e of CALENDAR_EVENTS) {
      expect(parseWorldEventRecord(e)).toEqual(e);
      expect(eventCopy(e.copyKey), e.id).not.toBeNull();
    }
    expect(WORLD_EVENT_CREDITS).toContain("Source: IMO – imo.net");
    expect(WORLD_EVENT_CREDITS).toContain("NOAA SWPC");
    expect(WORLD_EVENT_CREDITS).toContain("not endorsed by NOAA");
  });

  it("real eclipses are 3-hour world-wide Eclipse weather with Titanborn odds and 72 h notice", () => {
    const active = activeCalendarEvents(Date.UTC(2027, 1, 6, 16));
    const eclipse = active.find((e) => e.category === "eclipse");
    expect(eclipse).toMatchObject({
      id: "solar-2027-02-06",
      startsAt: Date.UTC(2027, 1, 6, 15),
      endsAt: Date.UTC(2027, 1, 6, 18),
      biome: null,
      copyKey: "eclipse",
    });
    expect(eclipse?.effect).toMatchObject({
      weather: "eclipse",
      titanbornOdds: 0.05,
      announceHours: 72,
      ambient: "eclipse",
    });
    expect(
      activeCalendarEvents(Date.UTC(2027, 7, 2, 9)).some((e) => e.id === "solar-2027-08-02"),
    ).toBe(true);
    expect(
      activeCalendarEvents(Date.UTC(2027, 7, 2, 12)).some((e) => e.category === "eclipse"),
    ).toBe(false);
  });

  it("Starfall, festivals and solstices/equinoxes are day or multi-day bundled events", () => {
    const starfall = activeCalendarEvents(Date.UTC(2027, 7, 13, 20));
    expect(starfall.some((e) => e.id === "perseids-2027" && e.category === "starfall")).toBe(true);
    const diwali = activeCalendarEvents(Date.UTC(2027, 9, 29, 12)).find(
      (e) => e.id === "diwali-2027",
    );
    expect(diwali).toMatchObject({ category: "festival", source: "festival", biome: "bazaar" });
    expect(diwali?.effect.ambient).toBe("lanterns");
    expect(diwali?.copyKey).toBe("festival-diwali");
    const equinox = activeCalendarEvents(Date.UTC(2027, 2, 20, 12)).find(
      (e) => e.effect.tag === "equinox",
    );
    expect(equinox?.category).toBe("sky");
    expect(equinox?.copyKey).toBe("equinox");
    // Midwinter 2026 runs across New Year into 2027.
    expect(
      activeCalendarEvents(Date.UTC(2027, 0, 1, 12)).some((e) => e.id === "midwinter-2026"),
    ).toBe(true);
  });

  it("moon phases: new at the epoch, full half a synodic month later, 2027 instants", () => {
    expect(moonPhaseAt(MOON_EPOCH_MS).phase).toBe("new");
    expect(moonPhaseAt(MOON_EPOCH_MS).illumination).toBeCloseTo(0, 5);
    expect(moonPhaseAt(MOON_EPOCH_MS + MOON_SYNODIC_MS / 2).phase).toBe("full");
    expect(moonPhaseAt(MOON_EPOCH_MS + MOON_SYNODIC_MS / 2).illumination).toBeCloseTo(1, 5);
    const instants = principalMoonInstants(2027);
    expect(instants.length).toBeGreaterThanOrEqual(48);
    expect(instants.length).toBeLessThanOrEqual(52);
    const firstFull = instants.find((i) => i.phase === "full");
    expect(firstFull).toBeDefined();
    expect(new Date(firstFull?.at ?? 0).toISOString().slice(0, 10)).toBe("2027-01-22");
    const fullEvent = activeCalendarEvents(Date.UTC(2027, 0, 22, 12)).find(
      (e) => e.copyKey === "full-moon",
    );
    expect(fullEvent?.effect).toMatchObject({
      tag: "full-moon",
      nightSpawn: { chance: 2 },
      weatherBoost: { reef: { riptide: 3 } },
    });
    const newEvent = activeCalendarEvents(Date.UTC(2027, 1, 6, 1)).find(
      (e) => e.copyKey === "new-moon",
    );
    expect(newEvent?.effect.weatherBoost).toEqual({
      caverns: { glowfall: 4 },
      reef: { riptide: 3 },
    });
    const quarter = activeCalendarEvents(Date.UTC(2027, 0, 15, 12)).find(
      (e) => e.effect.tag === "moon-swell",
    );
    expect(quarter?.effect.weatherBoost).toEqual({ reef: { riptide: 1.5 } });
  });
});

describe("event banner", () => {
  it("shows an active event with a countdown and picks the highest priority", () => {
    const now = Date.UTC(2027, 1, 6, 16);
    const banner = eventBanner(now, null);
    expect(banner).toMatchObject({ state: "active", title: "Eclipse", countdown: "2 h" });
    expect(banner?.text).toContain("Eclipse — ");
    expect(banner?.text).toContain("Ends in 2 h.");
    expect(banner?.ambient).toBe("eclipse");
  });

  it("announces an eclipse days ahead from bundled data without a pulse", () => {
    const soon = eventBanner(Date.UTC(2027, 1, 5, 12), null);
    expect(soon).toMatchObject({ state: "upcoming", title: "Eclipse", countdown: "27 h" });
    expect(soon?.text).toContain("Eclipse in 27 h");
    expect(eventBanner(Date.UTC(2027, 1, 1, 12), null)).toBeNull();
  });

  it("formats countdowns and prefers active pulse events (e.g. fetched Aurora)", () => {
    expect(formatEventCountdown(30_000)).toBe("1 min");
    expect(formatEventCountdown(45 * 60_000)).toBe("45 min");
    expect(formatEventCountdown(2.6 * HOUR_MS)).toBe("3 h");
    expect(formatEventCountdown(50 * HOUR_MS)).toBe("3 days");
    const now = Date.UTC(2027, 2, 15, 12, 30);
    const aurora = event({
      id: "noaa-kp-1",
      category: "aurora",
      source: "noaa-swpc",
      startsAt: now - 30 * 60_000,
      endsAt: now + 2.5 * HOUR_MS,
      biome: "highlands",
      copyKey: "aurora",
      effect: { weather: { highlands: "aurora" }, ambient: "aurora", tag: "aurora" },
    });
    const banner = eventBanner(now, pulse(Math.floor(now / HOUR_MS), [aurora]));
    expect(banner).toMatchObject({ id: "noaa-kp-1", title: "Aurora", state: "active" });
    expect(banner?.ambient).toBe("aurora");
    expect(banner?.text).toContain("Ends in 3 h.");
  });

  it("prioritises active pulse events over upcoming calendar announcements", () => {
    const now = Date.UTC(2027, 1, 5, 12);
    const active = event({
      id: "moon-event",
      startsAt: now - HOUR_MS,
      endsAt: now + 2 * HOUR_MS,
      copyKey: "moon-swell",
      effect: { tag: "moon-swell", priority: 2 },
    });
    const banner = chooseEventBanner(
      now,
      [active],
      [
        event({
          id: "eclipse",
          category: "eclipse",
          copyKey: "eclipse",
          effect: { priority: 10, announceHours: 72 },
        }),
      ],
    );
    expect(banner?.id).toBe("moon-event");
    expect(banner?.state).toBe("active");
  });
});

describe("pulse events and effects", () => {
  it("parses events in the pulse and drops malformed entries", () => {
    const valid = event({ id: "pulse-event", startsAt: 1000, endsAt: 2000 });
    const base = pulse(10);
    const parsed = parsePulse({
      ...base,
      state: { ...base.state, events: [valid, { id: "bad" }] },
    });
    expect(parsed?.state.events).toEqual([valid]);
    const nonArray = parsePulse({ ...base, state: { ...base.state, events: "nope" } });
    expect(nonArray?.state.events).toBeUndefined();
    expect(parsePulseEvents([valid, valid])).toHaveLength(1);
  });

  it("rejects malformed event records and effects", () => {
    const good = event();
    expect(parseWorldEventRecord(good)).toEqual(good);
    expect(parseWorldEventRecord({ ...good, kind: "titan" })).toBeNull();
    expect(parseWorldEventRecord({ ...good, category: "news" })).toBeNull();
    expect(parseWorldEventRecord({ ...good, source: "feed" })).toBeNull();
    expect(parseWorldEventRecord({ ...good, biome: "moon" })).toBeNull();
    expect(parseWorldEventRecord({ ...good, endsAt: good.startsAt })).toBeNull();
    expect(parseWorldEventRecord({ ...good, intensity: 6 })).toBeNull();
    expect(parseWorldEventRecord({ ...good, copyKey: "Bad Copy" })).toBeNull();
    expect(parseWorldEventRecord({ ...good, effect: { titanbornOdds: 2 } })).toBeNull();
    expect(parseWorldEventRecord({ ...good, effect: { weather: { moon: "aurora" } } })).toBeNull();
    expect(parseWorldEventRecord({ ...good, effect: { announceHours: -1 } })).toBeNull();
  });

  it("Eclipse forces Eclipse weather in every biome and carries Titanborn odds", () => {
    const eclipse = event({
      id: "solar",
      category: "eclipse",
      startsAt: 0,
      endsAt: 10 * HOUR_MS,
      copyKey: "eclipse",
      effect: { weather: "eclipse", titanbornOdds: 0.05, tag: "eclipse", ambient: "eclipse" },
    });
    const p = pulse(12, [eclipse]);
    for (const biome of WORLD_BIOMES) {
      expect(weatherAt(p, biome)).toEqual(ECLIPSE_WEATHER);
      expect(eventWeatherId([eclipse], biome)).toBe("eclipse");
      expect(eventTitanbornOdds([eclipse], biome)).toBe(0.05);
      expect(eventTagsFor([eclipse], biome)).toEqual(["eclipse"]);
    }
    expect(ECLIPSE_WEATHER).toMatchObject({ id: "eclipse", name: "Eclipse", signature: true });
    expect(eventTitanbornOdds([], "highlands")).toBe(0);
  });

  it("Aurora forces Highlands Aurora and (G3+) Caverns Glowfall only", () => {
    const g1 = event({
      id: "g1",
      category: "aurora",
      source: "noaa-swpc",
      biome: "highlands",
      copyKey: "aurora",
      effect: { weather: { highlands: "aurora" }, tag: "aurora" },
    });
    const p = pulse(12, [g1]);
    expect(weatherAt(p, "highlands").id).toBe("aurora");
    expect(weatherAt(p, "caverns").id).not.toBe("glowfall");
    expect(eventTagsFor([g1], "highlands")).toEqual(["aurora"]);
    expect(eventTagsFor([g1], "swamp")).toEqual([]);

    const g3 = event({
      id: "g3",
      category: "aurora",
      source: "noaa-swpc",
      biome: "highlands",
      copyKey: "aurora-glowfall",
      effect: { weather: { highlands: "aurora", caverns: "glowfall" }, tag: "aurora" },
    });
    const strong = pulse(12, [g3]);
    expect(weatherAt(strong, "caverns").id).toBe("glowfall");
  });

  it("New moon raises Glowfall odds through weather boosts", () => {
    let seed: string | null = null;
    for (let i = 1; i < 2000 && !seed; i++) {
      const candidate = hex(i);
      const base = rollWeather("caverns", candidate, candidate);
      const boosted = rollWeather("caverns", candidate, candidate, { glowfall: 4 });
      if (base.id !== "glowfall" && boosted.id === "glowfall") {
        seed = candidate;
      }
    }
    expect(seed).not.toBeNull();
    const newMoon = event({
      id: "new-moon",
      startsAt: 0,
      endsAt: 10 * HOUR_MS,
      copyKey: "new-moon",
      effect: {
        tag: "new-moon",
        weatherBoost: { caverns: { glowfall: 4 }, reef: { riptide: 3 } },
      },
    });
    if (seed === null) throw new Error("no boost seed found");
    const p = pulse(12, [newMoon], seed);
    expect(weatherAt(p, "caverns").id).toBe("glowfall");
    expect(eventWeatherBoosts([newMoon], "caverns")).toEqual({ glowfall: 4 });
    expect(eventWeatherBoosts([newMoon], "highlands")).toEqual({});
  });

  it("Full moon doubles night spawn chance in night biomes, not in day biomes", () => {
    const nightHour =
      Array.from({ length: 6 }, (_, i) => 499_092 + i).find(
        (h) => phaseAtHour("highlands", h) === "night",
      ) ?? 499_092;
    const dayHour =
      Array.from({ length: 6 }, (_, i) => 499_092 + i).find(
        (h) => phaseAtHour("highlands", h) === "day",
      ) ?? 499_092;
    const full = event({
      id: "full",
      startsAt: 0,
      endsAt: 10 * HOUR_MS,
      copyKey: "full-moon",
      effect: { tag: "full-moon", nightSpawn: { chance: 2 }, priority: 3 },
    });
    const nightMods = worldSpawnModifiers(pulse(nightHour, [full]), "highlands");
    expect(nightMods.chance).toBe(2);
    const dayMods = worldSpawnModifiers(pulse(dayHour, [full]), "highlands");
    expect(dayMods.chance).toBeUndefined();
    expect(eventSpawnModifiers([full], "highlands", "night").chance).toBe(2);
    expect(eventSpawnModifiers([full], "highlands", "day").chance).toBeUndefined();
    expect(eventPriority(full)).toBe(3);
    expect(activeEventsAt([full], 1000)).toHaveLength(1);
  });

  it("event condition tags come from active events and tag priority", () => {
    const starfall = event({
      id: "starfall",
      category: "starfall",
      source: "imo",
      biome: "highlands",
      copyKey: "starfall",
      effect: { tag: "starfall" },
    });
    expect(eventConditionTags([starfall])).toEqual(["starfall"]);
    expect(eventTagsFor([starfall], "highlands")).toEqual(["starfall"]);
    expect(eventTagsFor([starfall], "reef")).toEqual([]);
  });
});

describe("event-conditioned quests", () => {
  it("has valid event templates and never offers them without an active event", () => {
    const template = questTemplate("event-starfall");
    expect(template).toMatchObject({
      id: "event-starfall",
      event: "starfall",
      metric: "catch.event.starfall",
      period: "daily",
    });
    expect(QUEST_POOL.event.length).toBeGreaterThanOrEqual(5);
    const base = {
      period: "daily" as const,
      seed: hex(42),
      playerId: "player-1",
      periodIndex: 20_000,
    };
    const without = generateQuests(base);
    expect(without.some((q) => q.templateId.startsWith("event-"))).toBe(false);
    let found: ReturnType<typeof generateQuests> | null = null;
    for (let i = 1; i <= 100 && !found; i++) {
      const quests = generateQuests({ ...base, seed: hex(42 + i), activeEvents: ["starfall"] });
      if (quests.some((q) => q.templateId === "event-starfall")) {
        found = quests;
      }
    }
    expect(found).not.toBeNull();
    const starfallQuest = found?.find((q) => q.templateId === "event-starfall");
    expect(starfallQuest).toBeDefined();
    if (!starfallQuest) throw new Error("missing event quest");
    expect(starfallQuest.metric).toBe("catch.event.starfall");
    expect(starfallQuest.title).toBe("Starfall catch");
    expect(starfallQuest.param).toBeNull();
  });

  it("counts catch.event.* tags from event catches only", () => {
    const catchEvent = {
      kind: "catch" as const,
      caught: true,
      biome: "highlands" as const,
      wilds: false,
      phase: "night" as const,
      weather: "clear",
      types: ["ember" as const],
      rarity: "common" as const,
      shiny: false,
      blighted: false,
      events: ["starfall", "full-moon"],
    };
    const tags = questTags(catchEvent);
    expect(tags).toContain("catch.event.starfall");
    expect(tags).toContain("catch.event.full-moon");
    const missed = questTags({ ...catchEvent, caught: false });
    expect(missed).not.toContain("catch.event.starfall");
    expect(questTags({ ...catchEvent, events: ["Bad Tag!"] })).not.toContain(
      "catch.event.Bad Tag!",
    );
  });

  it("all copy keys used by the bundled calendar exist", () => {
    for (const e of CALENDAR_EVENTS) {
      expect(EVENT_COPY[e.copyKey], e.copyKey).toBeDefined();
    }
    expect(eventCopy("missing-key")).toBeNull();
  });
});
