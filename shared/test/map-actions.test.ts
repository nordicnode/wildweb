import { describe, expect, it } from "vitest";
import {
  ACTION_COSTS,
  BLIGHT,
  BLIGHT_CELL_COUNT,
  BLIGHT_COLS,
  cellBiome,
  eventMarkers,
  goHereAction,
  guardAction,
  heartMapMarkers,
  heartStrikeAction,
  type MapDenTarget,
  type Quest,
  questMarkers,
  scoutAction,
  type WorldPulse,
  worldHour,
} from "../src";
import { LANDMARKS } from "../src/worldmap";

const CURATED: MapDenTarget = {
  key: "cnn.com",
  biome: "swamp",
  owner: null,
  site: "cnn.com",
  myTribe: "mossborn",
  signedIn: true,
  energy: 10,
  guardCandidates: ["c1", "c2"],
};

const WILD: MapDenTarget = {
  key: "wilds:swamp:abcdef",
  biome: "swamp",
  owner: "emberclaw",
  site: null,
  myTribe: "mossborn",
  signedIn: true,
  energy: 10,
  guardCandidates: ["c1"],
};

describe("scout action (ADR-0221)", () => {
  it("scouts a remembered curated den by naming its site and cost", () => {
    const action = scoutAction(CURATED);
    expect(action.enabled).toBe(true);
    expect(action.cost).toBe(ACTION_COSTS.scout);
    expect(action.reason).toBeNull();
    expect(action.request).toEqual({ method: "POST", path: "/scout", body: { site: "cnn.com" } });
  });

  it("never sends a wild den's secret site and says why", () => {
    const action = scoutAction(WILD);
    expect(action.enabled).toBe(false);
    expect(action.request).toBeNull();
    expect(action.reason).toMatch(/secret/);
  });

  it("asks a signed-out player to sign in and an empty player for energy", () => {
    expect(scoutAction({ ...CURATED, signedIn: false }).reason).toMatch(/Sign in/);
    expect(scoutAction({ ...CURATED, energy: 0 }).reason).toMatch(/energy/i);
    expect(scoutAction({ ...CURATED, energy: 0 }).enabled).toBe(false);
  });
});

describe("queue a guard action (ADR-0221)", () => {
  it("posts the chosen creature on an unheld or own-tribe den", () => {
    const action = guardAction(CURATED, "c1");
    expect(action.enabled).toBe(true);
    expect(action.cost).toBe(ACTION_COSTS.guard);
    expect(action.request).toEqual({
      method: "POST",
      path: "/guard",
      body: { site: "cnn.com", creatureId: "c1" },
    });
  });

  it("turns an enemy den into a challenge hint", () => {
    const action = guardAction({ ...CURATED, owner: "emberclaw" }, "c1");
    expect(action.enabled).toBe(false);
    expect(action.reason).toMatch(/challenge it instead/);
  });

  it("needs a creature that can stand guard and enough energy", () => {
    expect(guardAction(CURATED, null).reason).toMatch(/Choose a creature/);
    expect(guardAction(CURATED, "zz").reason).toMatch(/can't stand guard/);
    expect(guardAction({ ...CURATED, guardCandidates: [] }, "c1").reason).toMatch(
      /No creature can stand guard/,
    );
    expect(guardAction({ ...CURATED, energy: 1 }, "c1").reason).toMatch(/energy/i);
    expect(guardAction({ ...CURATED, myTribe: null }, "c1").reason).toMatch(/tribe/);
    expect(guardAction(WILD, "c1").request).toBeNull();
  });
});

describe("go here link (ADR-0221, ADR-0043)", () => {
  it("opens a curated landmark site and nothing else", () => {
    const action = goHereAction("cnn.com");
    expect(action?.kind).toBe("go-here");
    expect(action?.link).toEqual({ label: "cnn.com", url: "https://cnn.com" });
    for (const landmark of LANDMARKS) {
      const url = goHereAction(landmark.domain)?.link?.url;
      expect(url).toMatch(/^https:\/\//);
      expect(url?.startsWith("https://")).toBe(true);
      expect(LANDMARKS.some((l) => `https://${l.domain}` === url)).toBe(true);
    }
  });

  it("links no wild den and no non-landmark site", () => {
    expect(goHereAction("wilds:swamp:abcdef")).toBeNull();
    expect(goHereAction("example.org")).toBeNull();
  });
});

describe("heart markers and strike (ADR-0221)", () => {
  const cell =
    Array.from({ length: BLIGHT_CELL_COUNT }, (_, i) => i).find((i) => cellBiome(i) === "swamp") ??
    0;

  it("puts a heart at the centre of its Blight cell on land", () => {
    const [marker] = heartMapMarkers([{ id: 3, cell, hp: 200, maxHp: 300 }]);
    expect(marker).toMatchObject({
      id: 3,
      cell,
      x: (cell % BLIGHT_COLS) * 4 + 2,
      y: Math.floor(cell / BLIGHT_COLS) * 4 + 2,
      hp: 200,
      maxHp: 300,
      broken: false,
      biome: "swamp",
    });
  });

  it("builds the strike payload the cleanse route takes", () => {
    const action = heartStrikeAction(
      { id: 3, hp: 200, broken: false },
      { signedIn: true, energy: 5 },
    );
    expect(action.enabled).toBe(true);
    expect(action.cost).toBe(BLIGHT.cleanseCost);
    expect(action.label).toBe("Strike this Heart");
    expect(action.request).toEqual({ method: "POST", path: "/cleanse", body: { heart: 3 } });
  });

  it("explains a broken heart, no energy and signed out", () => {
    expect(
      heartStrikeAction({ id: 3, hp: 0, broken: true }, { signedIn: true, energy: 5 }).reason,
    ).toMatch(/already broken/);
    expect(
      heartStrikeAction({ id: 3, hp: 9, broken: false }, { signedIn: true, energy: 1 }).reason,
    ).toMatch(/energy/i);
    expect(
      heartStrikeAction({ id: 3, hp: 9, broken: false }, { signedIn: false, energy: 5 }).reason,
    ).toMatch(/Sign in/);
  });
});

function quest(over: Partial<Quest>): Quest {
  return {
    id: "d1-0",
    period: "daily",
    periodIndex: 1,
    slot: 0,
    templateId: "catch-biome",
    family: "catch",
    trust: "server",
    metric: "catch:swamp",
    mode: "count",
    goal: 3,
    title: "Catch 3 creatures in the Swamp",
    hint: "Swamp",
    reward: { shells: 10, energy: 1, xp: 20, tp: 0, egg: false, eggSpecies: null },
    param: "swamp",
    rerolled: false,
    ...over,
  };
}

describe("quest and event markers (ADR-0221)", () => {
  it("puts a biome quest pin on that continent with its real progress", () => {
    const [marker] = questMarkers([quest({})], { "catch:swamp": 2 });
    expect(marker).toMatchObject({
      biome: "swamp",
      x: 46,
      y: 44,
      progress: 2,
      goal: 3,
      done: false,
    });
    const [done] = questMarkers([quest({})], { "catch:swamp": 5 });
    expect(done?.done).toBe(true);
  });

  it("reads a weather parameter and falls back to the world centre", () => {
    const [weather] = questMarkers([quest({ param: "highlands.rain" })]);
    expect(weather?.biome).toBe("highlands");
    expect(weather?.weather).toBe("rain");
    const [anywhere] = questMarkers([quest({ param: null })]);
    expect(anywhere?.biome).toBeNull();
    expect(anywhere?.x).toBeGreaterThan(0);
  });

  it("marks only the events active now, at their biome's centre", () => {
    const now = Date.UTC(2027, 0, 1, 12);
    const event = {
      id: "e1",
      kind: "real" as const,
      category: "eclipse" as const,
      source: "sky" as const,
      startsAt: now - 1000,
      endsAt: now + 1000,
      biome: "reef" as const,
      intensity: 1,
      effect: {},
      copyKey: "no-such-copy",
    };
    const pulse = {
      hour: worldHour(now),
      seed: "a".repeat(32),
      state: {
        v: 1,
        weather: { block: 0, seed: "a".repeat(32), prev: "b".repeat(32) },
        day: { index: 0, seed: "a".repeat(32) },
        activity: { attempts: 0, catches: 0 },
        events: [event],
      },
    } satisfies WorldPulse;
    const markers = eventMarkers(pulse, now);
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ id: "e1", biome: "reef", x: 46, y: 116 });
    expect(markers[0]?.title.length).toBeGreaterThan(0);
    expect(eventMarkers(pulse, now + 5000)).toHaveLength(0);
    expect(eventMarkers(null, now)).toHaveLength(0);
  });
});
