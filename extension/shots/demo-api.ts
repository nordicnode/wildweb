// Local demo server for signed-in side-panel shots (ADR-0053). The shots build
// points VITE_API_URL at DEMO_API_URL (a reserved .invalid host that can never
// resolve); Playwright answers every request to it from these fixtures, so the
// real panel code renders a real signed-in player and nothing reaches the
// network. Pure data: no DOM, no Playwright, unit-tested in
// extension/test/shots-demo-api.test.ts.
import { randomGenome } from "../../shared/src/creature-genome.ts";
import { generateQuests, questDay, questWeek } from "../../shared/src/quests.ts";
import { SPECIES_IDS } from "../../shared/src/species.ts";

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
    },
    creatures: [
      creature("c-starter", "bognewt", "shots:0", {
        care: 5,
        xp: 1280,
        cleansed: true,
        blightCareDays: 7,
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

export function demoDex(): unknown {
  const species = SPECIES_IDS.map((speciesId, i) => ({
    speciesId,
    seen: i < 5,
    caught: i < 4,
    timesSeen: 6 - i,
    timesCaught: i < 4 ? 3 - (i % 3) : 0,
    owned: i < 4 ? 1 : 0,
  }));
  return { species, seen: 5, caught: 4, total: species.length };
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
export function demoResponse(method: string, url: string, now: number): DemoResponse {
  const { pathname } = new URL(url);
  if (method === "GET" && pathname === "/me") return { status: 200, body: demoMe(now) };
  if (method === "GET" && pathname === "/quests") return { status: 200, body: demoQuests(now) };
  if (method === "GET" && pathname === "/me/dex") return { status: 200, body: demoDex() };
  if (method === "GET" && pathname === "/dens/battle")
    return {
      status: 200,
      body: demoDenBattle(new URL(url).searchParams.get("denKey") ?? "", now),
    };
  return { status: 404, body: { error: "not_found", message: "Not in the demo" } };
}
