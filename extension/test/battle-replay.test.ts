import { type BattleInput, type BattleLog, simulateBattle, toBattleLog } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import {
  availabilityOf,
  battleTextLines,
  buildReplay,
  canChallengeDen,
  challengeChoices,
  createReplayPlayer,
  homeCards,
  hpPercent,
  isValidBattleLog,
  newRequestId,
  outcomeText,
  REPLAY_ROUND_MS,
  type Scheduler,
  stayedHomeLine,
  togglePick,
} from "../src/battle-replay";

const INPUT: BattleInput = {
  denBiome: "caverns",
  attackers: [
    { creatureId: "a1", speciesId: "glowmoth", stats: { vigor: 5, bite: 5, guard: 4, wits: 5 } },
    { creatureId: "a2", speciesId: "bognewt", stats: { vigor: 6, bite: 4, guard: 4, wits: 4 } },
  ],
  defenders: [
    {
      creatureId: "d1",
      speciesId: "highland-ibex",
      stats: { vigor: 6, bite: 4, guard: 6, wits: 2 },
      postStrength: 1,
    },
  ],
  seed: "replay-seed",
};
const RESULT = simulateBattle(INPUT);
const LOG = toBattleLog(INPUT, RESULT);

function fakeScheduler() {
  const queue: Array<{ fn: () => void; ms: number; id: number }> = [];
  let next = 1;
  const scheduler: Scheduler = {
    setTimeout: (fn, ms) => {
      const id = next++;
      queue.push({ fn, ms, id });
      return id;
    },
    clearTimeout: (handle) => {
      const i = queue.findIndex((t) => t.id === handle);
      if (i >= 0) {
        queue.splice(i, 1);
      }
    },
  };
  return {
    scheduler,
    queue,
    tick: () => {
      const task = queue.shift();
      task?.fn();
      return task;
    },
  };
}

describe("battle text log (ADR-0105)", () => {
  it("lists the line-up, every blow by round and the outcome", () => {
    const lines = battleTextLines(LOG);
    expect(lines[0]).toBe(
      "Attackers: Attacker glowmoth, Attacker bognewt vs Defenders: Defender highland ibex.",
    );
    expect(lines).toHaveLength(LOG.hits.length + 2);
    LOG.hits.forEach(([round, , , damage, hpAfter], i) => {
      expect(lines[i + 1]).toMatch(
        new RegExp(`^Round ${round}: .+ hits .+ for ${damage} \\(${hpAfter} HP left\\)\\.$`),
      );
    });
    const outcome = LOG.winner === "attacker" ? "Attackers win" : "Defenders hold";
    expect(lines.at(-1)).toBe(
      `${outcome} in ${LOG.rounds} ${LOG.rounds === 1 ? "round" : "rounds"}.`,
    );
  });

  it("numbers same-species fighters on one side and keeps other names plain", () => {
    const log: BattleLog = {
      v: 1,
      winner: "attacker",
      rounds: 1,
      fighters: [
        { id: "a1", side: "attacker", speciesId: "bognewt", maxHp: 20 },
        { id: "a2", side: "attacker", speciesId: "bognewt", maxHp: 22 },
        { id: "d1", side: "defender", speciesId: "glowmoth", maxHp: 18 },
      ],
      hits: [[1, 0, 2, 7, 11]],
    };
    const lines = battleTextLines(log);
    expect(lines[0]).toBe(
      "Attackers: Attacker bognewt 1, Attacker bognewt 2 vs Defenders: Defender glowmoth.",
    );
    expect(lines[1]).toBe("Round 1: Attacker bognewt 1 hits Defender glowmoth for 7 (11 HP left).");
    expect(lines[2]).toBe("Attackers win in 1 round.");
  });
});

describe("battle replay frames", () => {
  it("starts from full HP and has one frame per round ending on the battle's final HP", () => {
    const replay = buildReplay(LOG);
    expect(replay.frames[0]).toEqual({ round: 0, hp: [20, 22, 22], hits: [] });
    expect(replay.frames).toHaveLength(RESULT.rounds + 1);
    replay.frames.slice(1).forEach((frame, i) => {
      expect(frame.round).toBe(i + 1);
      expect(frame.hits.length).toBe(RESULT.hits.filter((h) => h.round === i + 1).length);
    });
    // Final frame: knocked-out creatures sit at 0 and nobody else does.
    const last = replay.frames.at(-1);
    LOG.fighters.forEach((fighter, i) => {
      expect(last?.hp[i] === 0).toBe(RESULT.knockedOut.includes(fighter.id));
    });
    // The winning side still has someone standing.
    const standing = LOG.fighters.filter(
      (f, i) => f.side === RESULT.winner && (last?.hp[i] ?? 0) > 0,
    );
    expect(standing.length).toBeGreaterThan(0);
  });

  it("validates logs before replaying them", () => {
    expect(isValidBattleLog(LOG)).toBe(true);
    expect(isValidBattleLog(null)).toBe(false);
    expect(isValidBattleLog({ ...LOG, winner: "nobody" })).toBe(false);
    expect(isValidBattleLog({ ...LOG, hits: [[1, 0, 9, 3, 1]] })).toBe(false);
    // An attacker cannot hit its own side.
    expect(isValidBattleLog({ ...LOG, hits: [[1, 0, 1, 3, 1]] })).toBe(false);
    expect(isValidBattleLog({ ...LOG, fighters: [{ id: "x", side: "attacker", maxHp: 0 }] })).toBe(
      false,
    );
  });

  it("clamps HP bars", () => {
    expect(hpPercent(10, 20)).toBe(50);
    expect(hpPercent(-3, 20)).toBe(0);
    expect(hpPercent(30, 20)).toBe(100);
    expect(hpPercent(1, 0)).toBe(0);
  });

  it("describes the outcome", () => {
    expect(outcomeText({ ...LOG, winner: "attacker" }, true, "Mossborn")).toMatchObject({
      title: "Victory!",
    });
    expect(outcomeText({ ...LOG, winner: "attacker" }, true, "Mossborn").detail).toContain(
      "Mossborn",
    );
    expect(outcomeText({ ...LOG, winner: "defender" }, false, "Emberclaw").title).toBe("Defeat");
  });
});

describe("replay player", () => {
  it("steps one frame per round interval and finishes once", () => {
    const { scheduler, queue, tick } = fakeScheduler();
    const frames: number[] = [];
    const onDone = vi.fn();
    const player = createReplayPlayer({
      frames: 3,
      onFrame: (i) => frames.push(i),
      onDone,
      scheduler,
    });
    player.start();
    expect(frames).toEqual([0]);
    expect(queue[0]?.ms).toBe(REPLAY_ROUND_MS);
    expect(REPLAY_ROUND_MS).toBeGreaterThanOrEqual(200);
    expect(REPLAY_ROUND_MS).toBeLessThanOrEqual(800);
    tick();
    tick();
    expect(frames).toEqual([0, 1, 2]);
    expect(onDone).not.toHaveBeenCalled();
    tick();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
    player.skip();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("skip jumps to the last frame, cancels the timer and finishes", () => {
    const { scheduler, queue } = fakeScheduler();
    const frames: number[] = [];
    const onDone = vi.fn();
    const player = createReplayPlayer({
      frames: 10,
      onFrame: (i) => frames.push(i),
      onDone,
      scheduler,
    });
    player.start();
    player.skip();
    expect(frames).toEqual([0, 9]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(0);
    expect(player.finished).toBe(true);
  });
});

describe("challenge picker", () => {
  const NOW = Date.UTC(2027, 0, 1);

  it("greys out recovering and posted creatures and frees them when the KO ends", () => {
    const ko = { id: "c1", status: "ko" as const, koUntil: new Date(NOW + 90_000).toISOString() };
    expect(availabilityOf(ko, NOW)).toEqual({
      available: false,
      reason: "ko",
      koRemainingMs: 90_000,
    });
    expect(availabilityOf(ko, NOW + 90_000)).toEqual({ available: true });
    expect(availabilityOf({ id: "c2", status: "posted", koUntil: null }, NOW)).toEqual({
      available: false,
      reason: "posted",
    });
    expect(availabilityOf({ id: "c3", status: "home", koUntil: null }, NOW)).toEqual({
      available: true,
    });
  });

  it("toggles picks up to 3", () => {
    let picked: string[] = [];
    for (const id of ["a", "b", "c", "d"]) {
      picked = togglePick(picked, id);
    }
    expect(picked).toEqual(["a", "b", "c"]);
    picked = togglePick(picked, "b");
    expect(picked).toEqual(["a", "c"]);
  });

  it("offers Challenge only on a den another tribe holds", () => {
    expect(canChallengeDen("mossborn", "emberclaw")).toBe(true);
    expect(canChallengeDen("mossborn", "mossborn")).toBe(false);
    expect(canChallengeDen("mossborn", null)).toBe(false);
    expect(canChallengeDen(null, "emberclaw")).toBe(false);
  });

  it("makes request ids the server accepts, fresh each time", () => {
    const a = newRequestId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newRequestId()).not.toBe(a);
  });

  it("orders and caps picker rows for big rosters: healthy strongest first, then KO soonest back", () => {
    const mk = (id: string, status: "home" | "ko" | "posted", bite: number, koMs = 0) => ({
      id,
      status,
      koUntil: status === "ko" ? new Date(NOW + koMs).toISOString() : null,
      stats: { bite, vigor: 1 },
    });
    const roster = [
      mk("posted", "posted", 9),
      mk("ko-late", "ko", 9, 5 * 3_600_000),
      mk("weak", "home", 1),
      mk("ko-soon", "ko", 1, 60_000),
      mk("strong", "home", 8),
    ];
    expect(challengeChoices(roster, NOW).map((c) => c.id)).toEqual([
      "strong",
      "weak",
      "ko-soon",
      "ko-late",
      "posted",
    ]);
    expect(challengeChoices(roster, NOW, 2).map((c) => c.id)).toEqual(["strong", "weak"]);
    const big = Array.from({ length: 200 }, (_, i) => mk(`c${i}`, "home", i % 7));
    expect(challengeChoices(big, NOW)).toHaveLength(12);
  });

  it("home shows the starter plus recovering creatures, capped", () => {
    const roster = [
      { id: "starter", status: "home" as const, koUntil: null },
      { id: "fine", status: "home" as const, koUntil: null },
      { id: "ko-late", status: "ko" as const, koUntil: new Date(NOW + 9_000).toISOString() },
      { id: "ko-soon", status: "ko" as const, koUntil: new Date(NOW + 1_000).toISOString() },
      { id: "ko-done", status: "ko" as const, koUntil: new Date(NOW - 1).toISOString() },
    ];
    expect(homeCards(roster, NOW).map((c) => c.id)).toEqual(["starter", "ko-soon", "ko-late"]);
    expect(homeCards(roster, NOW, 2).map((c) => c.id)).toEqual(["starter", "ko-soon"]);
    expect(homeCards([], NOW)).toEqual([]);
  });

  it("home also keeps Blighted creatures in care, after the recovering ones (ADR-0057)", () => {
    const roster = [
      { id: "starter", status: "home" as const, koUntil: null },
      { id: "sick", status: "home" as const, koUntil: null, blighted: true },
      { id: "fine", status: "home" as const, koUntil: null },
      { id: "ko", status: "ko" as const, koUntil: new Date(NOW + 1_000).toISOString() },
    ];
    expect(homeCards(roster, NOW).map((c) => c.id)).toEqual(["starter", "ko", "sick"]);
  });
});

describe("stayed home on a first loss (ADR-0142)", () => {
  it("names the creature that stayed home, and says nothing when nobody did", () => {
    expect(stayedHomeLine([])).toBeNull();
    expect(stayedHomeLine(["Mudpaw"])).toBe(
      "Mudpaw stayed home on this first loss and is ready to fight again.",
    );
    expect(stayedHomeLine(["Mudpaw", "Silt"])).toBe(
      "Mudpaw, Silt stayed home on this first loss and are ready to fight again.",
    );
  });
});
