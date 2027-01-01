import {
  eventBanner,
  generateWorld,
  HOUR_MS,
  NO_BIOME,
  PHASE_IDS,
  phaseAtHour,
  phasesAt,
  WORLD_BIOMES,
  WORLD_SEED,
  type WorldPulse,
  weatherAt,
  weatherBlock,
  worldHour,
} from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { PHASE_ART, WEATHER_ART } from "../src/art";
import { PHASE_TINT, skyPixels } from "../src/hub/model";
import {
  continentSkies,
  currentPulse,
  EVENT_CREDITS,
  eventBannerFor,
  forecastLine,
  forecastRibbon,
  loadWorldPulse,
  readStoredPulse,
  skyLegendLine,
  skyView,
  WORLD_PULSE_KEY,
  WORLD_RETRY_MS,
} from "../src/world";
import { MemoryKeyValueStore } from "./fakes";

const NOW = Date.UTC(2027, 0, 1, 12, 37);
const HOUR = worldHour(NOW);

function pulseFor(hour: number, tag = 1): WorldPulse {
  const seed = ((hour * 977 + tag) >>> 0).toString(16).padStart(8, "0").repeat(4);
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

describe("loadWorldPulse", () => {
  it("fetches once, then serves the hour's pulse from storage", async () => {
    const store = new MemoryKeyValueStore();
    const fetchWorld = vi.fn(async () => ({ pulse: pulseFor(HOUR) }));
    expect(await loadWorldPulse({ store, fetchWorld, now: () => NOW })).toEqual(pulseFor(HOUR));
    expect(await loadWorldPulse({ store, fetchWorld, now: () => NOW + 10 * 60_000 })).toEqual(
      pulseFor(HOUR),
    );
    expect(fetchWorld).toHaveBeenCalledTimes(1);
    expect((await readStoredPulse(store))?.pulse).toEqual(pulseFor(HOUR));
  });

  it("fetches again when the hour turns", async () => {
    const store = new MemoryKeyValueStore();
    let hour = HOUR;
    const fetchWorld = vi.fn(async () => ({ pulse: pulseFor(hour) }));
    await loadWorldPulse({ store, fetchWorld, now: () => NOW });
    hour = HOUR + 1;
    const next = await loadWorldPulse({ store, fetchWorld, now: () => NOW + HOUR_MS });
    expect(next?.hour).toBe(HOUR + 1);
    expect(fetchWorld).toHaveBeenCalledTimes(2);
  });

  it("returns null for a pulse from another hour and retries at most once a minute", async () => {
    const store = new MemoryKeyValueStore();
    const fetchWorld = vi.fn(async () => ({ pulse: pulseFor(HOUR - 1) })); // server is behind
    expect(await loadWorldPulse({ store, fetchWorld, now: () => NOW })).toBeNull();
    expect(await loadWorldPulse({ store, fetchWorld, now: () => NOW + 30_000 })).toBeNull();
    expect(fetchWorld).toHaveBeenCalledTimes(1);
    await loadWorldPulse({ store, fetchWorld, now: () => NOW + WORLD_RETRY_MS });
    expect(fetchWorld).toHaveBeenCalledTimes(2);
  });

  it("survives a failing or malformed response, keeping the throttle", async () => {
    const store = new MemoryKeyValueStore();
    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(await loadWorldPulse({ store, fetchWorld: failing, now: () => NOW })).toBeNull();
    expect(await loadWorldPulse({ store, fetchWorld: failing, now: () => NOW + 1000 })).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    const malformed = vi.fn(async () => ({ pulse: { hour: HOUR, seed: "nope" } }));
    expect(
      await loadWorldPulse({ store, fetchWorld: malformed, now: () => NOW + WORLD_RETRY_MS }),
    ).toBeNull();
    await store.set(WORLD_PULSE_KEY, { pulse: "junk", attemptedAt: "x" });
    expect(await readStoredPulse(store)).toBeNull();
  });

  it("only treats the current hour's pulse as live", () => {
    expect(currentPulse(pulseFor(HOUR), NOW)).toEqual(pulseFor(HOUR));
    expect(currentPulse(pulseFor(HOUR - 1), NOW)).toBeNull();
    expect(currentPulse(null, NOW)).toBeNull();
  });
});

describe("skyView (side panel)", () => {
  it("names the biome's phase, when it changes and its weather", () => {
    const pulse = pulseFor(HOUR);
    for (const biome of WORLD_BIOMES) {
      const view = skyView(biome, NOW, pulse);
      const phase = phaseAtHour(biome, HOUR);
      expect(view.phase).toBe(phase);
      expect(view.phaseIcon).toBe(PHASE_ART[phase]);
      expect(view.title).toMatch(/^(Dawn|Day|Dusk|Night) in the [A-Z]/);
      expect(view.nextNote).toMatch(/ in \d+ (min|h)/);
      const weather = weatherAt(pulse, biome);
      expect(view.weather).toMatchObject({
        id: weather.id,
        name: weather.name,
        icon: WEATHER_ART[weather.icon],
        signature: weather.signature,
      });
    }
  });

  it("counts down to the next phase", () => {
    // Swamp at hour index HOUR: find an hour where night is next.
    let hour = HOUR;
    while (!(phaseAtHour("swamp", hour) === "dusk")) hour += 1;
    const view = skyView("swamp", hour * HOUR_MS + 37 * 60_000, null);
    expect(view.title).toBe("Dusk in the Swamp");
    expect(view.nextNote).toBe("Night falls in 23 min");
    while (!(phaseAtHour("swamp", hour) === "night" && phaseAtHour("swamp", hour + 1) === "night"))
      hour += 1;
    expect(skyView("swamp", hour * HOUR_MS, null).nextNote).toBe("Dawn in 2 h");
  });

  it("shows the phase without weather until this hour's pulse is known", () => {
    expect(skyView("reef", NOW, null).weather).toBeNull();
    expect(skyView("reef", NOW, pulseFor(HOUR - 1)).weather).toBeNull();
  });

  it("describes a signature weather", () => {
    // Search pulses until the highlands get Aurora.
    for (let tag = 0; tag < 5000; tag++) {
      const pulse = pulseFor(HOUR, tag);
      if (weatherAt(pulse, "highlands").id === "aurora") {
        const view = skyView("highlands", NOW, pulse);
        expect(view.weather?.signature).toBe(true);
        expect(view.weather?.description).toMatch(/rare/i);
        return;
      }
    }
    throw new Error("no Aurora found");
  });
});

describe("real-world event banner (E1, ADR-0122)", () => {
  it("shows an upcoming eclipse days ahead without a pulse", () => {
    const soon = Date.UTC(2027, 1, 5, 12);
    const banner = eventBannerFor(soon, null);
    expect(banner).toMatchObject({ state: "upcoming", title: "Eclipse", countdown: "27 h" });
    expect(banner?.text).toContain("Eclipse in 27 h");
    expect(banner?.ambient).toBe("eclipse");
  });

  it("shows an active eclipse and the Eclipse weather in the site card", () => {
    const now = Date.UTC(2027, 1, 6, 16);
    const hour = worldHour(now);
    const pulse = pulseFor(hour);
    const eclipse = {
      id: "solar-2027-02-06",
      kind: "real" as const,
      category: "eclipse" as const,
      source: "sky" as const,
      startsAt: Date.UTC(2027, 1, 6, 15),
      endsAt: Date.UTC(2027, 1, 6, 18),
      biome: null,
      intensity: 3,
      effect: {
        weather: "eclipse",
        titanbornOdds: 0.05,
        ambient: "eclipse" as const,
        tag: "eclipse",
      },
      copyKey: "eclipse",
    };
    pulse.state.events = [eclipse];
    const banner = eventBannerFor(now, pulse);
    expect(banner).toMatchObject({ state: "active", title: "Eclipse", countdown: "2 h" });
    const view = skyView("highlands", now, pulse);
    expect(view.weather).toMatchObject({
      id: "eclipse",
      name: "Eclipse",
      icon: WEATHER_ART.haze,
      signature: true,
    });
    expect(eventBanner(now, pulse)?.text).toContain("Ends in 2 h.");
  });

  it("shows a fetched Aurora event from the current pulse and exposes the ambient hook", () => {
    const now = Date.UTC(2027, 2, 15, 12, 30);
    const hour = worldHour(now);
    const pulse = pulseFor(hour);
    pulse.state.events = [
      {
        id: "noaa-kp-505",
        kind: "real",
        category: "aurora",
        source: "noaa-swpc",
        startsAt: Date.UTC(2027, 2, 15, 12),
        endsAt: Date.UTC(2027, 2, 15, 15),
        biome: "highlands",
        intensity: 1,
        effect: { weather: { highlands: "aurora" }, ambient: "aurora", tag: "aurora" },
        copyKey: "aurora",
      },
    ];
    const banner = eventBannerFor(now, pulse);
    expect(banner).toMatchObject({ id: "noaa-kp-505", title: "Aurora", state: "active" });
    expect(banner?.ambient).toBe("aurora");
    // A stale pulse from another hour is ignored; the bundled calendar still shows upcoming events.
    expect(eventBannerFor(now, pulseFor(hour - 1))?.id).not.toBe("noaa-kp-505");
  });

  it("credits IMO and NOAA in the About panel text", () => {
    expect(EVENT_CREDITS).toContain("Source: IMO – imo.net");
    expect(EVENT_CREDITS).toContain("NOAA SWPC");
    expect(EVENT_CREDITS).toContain("not endorsed by NOAA");
  });
});

describe("Hub sky", () => {
  it("gives each continent its phase and weather, exactly two at night", () => {
    const skies = continentSkies(NOW, pulseFor(HOUR));
    expect(skies.map((s) => s.biome)).toEqual([...WORLD_BIOMES]);
    expect(skies.filter((s) => s.phase === "night")).toHaveLength(2);
    for (const sky of skies) {
      expect(sky.weather).not.toBeNull();
      expect(sky.weatherIcon).not.toBeNull();
      expect(skyLegendLine(sky)).toBe(`${sky.name} · ${sky.phaseName} · ${sky.weather?.name}`);
    }
    const offline = continentSkies(NOW, null);
    expect(offline.every((s) => s.weather === null)).toBe(true);
    expect(skyLegendLine(offline[0] as (typeof offline)[number])).toBe(
      `Swamp · ${offline[0]?.phaseName}`,
    );
  });

  it("places glyphs on their own continent's land", () => {
    const world = generateWorld(WORLD_SEED);
    for (const sky of continentSkies(NOW, null)) {
      const code = world.biome[sky.glyphY * world.width + sky.glyphX];
      expect(code === NO_BIOME ? null : WORLD_BIOMES[code as number]).toBe(sky.biome);
    }
  });

  it("tints night continents darkest and leaves day and open sea clear", () => {
    const world = generateWorld(WORLD_SEED);
    const phases = phasesAt(NOW);
    const data = skyPixels(world, phases);
    const alphaByBiome = new Map<string, Set<number>>();
    for (let i = 0; i < world.width * world.height; i++) {
      const code = world.biome[i] ?? NO_BIOME;
      const alpha = data[i * 4 + 3] ?? 0;
      if (code === NO_BIOME) {
        expect(alpha).toBe(0);
        continue;
      }
      const biome = WORLD_BIOMES[code] as string;
      if (!alphaByBiome.has(biome)) alphaByBiome.set(biome, new Set());
      alphaByBiome.get(biome)?.add(alpha);
    }
    for (const biome of WORLD_BIOMES) {
      expect([...(alphaByBiome.get(biome) ?? [])]).toEqual([PHASE_TINT[phases[biome]][3]]);
    }
    expect(PHASE_TINT.day[3]).toBe(0);
    for (const phase of PHASE_IDS) {
      if (phase !== "night") {
        expect(PHASE_TINT.night[3]).toBeGreaterThan(PHASE_TINT[phase][3]);
      }
    }
  });
});

describe("forecast ribbon (ADR-0220)", () => {
  it("gives every continent now plus the next two weather blocks", () => {
    const view = forecastRibbon(NOW, pulseFor(HOUR));
    expect(view.map((v) => v.biome)).toEqual([...WORLD_BIOMES]);
    for (const entry of view) {
      expect(entry.now).not.toBeNull();
      expect(entry.next).toHaveLength(2);
      expect(entry.next[0]?.when).toBe("in 3 h");
      expect(entry.next[1]?.when).toBe("in 6 h");
      expect(entry.next[0]?.weather.icon.length).toBeGreaterThan(0);
      expect(forecastLine(entry)).toContain(entry.now!.name);
    }
  });

  it("says so in plain words when the pulse is not known", () => {
    const view = forecastRibbon(NOW, null);
    for (const entry of view) {
      expect(entry.now).toBeNull();
      expect(entry.next).toEqual([]);
      expect(forecastLine(entry)).toBe(
        `${entry.name}: weather shows once this hour's update arrives.`,
      );
    }
    expect(forecastRibbon(NOW, pulseFor(HOUR - 3))[0]?.now).toBeNull();
  });

  it("counts down to the next block and keeps the same weather through the block", () => {
    const start = forecastRibbon(NOW, pulseFor(HOUR));
    const lastHour = forecastRibbon(NOW + 2 * HOUR_MS, { ...pulseFor(HOUR), hour: HOUR + 2 });
    expect(lastHour[0]?.next[0]?.when).toBe("in 1 h");
    expect(lastHour[0]?.next[1]?.when).toBe("in 4 h");
    expect(start[0]?.next.map((b) => b.weather.id)).toEqual(
      lastHour[0]?.next.map((b) => b.weather.id),
    );
  });
});
