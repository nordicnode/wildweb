import {
  evolutionBranches,
  type WorldPulse,
  weatherAt,
  weatherBlock,
  xpForLevel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  evolutionCardModel,
  evolutionErrorLine,
  evolutionTitle,
  renderEvolutionCard,
  renderEvolutionReveal,
} from "../src/evolution-view";

// Task #33: the evolve prompt / branch picker model. The preview weather and
// phase come from the species' home biome (bognewt: swamp); the advisory
// biome is only where the player stands, so a biome branch whose level/bond
// gates are met stays pickable and the server decides (409 evolution_unmet).

const ready = {
  speciesId: "bognewt" as const,
  xp: xpForLevel(30),
  bond: 90,
  heldItem: null,
  stage: 0,
  evolution: null,
};

function hex(i: number): string {
  let out = "";
  let x = (i + 1) * 2654435761;
  for (let k = 0; k < 4; k++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    out += x.toString(16).padStart(8, "0");
  }
  return out;
}

/** A real pulse whose swamp weather is `weather` (searched by seed). */
function pulseWith(weather: string): WorldPulse {
  for (let hour = 500_000; hour < 501_000; hour++) {
    const seed = hex(hour);
    const pulse: WorldPulse = {
      hour,
      seed,
      state: {
        v: 1,
        weather: { block: weatherBlock(hour), seed, prev: hex(hour + 7) },
        day: { index: Math.floor(hour / 24), seed },
        activity: { attempts: 0, catches: 0 },
      },
    };
    if (weatherAt(pulse, "swamp").id === weather) return pulse;
  }
  throw new Error(`no pulse seed rolls ${weather} in the swamp`);
}

describe("evolution card model (task #33)", () => {
  it("prompts when a branch is available in the home biome weather", () => {
    const branches = evolutionBranches("bognewt");
    const weather = branches.find((b) => b.kind === "weather");
    const model = evolutionCardModel(ready, {
      pulse: pulseWith(weather?.value ?? "clear"),
      advisoryBiome: null,
      now: Date.UTC(2027, 0, 1, 12),
    });
    expect(model.state).toBe("ready");
    const row = model.rows.find((r) => r.branch.kind === "weather");
    expect(row?.available).toBe(true);
    expect(row?.reason).toBe("Ready to evolve.");
    expect(model.prompt).toContain("Ready to evolve");
  });

  it("keeps a level/bond-met biome branch pickable when the advisory biome differs", () => {
    const model = evolutionCardModel(ready, {
      pulse: pulseWith("clear"),
      advisoryBiome: "reef",
      now: Date.UTC(2027, 0, 1, 12),
    });
    const row = model.rows.find((r) => r.branch.kind === "biome");
    // Preview cannot prove the recent den action; the server re-derives it.
    expect(row?.available).toBe(false);
    expect(row?.pickable).toBe(true);
    expect(row?.reason).toContain("den in the");
  });

  it("shows plain-words still-needs lines and no prompt for a young creature", () => {
    const model = evolutionCardModel(
      { ...ready, xp: 0, bond: 0 },
      { pulse: pulseWith("clear"), advisoryBiome: null, now: Date.UTC(2027, 0, 1, 12) },
    );
    expect(model.state).toBe("growing");
    expect(model.prompt).toBeNull();
    expect(model.rows).toHaveLength(4);
    for (const row of model.rows) {
      expect(row.pickable).toBe(false);
      expect(row.reason).toContain("Still needs:");
      expect(row.conditionLine.length).toBeGreaterThan(0);
    }
  });

  it("does not claim a weather when the pulse has not loaded", () => {
    const model = evolutionCardModel(ready, {
      pulse: null,
      advisoryBiome: null,
      now: Date.UTC(2027, 0, 1, 12),
    });
    const row = model.rows.find((r) => r.branch.kind === "weather");
    expect(row?.available).toBe(false);
    expect(row?.reason).not.toContain("now Wild");
  });

  it("names the evolved form and stops offering branches once evolved", () => {
    const branch = evolutionBranches("bognewt")[0];
    const evolved = { ...ready, stage: 1, evolution: branch?.key ?? null };
    const model = evolutionCardModel(evolved, {
      pulse: null,
      advisoryBiome: null,
      now: Date.UTC(2027, 0, 1, 12),
    });
    expect(model.state).toBe("evolved");
    expect(model.evolvedName).toBe(branch?.name);
    expect(model.rows).toHaveLength(0);
    expect(evolutionTitle(evolved, "Bognewt")).toBe(branch?.name);
    expect(evolutionTitle({ ...evolved, nickname: "Pip" }, "Bognewt")).toBe("Pip");
  });

  it("shows the server's plain-words line for evolution_unmet, friendly copy otherwise", () => {
    expect(
      evolutionErrorLine({
        code: "evolution_unmet",
        message: "Still needs: need guarding at a den in the Reef in the last day.",
      }),
    ).toBe("Still needs: need guarding at a den in the Reef in the last day.");
    expect(evolutionErrorLine({ code: "already_evolved", message: "x" })).toContain(
      "already evolved",
    );
    expect(evolutionErrorLine(new Error("boom"))).toBeNull();
  });

  it("renders the prompt, four branch rows and a confirm step for the pick", () => {
    const branches = evolutionBranches("bognewt");
    const weather = branches.find((b) => b.kind === "weather");
    const model = evolutionCardModel(ready, {
      pulse: pulseWith(weather?.value ?? "clear"),
      advisoryBiome: null,
      now: Date.UTC(2027, 0, 1, 12),
    });
    const picked: string[] = [];
    const original = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = fakeDocument();
    let card: FakeNode;
    try {
      card = renderEvolutionCard(model, {
        creatureName: "Pip",
        busy: false,
        pickedKey: weather?.key ?? null,
        onPick: (key) => picked.push(key),
        onConfirm: () => undefined,
        onCancelPick: () => undefined,
      }) as unknown as FakeNode;
    } finally {
      (globalThis as unknown as { document: unknown }).document = original;
    }
    const text = collectText(card);
    expect(text).toContain("Ready to evolve");
    expect(text).toContain(weather?.name ?? "");
    expect(text).toContain("one-way");
    const buttons = collectButtons(card);
    expect(buttons.some((b) => b.dataset.action === "evolve-confirm")).toBe(true);
    expect(buttons.filter((b) => b.dataset.action === "evolve-pick").length).toBeGreaterThan(0);
  });
});

// Minimal fake DOM, same shape as bond-view.test.ts.
interface FakeNode {
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  disabled?: boolean;
  type?: string;
  append(...nodes: unknown[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(): void;
}

function collectText(node: FakeNode): string {
  return [node.textContent, ...node.children.map(collectText)].join(" ");
}

function collectButtons(node: FakeNode): FakeNode[] {
  const own = node.dataset.action ? [node] : [];
  return [...own, ...node.children.flatMap(collectButtons)];
}

function fakeDocument(): { createElement: (tag: string) => FakeNode } {
  return {
    createElement: () => {
      const node: FakeNode = {
        className: "",
        textContent: "",
        dataset: {},
        children: [],
        append(...nodes: unknown[]) {
          for (const child of nodes) {
            if (typeof child === "string") {
              node.children.push({ ...node, textContent: child, children: [], dataset: {} });
            } else {
              node.children.push(child as FakeNode);
            }
          }
        },
        setAttribute() {},
        addEventListener() {},
      };
      return node;
    },
  };
}

describe("api.evolve contract (task #33)", () => {
  it("posts only creatureId and branch — never a biome, weather or phase", async () => {
    const { createApiClient } = await import("../src/api");
    const { jsonResponse } = await import("./fakes");
    let sentBody: unknown;
    let sentUrl = "";
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      sentUrl = String(url);
      sentBody = JSON.parse(String(init?.body));
      return jsonResponse({
        outcome: "evolved",
        creature: { id: "c-1", stage: 1, evolution: "item:berry-pouch" },
        branch: { key: "item:berry-pouch", name: "Gilded Bognewt" },
      });
    }) as typeof fetch;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth: {
        ensureAccessToken: async () => "token",
        refresh: async () => null,
      } as never,
      fetchImpl,
    });
    const result = await client.evolve("c-1", "item:berry-pouch");
    expect(sentUrl).toContain("/evolve");
    expect(sentBody).toEqual({ creatureId: "c-1", branch: "item:berry-pouch" });
    expect(result.outcome).toBe("evolved");
  });
});

describe("evolution reveal before -> after (Hark blocker, PR #304)", () => {
  it("stacks the old form under the new one so the change is visible", () => {
    const previous = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = fakeDocument();
    try {
      const before = {
        className: "art-creature",
        children: [],
        dataset: {},
      } as unknown as HTMLElement;
      const after = {
        className: "art-creature is-evolved",
        children: [],
        dataset: {},
      } as unknown as HTMLElement;
      const reveal = renderEvolutionReveal({
        creatureName: "Highland Ibex",
        branchName: "Gilded Highland Ibex",
        signatureName: "Frost Nip",
        beforeArt: before,
        art: after,
        onContinue: () => {},
      }) as unknown as FakeNode;
      const stage = reveal.children[0] as FakeNode;
      expect(stage.className).toContain("evolution-reveal-art");
      expect(stage.children.map((child) => child.className)).toEqual([
        "evolution-reveal-before",
        "evolution-reveal-after",
      ]);
      expect(collectText(reveal)).toContain("evolved into Gilded Highland Ibex");
    } finally {
      (globalThis as { document?: unknown }).document = previous;
    }
  });
});
