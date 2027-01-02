import {
  BATTLE_CONTENT_VERSION,
  type CombatantV2,
  simulateBattleV2,
  toBattleLogV2,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sceneFrames, sceneFromLog, sceneTextLines } from "../src/battle-scene";
import {
  createReplayView,
  renderSceneFrame,
  SCENE_H,
  SCENE_W,
  type Sprite,
  sceneLayout,
} from "../src/hub/battle-replay-view";

// Animated den battle replay (ADR-0069): frames come only from the log.

const V1 = {
  v: 1,
  winner: "attacker",
  rounds: 2,
  fighters: [
    { id: "a", side: "attacker", speciesId: "bognewt", maxHp: 40 },
    { id: "d", side: "defender", speciesId: "glowmoth", maxHp: 30 },
  ],
  hits: [
    [1, 0, 1, 12, 18],
    [1, 1, 0, 7, 33],
    [2, 0, 1, 20, 0],
  ],
};

const V2 = {
  v: 2,
  winner: "defender",
  turns: 2,
  combatants: [
    {
      id: "a",
      side: "attacker",
      speciesId: "bognewt",
      maxHp: 50,
      level: 5,
      types: [],
      maxStamina: 20,
      techniques: [],
    },
    {
      id: "d",
      side: "defender",
      speciesId: "glowmoth",
      maxHp: 60,
      level: 5,
      types: [],
      maxStamina: 20,
      techniques: [],
    },
  ],
  events: [
    [0, "weather", "clear", 0],
    [0, "terrain", "mirefield", 0],
    [1, "round"],
    [1, "tech", 1, 0, 0],
    [1, "hit", 1, 0, 0, 20, 30, 2],
    [1, "status", 0, "poisoned", 3, 30],
    [1, "miss", 0, 1, 0],
    [1, "sta", 0, 10, 30],
    [2, "tick", 0, "poisoned", -6, 24],
    [2, "stage", 1, "bite", 1, 1, 60],
    [2, "hit", 1, 0, 0, 24, 0, 0],
    [2, "ko", 0],
    [2, "brand-new-kind", 0],
    [2, "end", "defender"],
  ],
};

describe("battle scene from logs", () => {
  it("turns a v1 log into hit beats with a KO after the emptying blow", () => {
    const scene = sceneFromLog(V1);
    expect(scene?.version).toBe(1);
    expect(scene?.beats.map((b) => b.kind)).toEqual(["hit", "hit", "hit", "ko"]);
    expect(scene?.beats.at(-1)).toMatchObject({ kind: "ko", actor: 1 });
  });

  it("reads v2 events: crits, statuses, misses, ticks, stages; skips undrawn kinds; one KO", () => {
    const scene = sceneFromLog(V2);
    expect(scene?.version).toBe(2);
    expect(scene?.beats.map((b) => b.kind)).toEqual([
      "hit",
      "status",
      "miss",
      "chip",
      "stage",
      "hit",
      "ko",
    ]);
    expect(scene?.beats[0]).toMatchObject({ kind: "hit", damage: 20, crit: true });
    expect(scene?.beats[3]).toMatchObject({ kind: "chip", damage: 6, hpAfter: 24 });
  });

  it("carries a fighter's evolution stage/branch when the log has them (PR #304)", () => {
    const scene = sceneFromLog({
      ...V1,
      fighters: [
        { ...V1.fighters[0], stage: 1, evolution: "weather:snow" },
        { ...V1.fighters[1], stage: "one", evolution: 7 },
      ],
    });
    expect(scene?.fighters[0]).toMatchObject({ stage: 1, evolution: "weather:snow" });
    // Malformed cosmetic fields are dropped, never a reason to hide the battle.
    expect(scene?.fighters[1]?.stage).toBeUndefined();
    expect(scene?.fighters[1]?.evolution).toBeUndefined();
  });

  it("rejects malformed logs instead of drawing nonsense", () => {
    expect(sceneFromLog(null)).toBeNull();
    expect(sceneFromLog({ ...V2, events: [[1, "hit", 0, 9, 0, 5, 1, 0]] })).toBeNull();
    expect(sceneFromLog({ ...V1, hits: [[1, 0, 0, 5, 1]] })).toBeNull();
  });

  it("derives every frame from the log, deterministically", () => {
    const scene = sceneFromLog(V1);
    if (!scene) throw new Error("no scene");
    const frames = sceneFrames(scene);
    expect(sceneFrames(scene)).toEqual(frames);
    // Line-up at full HP; the end keeps the last HP after of each fighter.
    expect(frames[0]?.fighters.map((f) => f.hp)).toEqual([40, 30]);
    expect(frames.at(-1)?.fighters.map((f) => f.hp)).toEqual([33, 0]);
    // Damage numbers pop in log order, each on its target.
    const pops: string[] = [];
    for (const frame of frames)
      for (const p of frame.popups) if (p.rise === 0) pops.push(`${p.fighter}:${p.text}`);
    expect(pops).toEqual(["1:12", "0:7", "1:20"]);
    // The attacker lunges toward the defenders (right), the defender toward the left.
    const lunges = frames
      .flatMap((f) => f.fighters.map((x, i) => [i, x.dx] as const))
      .filter(([, dx]) => Math.abs(dx) >= 2);
    expect(lunges.some(([i, dx]) => i === 0 && dx > 0)).toBe(true);
    expect(lunges.some(([i, dx]) => i === 1 && dx < 0)).toBe(true);
    expect(Math.max(...lunges.map(([, dx]) => Math.abs(dx)))).toBeLessThanOrEqual(3);
    // HP drains over several frames rather than jumping.
    const moth = frames.map((f) => f.fighters[1]?.hp);
    expect(new Set(moth).size).toBeGreaterThan(4);
    // The KO'd moth fades out and the winner bounces at the end.
    expect(frames.at(-1)?.fighters[1]?.visible).toBe(0);
    expect(frames.slice(-7).some((f) => (f.fighters[0]?.dy ?? 0) < 0)).toBe(true);
    expect(frames.slice(-7).every((f) => f.fighters[1]?.dy === 0)).toBe(true);
  });

  it("shows a v2 status icon after it lands and drops it on KO", () => {
    const scene = sceneFromLog(V2);
    if (!scene) throw new Error("no scene");
    const frames = sceneFrames(scene);
    const statusBeat = scene.beats.findIndex((b) => b.kind === "status");
    expect(
      frames.filter((f) => f.beat < statusBeat).every((f) => f.fighters[0]?.status === null),
    ).toBe(true);
    expect(frames.find((f) => f.beat === statusBeat)?.fighters[0]?.status).toBe("poisoned");
    expect(frames.at(-1)?.fighters[0]?.status).toBeNull();
    expect(frames.some((f) => f.popups.some((p) => p.text === "MISS"))).toBe(true);
    expect(frames.some((f) => f.popups.some((p) => p.tone === "crit" && p.text === "20"))).toBe(
      true,
    );
  });

  it("replays a real engine v2 log to its recorded end", () => {
    const stats = { vigor: 80, stamina: 30, bite: 50, guard: 40, spark: 50, ward: 40, wits: 30 };
    const c = (id: string, techniques: string[]): CombatantV2 => ({
      id,
      speciesId: "bognewt",
      types: ["mire"],
      level: 10,
      stats: { ...stats },
      techniques,
    });
    const attackers = [c("a1", ["sludge-spit", "mudslap"]), c("a2", ["bog-surge"])];
    const defenders = [c("d1", ["mudslap", "miasma"]), c("d2", ["sludge-spit"])];
    const input = {
      version: 2 as const,
      dataVersion: BATTLE_CONTENT_VERSION,
      mode: "den" as const,
      seed: "replay-real",
      field: { biome: "swamp" as const, weather: "clear" as const, phase: "day" as const },
      sides: [
        { creatures: attackers, active: ["a1"], defending: false },
        { creatures: defenders, active: ["d1"], defending: true },
      ] as const,
    };
    const log = toBattleLogV2(input as never, simulateBattleV2(input as never));
    const scene = sceneFromLog(log);
    expect(scene).not.toBeNull();
    if (!scene) return;
    const hits = log.events.filter((e) => e[1] === "hit").length;
    expect(scene.beats.filter((b) => b.kind === "hit")).toHaveLength(hits);
    const last = sceneFrames(scene).at(-1);
    // Every creature the engine knocked out is gone in the final frame.
    for (const e of log.events)
      if (e[1] === "ko") expect(last?.fighters[e[2] as number]?.visible).toBe(0);
    expect(sceneTextLines(scene).at(-1)).toMatch(
      log.winner === "attacker" ? /^Attackers win/ : /^Defenders hold/,
    );
  });

  it("treats a 0-turn status as Focused landing, then as it being used up", () => {
    // Focused is untilUsed (duration 0): the engine logs turns=0 both when it
    // lands and when removeStatus takes it off after the forced crit.
    const scene = sceneFromLog({
      ...V2,
      events: [
        [1, "status", 0, "focused", 0, 50],
        [1, "hit", 0, 1, 0, 20, 40, 2],
        [1, "status", 0, "focused", 0, 50],
        [1, "end", "defender"],
      ],
    });
    if (!scene) throw new Error("no scene");
    expect(scene.beats.filter((b) => b.kind === "status")).toEqual([
      { kind: "status", turn: 1, actor: 0, status: "focused", on: true },
      { kind: "status", turn: 1, actor: 0, status: "focused", on: false },
    ]);
    const frames = sceneFrames(scene);
    expect(frames.some((f) => f.fighters[0]?.status === "focused")).toBe(true);
    expect(frames.at(-1)?.fighters[0]?.status).toBeNull();
    expect(sceneTextLines(scene)).toContain("Turn 1: Attacker bognewt is focused.");
    expect(sceneTextLines(scene)).toContain("Turn 1: Attacker bognewt shakes off focused.");
  });

  it("shows overexertion HP loss from sta events in the final frame", () => {
    // Overexerting pays HP before the sta event; no hit/tick beat carries it.
    const scene = sceneFromLog({
      ...V2,
      events: [
        [1, "hit", 1, 0, 0, 20, 30, 0],
        [1, "sta", 0, 0, 22],
        [1, "status", 0, "winded", 2, 22],
        [2, "sta", 0, 10, 22],
        [2, "end", "defender"],
      ],
    });
    if (!scene) throw new Error("no scene");
    expect(scene.beats).toContainEqual({
      kind: "chip",
      turn: 1,
      actor: 0,
      damage: 8,
      hpAfter: 22,
    });
    // The last frame is what reduced motion shows: HP must match the log.
    expect(
      sceneFrames(scene)
        .at(-1)
        ?.fighters.map((f) => f.hp),
    ).toEqual([22, 60]);
  });

  it("writes a text log for v2 battles", () => {
    const scene = sceneFromLog(V2);
    if (!scene) throw new Error("no scene");
    const lines = sceneTextLines(scene);
    expect(lines[0]).toBe("Attackers: Attacker bognewt vs Defenders: Defender glowmoth.");
    expect(lines).toContain("Turn 1: Attacker bognewt is poisoned.");
    expect(lines.at(-1)).toBe("Defenders hold in 2 turns.");
  });
});

describe("battle scene drawing", () => {
  const solid = (): Sprite => {
    const data = new Uint8ClampedArray(48 * 48 * 4);
    for (let y = 16; y < 46; y++)
      for (let x = 12; x < 36; x++) data.set([90, 140, 60, 255], (y * 48 + x) * 4);
    return { data };
  };

  it("lays out up to 3v3 inside the strip, attackers left of defenders", () => {
    const fighters = ["attacker", "attacker", "attacker", "defender", "defender", "defender"].map(
      (side) => ({ speciesId: "bognewt", side: side as "attacker" | "defender", maxHp: 10 }),
    );
    const slots = sceneLayout({ version: 1, winner: "attacker", turns: 1, fighters, beats: [] });
    for (const s of slots) {
      // The whole 48px sprite fits on the strip, back row included.
      expect(s.cx - 24).toBeGreaterThanOrEqual(0);
      expect(s.cx + 24).toBeLessThanOrEqual(SCENE_W);
      expect(s.footY).toBeLessThan(SCENE_H);
    }
    expect(Math.max(...slots.slice(0, 3).map((s) => s.cx))).toBeLessThan(
      Math.min(...slots.slice(3).map((s) => s.cx)),
    );
  });

  it("paints frames deterministically; a hit flash and a KO change the pixels", () => {
    const scene = sceneFromLog(V1);
    if (!scene) throw new Error("no scene");
    const frames = sceneFrames(scene);
    const sprites = [solid(), solid()];
    const first = renderSceneFrame(scene, frames[0] as never, sprites, "swamp");
    expect(first).toHaveLength(SCENE_W * SCENE_H * 4);
    expect(renderSceneFrame(scene, frames[0] as never, sprites, "swamp")).toEqual(first);
    const flash = frames.find((f) => f.fighters[1]?.flash === "white");
    expect(renderSceneFrame(scene, flash as never, sprites, "swamp")).not.toEqual(first);
    // Biome tints differ.
    expect(renderSceneFrame(scene, frames[0] as never, sprites, "reef")).not.toEqual(first);
    // After the KO the moth's slot shows only backdrop: same as drawing with no moth sprite.
    const last = frames.at(-1) as never;
    expect(renderSceneFrame(scene, last, sprites, "swamp")).toEqual(
      renderSceneFrame(scene, last, [sprites[0] as Sprite, null], "swamp"),
    );
  });
});

// --- Reduced motion: a tiny fake DOM, enough for the view ---------------------

type Fake = {
  tag: string;
  children: Fake[];
  dataset: Record<string, string>;
  style: Record<string, string>;
  textContent: string;
  [k: string]: unknown;
};

function fakeDocument() {
  return {
    createElement(tag: string): Fake {
      const node: Fake = {
        tag,
        children: [],
        dataset: {},
        style: {},
        textContent: "",
        className: "",
        append(...kids: Fake[]) {
          node.children.push(...kids);
        },
        setAttribute() {},
        addEventListener() {},
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData() {},
        }),
      };
      return node;
    },
  };
}

function walk(node: Fake, out: Fake[] = []): Fake[] {
  out.push(node);
  for (const c of node.children) walk(c, out);
  return out;
}

describe("replay view", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", fakeDocument());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("with reduced motion shows the final frame and the text log, with no controls or timers", async () => {
    const scene = sceneFromLog(V2);
    if (!scene) throw new Error("no scene");
    const view = createReplayView(scene, "swamp", { reducedMotion: true });
    await vi.runAllTimersAsync();
    const nodes = walk(view.root as unknown as Fake);
    const canvas = nodes.find((n) => n.tag === "canvas");
    expect(view.root.dataset.replay).toBe("static");
    expect(canvas?.dataset.frame).toBe(String(sceneFrames(scene).length - 1));
    expect(nodes.some((n) => n.dataset.replayAction !== undefined)).toBe(false);
    const text = nodes.filter((n) => n.tag === "p").map((n) => n.textContent);
    expect(text).toContain("Defenders hold in 2 turns.");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("animates otherwise, with play and skip controls", async () => {
    const scene = sceneFromLog(V1);
    if (!scene) throw new Error("no scene");
    const view = createReplayView(scene, "jungle", { reducedMotion: false });
    const nodes = walk(view.root as unknown as Fake);
    expect(view.root.dataset.replay).toBe("animated");
    expect(nodes.filter((n) => n.dataset.replayAction).map((n) => n.dataset.replayAction)).toEqual([
      "play",
      "skip",
    ]);
    await vi.runAllTimersAsync();
    const canvas = nodes.find((n) => n.tag === "canvas");
    expect(canvas?.dataset.frame).toBe(String(sceneFrames(scene).length - 1));
    view.destroy();
  });

  it("does not start playback when destroyed before the sprites load", async () => {
    const scene = sceneFromLog(V1);
    if (!scene) throw new Error("no scene");
    const view = createReplayView(scene, "jungle", { reducedMotion: false });
    view.destroy();
    await vi.runAllTimersAsync();
    const nodes = walk(view.root as unknown as Fake);
    const canvas = nodes.find((n) => n.tag === "canvas");
    expect(canvas?.dataset.frame).toBe("0");
    expect(vi.getTimerCount()).toBe(0);
  });
});
