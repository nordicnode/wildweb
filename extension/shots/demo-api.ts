// Local demo server for signed-in side-panel shots (ADR-0053). The shots build
// points VITE_API_URL at DEMO_API_URL (a reserved .invalid host that can never
// resolve); Playwright answers every request to it from these fixtures, so the
// real panel code renders a real signed-in player and nothing reaches the
// network. Pure data: no DOM, no Playwright, unit-tested in
// extension/test/shots-demo-api.test.ts.
import { knownFor, parseLoadout } from "../../shared/src/battle/v2/loadout.ts";
import { clanGoalView, clanWarbandGoalView } from "../../shared/src/clans.ts";
import { founderGenome } from "../../shared/src/creature-genome.ts";
import { DEX_SPECIES_IDS } from "../../shared/src/creature-species.ts";
import { levelForXp } from "../../shared/src/creature-stats.ts";
import {
  biomeTitleProgress,
  seenNotCaughtHint,
  whereToFindText,
} from "../../shared/src/dex-hints.ts";
import { evolutionBranches, findEvolutionBranch } from "../../shared/src/evolution.ts";
import {
  closeTileOfCell,
  denCell,
  MAP_CELL_COUNT,
  MAP_CLOSE_COLS,
  MAP_CLOSE_ROWS,
  MAP_CLOSE_TILE_COUNT,
  MAP_TOP_DENS,
  mapKeyPrefix,
  settlementClassFor,
} from "../../shared/src/map-scale.ts";
import { generateQuests, questDay, questWeek } from "../../shared/src/quests.ts";
import { traderGoods, traderPrice } from "../../shared/src/trader.ts";
import type { BiomeId } from "../../shared/src/types.ts";
import { villageWeek } from "../../shared/src/village-favour.ts";
import { weatherBlock } from "../../shared/src/world/weather.ts";
import { hashString, WORLD_BIOMES } from "../../shared/src/worldmap.ts";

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

/** Creatures evolved through the demo /evolve, remembered for later /me. */
const demoEvolved = new Map<string, string>();

export function resetDemoEvolved(): void {
  demoEvolved.clear();
}

/**
 * First-run walk (O8): signup -> tribe -> hatch -> home, one stage per
 * action, so the shots harness can play a brand-new player end to end
 * against the real panel. Reset before each walk.
 */
let demoFirstRunStage: "signup" | "tribe" | "hatch" | "home" = "signup";
let demoFirstRunTribe = "tidewalkers";

export function resetDemoFirstRun(): void {
  demoFirstRunStage = "signup";
  demoFirstRunTribe = "tidewalkers";
}

const DEMO_TRIBE_NUDGE = {
  smallestTribe: "tidewalkers",
  counts: { mossborn: 40, emberclaw: 25, tidewalkers: 9 },
  standings: [
    { tribe: "mossborn", underdog: false },
    { tribe: "emberclaw", underdog: false },
    { tribe: "tidewalkers", underdog: true },
  ],
};

function demoFirstRunProfile(now: number): Record<string, unknown> {
  const me = demoMe(now) as { profile: Record<string, unknown> };
  return {
    ...me.profile,
    displayName: "New player",
    tribeId: demoFirstRunStage === "tribe" ? null : demoFirstRunTribe,
    tribePickedAt: demoFirstRunStage === "tribe" ? null : iso(now),
    hatchedAt: demoFirstRunStage === "home" ? iso(now) : null,
    createdAt: iso(now),
    energy: 12,
    energyUpdatedAt: iso(now),
    shells: 0,
    renown: 0,
    prestige: 0,
    materials: {},
  };
}

function demoFirstRunMe(now: number): unknown {
  if (demoFirstRunStage === "signup") {
    return {
      userId: PLAYER,
      profile: null,
      firstWildReady: false,
      creatures: [],
      eggs: [],
      scrolls: [],
      clan: null,
      clanCooldownUntil: null,
      guardedDens: [],
      inventory: [],
    };
  }
  const me = demoMe(now) as { creatures: Array<Record<string, unknown>> };
  const starter = {
    ...me.creatures[0],
    bond: 0,
    bondTier: 0,
    nickname: null,
    xp: 0,
    tp: {},
    tpUnspent: 0,
  };
  return {
    userId: PLAYER,
    profile: demoFirstRunProfile(now),
    firstWildReady: demoFirstRunStage === "home",
    creatures: demoFirstRunStage === "home" ? [starter] : [],
    eggs: [],
    scrolls: [],
    clan: null,
    clanCooldownUntil: null,
    guardedDens: [],
    inventory: [],
    ...(demoFirstRunStage === "tribe" ? { tribeNudge: DEMO_TRIBE_NUDGE } : {}),
  };
}

function demoFirstRunResponse(
  method: string,
  pathname: string,
  now: number,
  body: unknown,
): DemoResponse | null {
  if (method === "GET" && pathname === "/me") {
    return { status: 200, body: demoFirstRunMe(now) };
  }
  if (method === "POST" && pathname === "/auth/complete-signup") {
    const token = (body as { turnstileToken?: unknown } | null)?.turnstileToken;
    if (typeof token !== "string" || token.length === 0) {
      return { status: 400, body: { error: "turnstile_failed", message: "No token" } };
    }
    demoFirstRunStage = "tribe";
    return { status: 200, body: { profile: demoFirstRunProfile(now) } };
  }
  if (method === "POST" && pathname === "/me/tribe") {
    const tribeId = (body as { tribeId?: unknown } | null)?.tribeId;
    if (typeof tribeId === "string") demoFirstRunTribe = tribeId;
    demoFirstRunStage = "hatch";
    return {
      status: 200,
      body: { profile: demoFirstRunProfile(now), nudge: DEMO_TRIBE_NUDGE },
    };
  }
  if (method === "POST" && pathname === "/me/hatch") {
    demoFirstRunStage = "home";
    const me = demoFirstRunMe(now) as { creatures: unknown[] };
    return { status: 201, body: { creature: me.creatures[0] } };
  }
  return null;
}

export function demoMe(now: number, options: { branchLooks?: boolean | undefined } = {}): unknown {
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
  const creature = (id: string, speciesId: string, extra: Record<string, unknown> = {}) => ({
    ...base,
    id,
    speciesId,
    stats: { vigor: 14, bite: 11, guard: 9, wits: 12 },
    care: 3,
    status: "home",
    createdAt: iso(now - 9 * day),
    // A genome of this species (genome.body === speciesId, as the server
    // guarantees): a random genome drew a serpent for the Highland Ibex and
    // every screenshot paired the wrong art with the name (PR #304 review).
    genome: founderGenome(speciesId),
    genes: "3a7c19e",
    temperament: "fierce",
    xp: 420,
    tp: { bite: 2, wits: 1 },
    tpUnspent: 1,
    ...extra,
    ...(demoEvolved.has(id) ? { stage: 1, evolution: demoEvolved.get(id) } : {}),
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
      renown: 42,
      prestige: 1,
      title: null,
      materials: { peat: 4, vine: 2, coral: 1, silk: 3, blightshard: 1 },
    },
    titles: ["Season 1 Explorer", "Season 1 Victor"],
    guardedDens: [
      { domain: "demo-den-1", biome: "swamp", ownerTribe: "mossborn", tier: 2 },
      { domain: "demo-den-2", biome: "jungle", ownerTribe: "mossborn", tier: 1 },
    ],
    creatures: [
      creature("c-starter", "bognewt", {
        bond: 34,
        bondTier: 2,
        nickname: "Pip",
        care: 5,
        xp: 1280,
        cleansed: true,
        blightCareDays: 7,
        heldItem: "berry-pouch",
      }),
      creature("c-moth", "glowmoth", {
        bond: 8,
        bondTier: 0,
        nickname: null,
        blighted: true,
        blightCareDays: 3,
        careDay: iso(now - 2 * hour).slice(0, 10),
      }),
      creature("c-ibex", "highland-ibex", {
        bond: 67,
        bondTier: 3,
        nickname: null,
        cleansed: true,
        blightCareDays: 7,
        // Evolution-ready (task #33): level 24+, bond 60+, holding the item
        // its item branch asks for, so the picker shows a ready path.
        xp: 7000,
        heldItem:
          evolutionBranches("highland-ibex").find((branch) => branch.kind === "item")?.value ??
          null,
        stage: 0,
        evolution: null,
      }),
      // Branch-look copies for the evolve shots (PR #304 review): the same
      // ibex already evolved down its weather, phase and biome paths, so all
      // four stage-1 looks can be shot beside the item path the flow walks.
      ...(options.branchLooks
        ? evolutionBranches("highland-ibex")
            .filter((branch) => branch.kind !== "item")
            .map((branch) =>
              creature(`c-ibex-${branch.kind}`, "highland-ibex", {
                bond: 67,
                bondTier: 3,
                nickname: null,
                xp: 7000,
                stage: 1,
                evolution: branch.key,
              }),
            )
        : []),
      creature("c-puffer", "reef-puffer", {
        bond: 90,
        bondTier: 4,
        nickname: "Bubbles",
        status: "ko",
        koUntil: iso(now + 38 * 60_000),
        koRemainingMs: 38 * 60_000,
      }),
    ],
    eggs: [
      { id: "e-ready", speciesId: "canopy-howler", hatchAt: iso(now - hour), bred: false },
      { id: "e-bred", speciesId: "bognewt", hatchAt: iso(now + 14 * hour), bred: true },
    ],
    clan: {
      id: "demo-clan",
      tribeId: "mossborn",
      name: "Bog Lanterns",
      bannerSeed: "demo-clan",
      createdAt: iso(now - 9 * day),
      memberCount: 12,
      activeMembers: 9,
      bracket: "small",
      rank: "member",
      warband: 2,
      joinedAt: iso(now - 8 * day),
      weekPoints: 34,
      totalPoints: 210,
      goal: clanGoalView({
        week: questWeek(questDay(now)),
        progress: 86,
        activeMembers: 9,
        claimedTiers: [1],
      }),
      warbandGoal: clanWarbandGoalView({
        week: questWeek(questDay(now)),
        warband: 2,
        progress: 3,
        activeMembers: 4,
      }),
    },
    clanCooldownUntil: null,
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

/** The shared Chronicle (ADR-0185): plain server lines, newest first, paged by id. */
export function demoChronicle(now: number, before?: number): unknown {
  const hour = 3_600_000;
  const entries = [
    {
      id: 6,
      kind: "herd",
      text: "A herd of Glowmoth arrived in the Caverns.",
      biome: "caverns",
      tribe: null,
      createdAt: now - 2 * hour,
    },
    {
      id: 5,
      kind: "heart_broken",
      text: "A Blight Heart in the Caverns broke.",
      biome: "caverns",
      tribe: null,
      createdAt: now - 20 * hour,
    },
    {
      id: 4,
      kind: "den_flip",
      text: "The Emberclaw took a den in the Swamp.",
      biome: "swamp",
      tribe: "emberclaw",
      createdAt: now - 30 * hour,
    },
    {
      id: 3,
      kind: "region_named",
      text: "The Caverns heartland was named the Glowdeep.",
      biome: "caverns",
      tribe: null,
      createdAt: now - 3 * 24 * hour,
    },
  ];
  const page = before === undefined ? entries.slice(0, 3) : entries.filter((e) => e.id < before);
  return { entries: page, nextBefore: before === undefined ? 4 : null };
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
  // All 50 kinds, as the server lists them: the four founders the demo team
  // came from, a mid-game spread of other catches, and a few only seen.
  const caughtAt = (i: number) => i < 4 || (i >= 6 && i % 4 === 2 && i < 40);
  const seenAt = (i: number) => caughtAt(i) || i === 4 || (i >= 6 && i % 7 === 3);
  const species = DEX_SPECIES_IDS.map((speciesId, i) => ({
    speciesId,
    seen: seenAt(i),
    caught: caughtAt(i),
    timesSeen: seenAt(i) ? 6 - (i % 5) : 0,
    timesCaught: caughtAt(i) ? 3 - (i % 3) : 0,
    owned: i < 4 ? 1 : 0,
    variant: i === 0 || i === 10,
    night: i < 2 || i === 14,
    weathers: i === 0 ? ["mist", "drizzle"] : [],
    bred: i === 1,
    where: whereToFindText(speciesId, pulse),
    hint: seenAt(i) && !caughtAt(i) ? seenNotCaughtHint(speciesId, pulse) : "",
  }));
  const caught = species.filter((entry) => entry.caught).map((entry) => entry.speciesId);
  return {
    species,
    seen: species.filter((entry) => entry.seen).length,
    caught: caught.length,
    total: species.length,
    titles: biomeTitleProgress(caught),
  };
}

/**
 * A stored den battle (ADR-0105) as a v2 log, 3v3, for the den card's animated
 * replay (ADR-0069): hits, a crit, a status, a miss, a poison tick and KOs.
 */
export function demoDenBattle(denKey: string, now: number): unknown {
  const c = (id: string, side: string, speciesId: string, maxHp: number) => ({
    id,
    side,
    speciesId,
    level: 12,
    types: [],
    maxHp,
    maxStamina: 30,
    techniques: ["t"],
  });
  return {
    denKey,
    winner: "attacker",
    flipped: true,
    attackerTribe: "tidewalkers",
    defenderTribe: "mossborn",
    createdAt: new Date(now - 3_600_000).toISOString(),
    log: {
      v: 2,
      winner: "attacker",
      turns: 4,
      combatants: [
        c("a1", "attacker", "bognewt", 64),
        c("a2", "attacker", "mire-toad", 58),
        c("a3", "attacker", "reed-heron", 52),
        c("d1", "defender", "glowmoth", 50),
        c("d2", "defender", "mossback-turtle", 70),
        c("d3", "defender", "fen-dragonfly", 44),
      ],
      events: [
        [0, "terrain", "mirefield", 0],
        [1, "round"],
        [1, "hit", 0, 3, 0, 18, 32, 1],
        [1, "status", 3, "poisoned", 3, 32],
        [1, "hit", 4, 0, 0, 14, 50, 0],
        [1, "miss", 5, 1, 0],
        [2, "round"],
        [2, "tick", 3, "poisoned", -6, 26],
        [2, "hit", 1, 4, 0, 31, 39, 2],
        [2, "hit", 3, 2, 0, 12, 40, 0],
        [3, "round"],
        [3, "hit", 0, 3, 0, 26, 0, 0],
        [3, "ko", 3],
        [3, "hit", 2, 5, 0, 44, 0, 2],
        [3, "ko", 5],
        [4, "round"],
        [4, "hit", 1, 4, 0, 39, 0, 0],
        [4, "ko", 4],
        [4, "end", "attacker"],
      ],
    },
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

/**
 * The veteran's map files (#247): 900 seeded wild dens (150 per biome, fake
 * `wilds:` keys only) aggregated into the same /map/v1/* wire files the Worker
 * serves, so the Hub legend, held count and territory agree with the Tribe
 * tab's 43/36/21 control shares instead of reading 0% / "No dens claimed yet".
 * Tribe quotas per biome sum to 387/324/189 dens (43/36/21 of 900); dens in a
 * cell share a tribe where the quota allows, so territory forms in patches.
 */
const DEMO_MAP_VER = 1;
const DEMO_TRIBE_QUOTA: Record<BiomeId, [number, number, number]> = {
  swamp: [96, 33, 21],
  bazaar: [57, 72, 21],
  caverns: [42, 57, 51],
  reef: [39, 60, 51],
  jungle: [90, 36, 24],
  highlands: [63, 66, 21],
};

interface DemoDen {
  key: string;
  biome: BiomeId;
  tribe: 0 | 1 | 2;
  tier: number;
  cell: number;
}

let demoDensCache: DemoDen[] | null = null;

function demoDens(): DemoDen[] {
  if (demoDensCache) return demoDensCache;
  const dens: DemoDen[] = [];
  for (const biome of WORLD_BIOMES) {
    const seeded: Array<Omit<DemoDen, "tribe">> = [];
    for (let i = 0; i < 150; i++) {
      const hex = Array.from({ length: 8 }, (_, k) =>
        hashString(`demo:${biome}:${i}:${k}`).toString(16).padStart(8, "0"),
      ).join("");
      const key = `wilds:${biome}:${hex}`;
      const cell = denCell(key, biome);
      if (cell === null) continue;
      const t = hashString(`demo-tier:${biome}:${i}`) % 10;
      seeded.push({ key, biome, tier: t < 3 ? 0 : t < 6 ? 1 : t < 9 ? 2 : 3, cell });
    }
    // Dens in the same cell sort together, so a tribe quota fills whole cells
    // first and the map shows territory, not confetti.
    seeded.sort(
      (a, b) =>
        hashString(`demo-cell:${a.cell}`) - hashString(`demo-cell:${b.cell}`) ||
        a.cell - b.cell ||
        a.key.localeCompare(b.key),
    );
    const quota = DEMO_TRIBE_QUOTA[biome];
    seeded.forEach((den, i) => {
      const tribe = (i < quota[0] ? 0 : i < quota[0] + quota[1] ? 1 : 2) as 0 | 1 | 2;
      dens.push({ ...den, tribe });
    });
  }
  demoDensCache = dens;
  return dens;
}

function demoCells(): Map<number, DemoDen[]> {
  const cells = new Map<number, DemoDen[]>();
  for (const den of demoDens()) {
    const list = cells.get(den.cell) ?? [];
    list.push(den);
    cells.set(den.cell, list);
  }
  return cells;
}

function demoCellHead(cell: number, dens: readonly DemoDen[]): unknown[] {
  const counts = [0, 0, 0];
  for (const den of dens) counts[den.tribe] = (counts[den.tribe] ?? 0) + 1;
  return [
    cell,
    dens.length,
    counts[0],
    counts[1],
    counts[2],
    null,
    0,
    settlementClassFor(dens.length),
    0,
  ];
}

/** GET /map/v1/world for the veteran (empty for a brand-new player). */
export function demoMapWorld(empty = false): unknown {
  const tv = Array.from({ length: MAP_CLOSE_TILE_COUNT }, () => 0);
  if (empty) return { v: 1, clans: [], c: [], tv };
  const c: unknown[] = [];
  for (const [cell, dens] of [...demoCells().entries()].sort((a, b) => a[0] - b[0])) {
    c.push(demoCellHead(cell, dens));
    tv[closeTileOfCell(cell).index] = DEMO_MAP_VER;
  }
  return { v: 1, clans: [], c, tv };
}

/** GET /map/v1/owners: curated dens on reserved .invalid hosts only. */
export function demoMapOwners(empty = false): unknown {
  if (empty) return { v: 1, d: [] };
  return {
    v: 1,
    d: [
      ["demo-harbour.invalid", 0, 2],
      ["demo-market.invalid", 1, 3],
      ["demo-reef.invalid", 2, 1],
      ["demo-jungle.invalid", 0, 1],
      ["demo-cavern.invalid", 2, 2],
      ["demo-highland.invalid", 1, 1],
    ],
  };
}

function demoDenWire(den: DemoDen): unknown[] {
  return [den.key, den.tribe, den.tier, null, 0];
}

/** GET /map/v1/close/:tx/:ty/:ver, or null for the Worker's 404 cases. */
export function demoMapClose(tx: number, ty: number, ver: number): unknown | null {
  if (tx >= MAP_CLOSE_COLS || ty >= MAP_CLOSE_ROWS || ver !== DEMO_MAP_VER) return null;
  const c: unknown[] = [];
  for (const [cell, dens] of [...demoCells().entries()].sort((a, b) => a[0] - b[0])) {
    const tile = closeTileOfCell(cell);
    if (tile.tx !== tx || tile.ty !== ty) continue;
    const ranked = [...dens].sort((a, b) => b.tier - a.tier || a.key.localeCompare(b.key));
    c.push([
      ...demoCellHead(cell, dens),
      DEMO_MAP_VER,
      ranked.slice(0, MAP_TOP_DENS).map(demoDenWire),
      dens.map((den) => [mapKeyPrefix(den.key), den.tribe, den.tier]),
    ]);
  }
  if (c.length === 0) return null;
  return { v: 1, tx, ty, ver, clans: [], c };
}

/** GET /map/v1/village/:cell/0/:ver, or null for the Worker's 404 cases. */
export function demoMapVillage(cell: number, ward: number, ver: number): unknown | null {
  if (cell >= MAP_CELL_COUNT || ward !== 0 || ver !== DEMO_MAP_VER) return null;
  const dens = demoCells().get(cell);
  if (!dens || dens.length === 0) return null;
  const ranked = [...dens].sort((a, b) => b.tier - a.tier || a.key.localeCompare(b.key));
  return { v: 1, cell, ward, ver, total: dens.length, clans: [], d: ranked.map(demoDenWire) };
}

/** Weekly biome control (ADR-0160) for the Tribe tab. */
export function demoControl(): unknown {
  return {
    weekStart: "2026-12-28",
    tallied: true,
    total: 1200,
    biomes: [
      { biome: "swamp", tribe: "mossborn", score: 300, shareBp: 5200 },
      { biome: "bazaar", tribe: "emberclaw", score: 260, shareBp: 4800 },
      { biome: "caverns", tribe: "tidewalkers", score: 180, shareBp: 4100 },
      { biome: "reef", tribe: "tidewalkers", score: 150, shareBp: 6100 },
      { biome: "jungle", tribe: "mossborn", score: 120, shareBp: 3900 },
    ],
    tribes: [
      { tribe: "mossborn", score: 520, shareBp: 4300, underdog: false },
      { tribe: "emberclaw", score: 430, shareBp: 3600, underdog: false },
      { tribe: "tidewalkers", score: 250, shareBp: 2100, underdog: true },
    ],
  };
}

/** The season (ADR-0161) for the Tribe tab: clock, standings, archive. */
export function demoSeason(now: number): unknown {
  const day = 24 * 3_600_000;
  return {
    number: 2,
    startsAt: iso(now - 16 * day),
    endsAt: iso(now + 12 * day),
    phase: "open",
    renownDailyCap: 10,
    tribes: [
      { tribe: "mossborn", score: 520, shareBp: 4300 },
      { tribe: "emberclaw", score: 430, shareBp: 3600 },
      { tribe: "tidewalkers", score: 250, shareBp: 2100 },
    ],
    top: [{ name: "Mikey", renown: 42, tribe: "mossborn" }],
    archive: [
      {
        number: 1,
        winnerTribe: "emberclaw",
        tribes: [],
        endedAt: iso(now - 16 * day),
      },
    ],
  };
}

/** A brand-new player's answers: one starter and nothing gathered yet (empty states). */
function emptyResponse(pathname: string, now: number): DemoResponse | null {
  if (pathname === "/me") {
    const me = demoMe(now) as { profile: Record<string, unknown>; creatures: unknown[] };
    return {
      status: 200,
      body: {
        ...me,
        profile: { ...me.profile, shells: 0, materials: {} },
        titles: [],
        creatures: me.creatures.slice(0, 1),
        eggs: [],
        guardedDens: [],
        clan: null,
      },
    };
  }
  if (pathname === "/activity") return { status: 200, body: { events: [] } };
  if (pathname === "/chronicle") return { status: 200, body: { entries: [], nextBefore: null } };
  if (pathname === "/season") {
    const season = demoSeason(now) as Record<string, unknown>;
    return { status: 200, body: { ...season, tribes: [], top: [], archive: [] } };
  }
  if (pathname === "/quests") {
    return { status: 200, body: { ...(demoQuests(now) as Record<string, unknown>), shells: 0 } };
  }
  if (pathname === "/inventory")
    return { status: 200, body: { items: [], starterItemId: "berry-pouch" } };
  if (pathname === "/tribes/control") {
    return {
      status: 200,
      body: { weekStart: "2026-12-28", tallied: false, total: 0, biomes: [], tribes: [] },
    };
  }
  return null;
}

/** This week's tribe favour at the demo village (task #30, ADR-0546). */
export function demoVillageFavour(now: number): unknown {
  return { week: villageWeek(now), leader: "mossborn", leaderPoints: 34, total: 41 };
}

/** A finished den battle with its three plain-words lines (ADR-0172, ADR-0560). */
export function demoBattle(now: number): unknown {
  return {
    battleId: "demo-battle",
    denKey: "github.com",
    biome: "caverns",
    winner: "attacker",
    flipped: true,
    attackerTribe: "mossborn",
    defenderTribe: "tidewalkers",
    ownerTribe: "mossborn",
    strength: 140,
    flipCount: 2,
    knockedOut: ["g-1"],
    stayedHome: [],
    koUntil: null,
    cooldownUntil: null,
    log: {
      v: 1,
      winner: "attacker",
      rounds: 2,
      fighters: [
        { id: "c-starter", side: "attacker", speciesId: "bognewt", maxHp: 20 },
        { id: "g-1", side: "defender", speciesId: "glowmoth", maxHp: 18 },
      ],
      hits: [
        [1, 0, 1, 9, 9],
        [1, 1, 0, 4, 16],
        [2, 0, 1, 9, 0],
      ],
    },
    summary: [
      "Biggest hit: your Bognewt's Sludge Spit dealt 9 to their Glowmoth.",
      "Type edge: your Bognewt's Splash Jet landed ×2 for 9.",
      "Knockout: your Bognewt's Sludge Spit knocked out their Glowmoth.",
    ],
    energy: 5,
    energyUpdatedAt: iso(now),
    createdAt: iso(now),
    replayed: false,
  };
}

/** The fixture for one API request, or a 404 the panel treats as "not available". */
export function demoResponse(
  method: string,
  url: string,
  now: number,
  options: {
    empty?: boolean;
    actions?: boolean;
    branchLooks?: boolean;
    firstRun?: boolean;
    body?: unknown;
  } = {},
): DemoResponse {
  const parsed = new URL(url);
  const { pathname } = parsed;
  if (options.firstRun) {
    const firstRun = demoFirstRunResponse(method, pathname, now, options.body);
    if (firstRun) return firstRun;
  }
  if (options.actions && method === "POST" && pathname === "/forage") {
    return {
      status: 200,
      body: {
        outcome: "foraged",
        material: "crystal",
        name: "Glow Crystal",
        biome: "caverns",
        denKey: "github.com",
        count: 1,
        foragesToday: 3,
        dailyCap: 20,
      },
    };
  }
  if (options.actions && method === "POST" && pathname === "/challenge") {
    return { status: 200, body: demoBattle(now) };
  }
  if (options.actions && method === "GET" && pathname === "/dens/battle") {
    const battle = demoBattle(now) as Record<string, unknown>;
    return {
      status: 200,
      body: {
        denKey: battle.denKey,
        winner: battle.winner,
        flipped: battle.flipped,
        attackerTribe: battle.attackerTribe,
        defenderTribe: battle.defenderTribe,
        createdAt: battle.createdAt,
        log: battle.log,
        summary: battle.summary,
      },
    };
  }
  if (options.actions && method === "POST" && pathname === "/creatures/nickname") {
    const me = demoMe(now) as { creatures: unknown[] };
    return { status: 200, body: { creature: me.creatures[0] } };
  }
  if (options.actions && method === "POST" && pathname === "/creatures/loadout") {
    // Moves picker save (task #125): like the real route, only moves this
    // creature knows can be saved; anything else is refused.
    const body = (options.body ?? {}) as { creatureId?: string; loadout?: unknown };
    const me = demoMe(now) as { creatures: Array<Record<string, unknown>> };
    const creature = me.creatures.find((c) => c.id === body.creatureId);
    if (!creature) {
      return { status: 404, body: { error: "not_found", message: "No such creature." } };
    }
    const known = knownFor({
      speciesId: String(creature.speciesId),
      level: levelForXp(Number(creature.xp ?? 0)),
      genome: (creature.genome as never) ?? null,
      taught: Array.isArray(creature.taught) ? creature.taught : [],
    });
    const parsed = parseLoadout(body.loadout, known);
    if (!parsed.ok) {
      return {
        status: 400,
        body: { error: "invalid_loadout", message: "Pick moves this creature knows." },
      };
    }
    return { status: 200, body: { creature: { ...creature, loadout: parsed.loadout } } };
  }
  if (options.actions && method === "POST" && pathname === "/evolve") {
    // Task #33 demo: { creatureId, branch } only, like the real contract.
    const body = (options.body ?? {}) as { creatureId?: string; branch?: string };
    const me = demoMe(now) as { creatures: Array<Record<string, unknown>> };
    const creature = me.creatures.find((c) => c.id === body.creatureId) ?? me.creatures[0];
    const branch = findEvolutionBranch(creature?.speciesId as never, body.branch ?? "");
    if (!creature || !branch) {
      return { status: 400, body: { error: "invalid_branch", message: "No such form." } };
    }
    demoEvolved.set(String(creature.id), branch.key);
    return {
      status: 200,
      body: {
        outcome: "evolved",
        creature: { ...creature, stage: 1, evolution: branch.key },
        branch,
      },
    };
  }
  if (options.actions && method === "POST" && pathname === "/me/hatch") {
    const me = demoMe(now) as { creatures: Array<Record<string, unknown>> };
    return {
      status: 200,
      body: { creature: { ...me.creatures[0], bond: 0, bondTier: 0, nickname: null } },
    };
  }
  if (method === "POST" && pathname === "/village/favour") {
    return { status: 200, body: { favour: demoVillageFavour(now) } };
  }
  if (options.actions && method === "POST" && pathname === "/scout") {
    return {
      status: 200,
      body: {
        domain: "github.com",
        denKey: "github.com",
        biome: "caverns",
        ownerTribe: "tidewalkers",
        strength: 140,
        flipCount: 3,
        flippedAt: new Date(now - 2 * 86_400_000).toISOString(),
        guards: [
          {
            creatureId: "g-1",
            playerId: "p-2",
            playerName: "Ada",
            speciesId: "bognewt",
            postedAt: new Date(now - 3_600_000).toISOString(),
          },
        ],
        egg: null,
        energy: 6,
        energyUpdatedAt: new Date(now).toISOString(),
        favour: demoVillageFavour(now),
      },
    };
  }
  if (method === "GET" && pathname.startsWith("/map/v1/")) {
    const notFound = {
      status: 404,
      body: { error: "map_not_found", message: "Map file not found" },
    };
    if (pathname === "/map/v1/world") {
      return { status: 200, body: demoMapWorld(options.empty) };
    }
    if (pathname === "/map/v1/owners") {
      return { status: 200, body: demoMapOwners(options.empty) };
    }
    const close = /^\/map\/v1\/close\/(\d+)\/(\d+)\/(\d+)$/.exec(pathname);
    if (close && !options.empty) {
      const tile = demoMapClose(Number(close[1]), Number(close[2]), Number(close[3]));
      return tile ? { status: 200, body: tile } : notFound;
    }
    const village = /^\/map\/v1\/village\/(\d+)\/(\d+)\/(\d+)$/.exec(pathname);
    if (village && !options.empty) {
      const page = demoMapVillage(Number(village[1]), Number(village[2]), Number(village[3]));
      return page ? { status: 200, body: page } : notFound;
    }
    return notFound;
  }
  if (options.empty && method === "GET") {
    const empty = emptyResponse(pathname, now);
    if (empty) return empty;
  }
  if (method === "GET" && pathname === "/tribes/control")
    return { status: 200, body: demoControl() };
  if (method === "GET" && pathname === "/world") {
    // A parseable World Pulse for this hour, so weather/phase previews and
    // the sky lines render as they do live (task #33).
    const hour = Math.floor(now / 3_600_000);
    const seed = "0123456789abcdef0123456789abcdef";
    return {
      status: 200,
      body: {
        pulse: {
          hour,
          seed,
          state: {
            v: 1,
            weather: { block: weatherBlock(hour), seed, prev: seed },
            day: { index: Math.floor(hour / 24), seed },
            activity: { attempts: 0, catches: 0 },
          },
        },
      },
    };
  }
  if (method === "GET" && pathname === "/me")
    return { status: 200, body: demoMe(now, { branchLooks: options.branchLooks }) };
  if (method === "GET" && pathname === "/quests") return { status: 200, body: demoQuests(now) };
  if (method === "GET" && pathname === "/activity") return { status: 200, body: demoActivity(now) };
  if (method === "GET" && pathname === "/chronicle") {
    const before = Number(parsed.searchParams.get("before"));
    return {
      status: 200,
      body: demoChronicle(now, Number.isFinite(before) && before > 0 ? before : undefined),
    };
  }
  if (method === "GET" && pathname === "/me/dex") {
    return { status: 200, body: demoDex(now) };
  }
  if (method === "GET" && pathname === "/inventory") {
    return { status: 200, body: demoInventory() };
  }
  if (method === "GET" && pathname === "/season") return { status: 200, body: demoSeason(now) };
  if (method === "GET" && pathname === "/trader") {
    return { status: 200, body: demoTrader(parsed.searchParams.has("at")) };
  }
  if (method === "GET" && pathname === "/dens/battle")
    return {
      status: 200,
      body: demoDenBattle(parsed.searchParams.get("denKey") ?? "", now),
    };
  return { status: 404, body: { error: "not_found", message: "Not in the demo" } };
}
