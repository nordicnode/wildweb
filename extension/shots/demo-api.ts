// Local demo server for signed-in side-panel shots (ADR-0053). The shots build
// points VITE_API_URL at DEMO_API_URL (a reserved .invalid host that can never
// resolve); Playwright answers every request to it from these fixtures, so the
// real panel code renders a real signed-in player and nothing reaches the
// network. Pure data: no DOM, no Playwright, unit-tested in
// extension/test/shots-demo-api.test.ts.
import { randomGenome } from "../../shared/src/creature-genome.ts";
import { biomeTitleProgress, whereToFindText } from "../../shared/src/dex-hints.ts";
import { generateQuests, questDay, questWeek } from "../../shared/src/quests.ts";
import { SPECIES_IDS } from "../../shared/src/species.ts";
import { traderGoods, traderPrice } from "../../shared/src/trader.ts";

export const DEMO_API_URL = "https://api.wildweb-demo.invalid";
export const DEMO_SUPABASE_URL = "https://auth.wildweb-demo.invalid";
const PLAYER = "demo-player";

export interface DemoResponse {
  status: number;
  body: unknown;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function demoMe(now: number): unknown {
  const hour = 3_600_000;
  const day = 24 * hour;
  const base = {
    ownerId: PLAYER,
    careDay: null,
    koUntil: null,
    koTends: 0,
    lastTendedAt: null,
    bredAt: null,
    blighted: false,
    cleansed: false,
    blightCareDays: 0,
  };
  const creature = (
    id: string,
    speciesId: string,
    seed: string,
    extra: Record<string, unknown> = {},
  ) => ({
    ...base,
    id,
    speciesId,
    stats: { vigor: 14, bite: 11, guard: 9, wits: 12 },
    care: 3,
    status: "home",
    createdAt: iso(now - 9 * day),
    genome: randomGenome(seed),
    genes: "3a7c19e",
    temperament: "fierce",
    xp: 420,
    tp: { bite: 2, wits: 1 },
    tpUnspent: 1,
    ...extra,
  });
  return {
    userId: PLAYER,
    profile: {
      id: PLAYER,
      displayName: "Mikey",
      tribeId: "mossborn",
      tribePickedAt: iso(now - 10 * day),
      energy: 6,
      energyUpdatedAt: iso(now - 20 * 60_000),
      hatchedAt: iso(now - 10 * day),
      createdAt: iso(now - 10 * day),
      smallestTribeBonus: false,
      shells: 340,
      title: null,
    },
    creatures: [
      creature("c-starter", "bognewt", "shots:0", {
        care: 5,
        xp: 1280,
        cleansed: true,
        blightCareDays: 7,
        heldItem: "berry-pouch",
      }),
      creature("c-moth", "glowmoth", "shots:3", {
        blighted: true,
        blightCareDays: 3,
        careDay: iso(now - 2 * hour).slice(0, 10),
      }),
      creature("c-ibex", "highland-ibex", "shots:7", { cleansed: true, blightCareDays: 7 }),
      creature("c-puffer", "reef-puffer", "shots:9", {
        status: "ko",
        koUntil: iso(now + 38 * 60_000),
        koRemainingMs: 38 * 60_000,
      }),
    ],
    eggs: [
      { id: "e-ready", speciesId: "canopy-howler", hatchAt: iso(now - hour), bred: false },
      { id: "e-bred", speciesId: "bognewt", hatchAt: iso(now + 14 * hour), bred: true },
    ],
  };
}

export function demoQuests(now: number): unknown {
  const day = questDay(now);
  const week = questWeek(day);
  const progress = [1, 0.5, 0];
  const view = (period: "daily" | "weekly", index: number) =>
    generateQuests({ period, seed: "shots", playerId: PLAYER, periodIndex: index }).map(
      (quest, i) => {
        const done = Math.round(quest.goal * (progress[i] ?? 0));
        return {
          ...quest,
          progress: done,
          complete: done >= quest.goal,
          claimed: false,
        };
      },
    );
  return {
    day,
    week,
    now,
    resetsAt: now + 6 * 3_600_000,
    weekResetsAt: now + 3 * 24 * 3_600_000,
    daily: view("daily", day),
    weekly: view("weekly", week),
    rerolledSlot: null,
    rerollAvailable: true,
    shells: 340,
    streak: { current: 4, best: 9, doneToday: false, toBonus: 3, lastDay: day - 1 },
    rules: { streakDays: 7, streakBonusShells: 150, streakBonusXp: 150 },
  };
}

export function demoActivity(now: number): unknown {
  return {
    events: [
      {
        id: 5,
        kind: "den_taken",
        tribe: "emberclaw",
        data: { biome: "swamp" },
        createdAt: now - 40 * 60_000,
      },
      {
        id: 4,
        kind: "den_held",
        tribe: "tidewalkers",
        data: { biome: "reef" },
        createdAt: now - 3 * 3_600_000,
      },
      {
        id: 3,
        kind: "den_yield",
        tribe: "mossborn",
        data: { biome: "jungle", shells: 3, material: "vine", materialCount: 1 },
        createdAt: now - 9 * 3_600_000,
      },
      {
        id: 2,
        kind: "heart_broken",
        tribe: null,
        data: { biome: "caverns" },
        createdAt: now - 20 * 3_600_000,
      },
      {
        id: 1,
        kind: "control_changed",
        tribe: "mossborn",
        data: { biome: "highlands" },
        createdAt: now - 26 * 3_600_000,
      },
    ],
  };
}

export function demoDex(now = Date.UTC(2027, 0, 1, 12)): unknown {
  const hour = Math.floor(now / 3_600_000);
  const seed = "0123456789abcdef0123456789abcdef";
  const pulse = {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  } as Parameters<typeof whereToFindText>[1];
  const species = SPECIES_IDS.map((speciesId, i) => ({
    speciesId,
    seen: i < 5,
    caught: i < 4,
    timesSeen: 6 - i,
    timesCaught: i < 4 ? 3 - (i % 3) : 0,
    owned: i < 4 ? 1 : 0,
    variant: i === 0,
    night: i < 2,
    weathers: i === 0 ? ["mist", "drizzle"] : [],
    bred: i === 1,
    where: whereToFindText(speciesId, pulse),
  }));
  const caught = species.filter((entry) => entry.caught).map((entry) => entry.speciesId);
  return {
    species,
    seen: 5,
    caught: 4,
    total: species.length,
    titles: biomeTitleProgress(caught),
  };
}

/** The fixture for one API request, or a 404 the panel treats as "not available". */

/** Owned held items for the demo player (ADR-0150). */
export function demoInventory(): unknown {
  return {
    items: [
      {
        id: "storm-totem",
        name: "Storm Totem",
        description: "Storm techniques deal 15% more damage.",
        quantity: 1,
      },
      {
        id: "berry-pouch",
        name: "Berry Pouch",
        description: "At below half HP, heals 25% of max HP once per battle.",
        quantity: 1,
      },
    ],
    starterItemId: "berry-pouch",
  };
}

/** The Trader's goods priced for the demo player (ADR-0151). */
export function demoTrader(atBazaar: boolean): unknown {
  return {
    shells: 340,
    atBazaar,
    discountBp: atBazaar ? 1000 : 0,
    tonicTp: 4,
    warmthHours: 6,
    renameMaxLength: 20,
    goods: traderGoods().map((good) => ({
      sku: good.sku,
      kind: good.kind,
      group: good.group,
      name: good.name,
      description: good.description,
      price: traderPrice(good, atBazaar),
      basePrice: good.price,
      ...(good.itemId !== undefined ? { itemId: good.itemId } : {}),
      ...(good.title !== undefined ? { title: good.title } : {}),
    })),
  };
}

/** The fixture for one API request, or a 404 the panel treats as "not available". */
export function demoResponse(method: string, url: string, now: number): DemoResponse {
  const parsed = new URL(url);
  const { pathname } = parsed;
  if (method === "GET" && pathname === "/me") return { status: 200, body: demoMe(now) };
  if (method === "GET" && pathname === "/quests") return { status: 200, body: demoQuests(now) };
  if (method === "GET" && pathname === "/activity") return { status: 200, body: demoActivity(now) };
  if (method === "GET" && pathname === "/me/dex") {
    return { status: 200, body: demoDex(now) };
  }
  if (method === "GET" && pathname === "/inventory") {
    return { status: 200, body: demoInventory() };
  }
  if (method === "GET" && pathname === "/trader") {
    return { status: 200, body: demoTrader(parsed.searchParams.has("at")) };
  }
  return { status: 404, body: { error: "not_found", message: "Not in the demo" } };
}
