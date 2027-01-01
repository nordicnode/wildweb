import { describe, expect, it } from "vitest";
import type { WorldEventRecord } from "../src/world/events";
import { parseWorldEventRecord } from "../src/world/events";
import {
  activeEventPackages,
  EVENT_PACKAGES,
  eventDropGrantKey,
  eventDropHits,
  eventPackageById,
  eventPackageForEvent,
  eventPackageIcon,
  eventPackageMaterial,
  eventPackagePins,
  openEventQuestTemplates,
  packageLogLine,
  parseEventPackages,
} from "../src/world/packages";

// Event packages (audit #15, ADR-0190): every real-world event ships as one
// bundle (material drop, quest chain, cosmetic at the Trader).

const T0 = Date.UTC(2027, 1, 1, 12, 0, 0);
const HOUR = 3_600_000;

function event(overrides: Record<string, unknown> = {}): WorldEventRecord {
  const parsed = parseWorldEventRecord({
    id: "test-event",
    kind: "real",
    category: "starfall",
    source: "imo",
    startsAt: T0 - HOUR,
    endsAt: T0 + 23 * HOUR,
    biome: "highlands",
    intensity: 2,
    copyKey: "starfall",
    effect: { tag: "starfall", material: "starshard", ambient: "falling-stars", priority: 8 },
    ...overrides,
  });
  if (!parsed) {
    throw new Error("test event did not parse");
  }
  return parsed;
}

describe("event packages (ADR-0190)", () => {
  it("ships a package for every real-world event family with curated data", () => {
    const ids = EVENT_PACKAGES.map((pkg) => pkg.id);
    expect(ids).toEqual(["starfall", "festival", "eclipse", "aurora", "solstice", "equinox"]);
    const starfall = eventPackageById("starfall");
    expect(starfall?.material).toEqual({
      id: "starshard",
      name: "Starshard",
      description:
        "A shard of fallen star. Crests of light cross the Highlands on Starfall nights.",
    });
    expect(starfall?.drop).toEqual({ material: "starshard", chanceBp: 4000, maxPerEvent: 3 });
    expect(starfall?.questChain).toEqual(["event-starfall"]);
    expect(starfall?.cosmetic).toMatchObject({
      id: "starwatcher",
      title: "Starwatcher",
      cost: { material: "starshard", quantity: 3 },
    });
    expect(eventPackageMaterial("starshard")?.name).toBe("Starshard");
    expect(eventPackageMaterial("checkmate")).toBeNull();
    expect(eventPackageById("nope")).toBeNull();
  });

  it("matches events to their package by category and tag, and leaves plain moons unpackaged", () => {
    expect(eventPackageForEvent(event())?.id).toBe("starfall");
    expect(
      eventPackageForEvent(
        event({
          category: "festival",
          source: "festival",
          biome: "bazaar",
          copyKey: "festival-holi",
          effect: { tag: "festival", ambient: "lanterns", priority: 9 },
        }),
      )?.id,
    ).toBe("festival");
    expect(
      eventPackageForEvent(
        event({
          category: "eclipse",
          source: "sky",
          biome: null,
          copyKey: "eclipse",
          effect: { weather: "eclipse", tag: "eclipse", priority: 10 },
        }),
      )?.id,
    ).toBe("eclipse");
    expect(
      eventPackageForEvent(
        event({
          category: "aurora",
          source: "noaa-swpc",
          copyKey: "aurora",
          effect: { tag: "aurora", ambient: "aurora", priority: 7 },
        }),
      )?.id,
    ).toBe("aurora");
    expect(
      eventPackageForEvent(
        event({
          category: "sky",
          source: "sky",
          biome: null,
          copyKey: "solstice",
          effect: { tag: "solstice", priority: 2 },
        }),
      )?.id,
    ).toBe("solstice");
    expect(
      eventPackageForEvent(
        event({
          category: "sky",
          source: "sky",
          biome: null,
          copyKey: "equinox",
          effect: { tag: "equinox", priority: 2 },
        }),
      )?.id,
    ).toBe("equinox");
    expect(
      eventPackageForEvent(
        event({
          category: "sky",
          source: "sky",
          biome: null,
          copyKey: "full-moon",
          effect: { tag: "full-moon", priority: 1 },
        }),
      ),
    ).toBeNull();
  });

  it("lists the packages of active events only, highest priority first", () => {
    const festival = event({
      id: "festival-holi-2027",
      category: "festival",
      source: "festival",
      biome: "bazaar",
      copyKey: "festival-holi",
      effect: { tag: "festival", ambient: "lanterns", priority: 9 },
    });
    const starfall = event();
    const ended = event({ id: "old-starfall", startsAt: T0 - 48 * HOUR, endsAt: T0 - 24 * HOUR });
    const future = event({ id: "next-starfall", startsAt: T0 + 24 * HOUR, endsAt: T0 + 48 * HOUR });
    const active = activeEventPackages([starfall, festival, ended, future], T0);
    expect(active.map((entry) => entry.package.id)).toEqual(["festival", "starfall"]);
    expect(active[0]?.title).toBe("Holi");
    expect(active[1]?.title).toBe("Starfall");
    expect(activeEventPackages([ended, future], T0)).toEqual([]);
    expect(activeEventPackages(undefined, T0)).toEqual([]);
  });

  it("rolls drops in basis points, one idempotent grant key per drop", () => {
    const drop = { chanceBp: 4000 };
    expect(eventDropHits(drop, 0)).toBe(true);
    expect(eventDropHits(drop, 0.3999)).toBe(true);
    expect(eventDropHits(drop, 0.4)).toBe(false);
    expect(eventDropHits(drop, 0.9999)).toBe(false);
    expect(eventDropHits(drop, -0.01)).toBe(false);
    expect(eventDropHits(drop, 1)).toBe(false);
    expect(eventDropHits({ chanceBp: 10_000 }, 0.9999)).toBe(true);
    expect(eventDropGrantKey("perseids-2027", "starshard", 2)).toBe("perseids-2027:starshard:2");
  });

  it("writes a plain-words Log line for an active package", () => {
    const starfall = activeEventPackages([event()], T0)[0];
    expect(packageLogLine(starfall as NonNullable<typeof starfall>)).toBe(
      "Starfall is active: Starshards drop in the Highlands. Trade 3 Starshards at the Trader for the Starwatcher title.",
    );
    const festival = activeEventPackages(
      [
        event({
          id: "festival-holi-2027",
          category: "festival",
          source: "festival",
          biome: "bazaar",
          copyKey: "festival-holi",
          effect: { tag: "festival", ambient: "lanterns", priority: 9 },
        }),
      ],
      T0,
    )[0];
    expect(packageLogLine(festival as NonNullable<typeof festival>)).toBe(
      "Holi is active: the Lantern Bearer title is at the Trader.",
    );
  });

  it("rejects malformed package data with a clear error", () => {
    const good = {
      id: "starfall",
      name: "Starfall",
      category: "starfall",
      tags: ["starfall"],
      material: { id: "starshard", name: "Starshard", description: "A fallen star." },
      drop: { material: "starshard", chanceBp: 4000, maxPerEvent: 3 },
      questChain: ["event-starfall"],
      cosmetic: {
        id: "starwatcher",
        title: "Starwatcher",
        name: "Starwatcher title",
        description: "A title.",
        cost: { material: "starshard", quantity: 3 },
      },
    };
    expect(parseEventPackages({ version: 1, packages: [good] })).toHaveLength(1);
    const bad = (patch: Record<string, unknown>) => ({
      version: 1,
      packages: [{ ...good, ...patch }],
    });
    expect(() => parseEventPackages(bad({ id: "Starfall" }))).toThrow(/bad id/);
    expect(() => parseEventPackages(bad({ category: "meteor" }))).toThrow(/bad category/);
    expect(() => parseEventPackages(bad({ tags: [] }))).toThrow(/bad tags/);
    expect(() => parseEventPackages(bad({ questChain: ["a", "a"] }))).toThrow(/bad quest chain/);
    expect(() =>
      parseEventPackages(bad({ drop: { material: "pearl", chanceBp: 4000, maxPerEvent: 3 } })),
    ).toThrow(/drop must name the package material/);
    expect(() =>
      parseEventPackages(
        bad({
          cosmetic: { ...good.cosmetic, cost: { shells: 10, material: "starshard", quantity: 3 } },
        }),
      ),
    ).toThrow(/bad cosmetic/);
    expect(() => parseEventPackages({ version: 1, packages: [good, good] })).toThrow(
      /duplicate id/,
    );
    expect(() => parseEventPackages({ version: 2, packages: [] })).toThrow(/expected/);
  });

  it("opens one event quest per chain and the next once the first is claimed (ADR-0192)", () => {
    const packages = EVENT_PACKAGES;
    const festival = eventPackageById("festival");
    const starfall = eventPackageById("starfall");
    if (!festival || !starfall) {
      throw new Error("festival and starfall packages must exist");
    }
    expect(openEventQuestTemplates([festival], [])).toEqual(["event-festival-catch"]);
    expect(openEventQuestTemplates([festival], ["event-festival-catch"])).toEqual([
      "event-festival-trade",
    ]);
    expect(
      openEventQuestTemplates([festival], ["event-festival-catch", "event-festival-trade"]),
    ).toEqual([]);
    expect(openEventQuestTemplates([starfall], ["event-starfall"])).toEqual([]);
    expect(openEventQuestTemplates(packages, [])).toContain("event-starfall");
    expect(openEventQuestTemplates(packages, [])).not.toContain("event-festival-trade");
  });

  it("places one map pin per active package on the event's own biome (ADR-0194)", () => {
    const pins = eventPackagePins([event()], T0);
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({
      eventId: "test-event",
      packageId: "starfall",
      biome: "highlands",
      title: "Starfall",
      icon: "event-starfall",
      line: "Starfall is active: Starshards drop in the Highlands. Trade 3 Starshards at the Trader for the Starwatcher title.",
    });
    expect(eventPackageIcon({ id: "festival" })).toBe("event-festival");
    expect(eventPackagePins(undefined, T0)).toEqual([]);
    const noBiome = eventPackagePins([event({ biome: null })], T0);
    expect(noBiome[0]?.biome).toBeNull();
  });
});
