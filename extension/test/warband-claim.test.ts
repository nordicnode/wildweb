import { clanGoalView, clanWarbandGoalView } from "@wildweb/shared";
import { afterEach, describe, expect, it } from "vitest";

// panel/core touches chrome.storage at import time; stub it, then load.
const storageArea = {
  get: async () => ({}),
  set: async () => undefined,
  remove: async () => undefined,
};
(globalThis as { chrome?: unknown }).chrome = {
  storage: { session: storageArea, local: storageArea },
  identity: { getRedirectURL: () => "https://test.invalid/" },
  runtime: { getURL: (asset: string) => `chrome-extension://test/${asset}` },
};
const { state } = await import("../src/panel/core");
const { renderClan } = await import("../src/panel/tribe");

// Minimal DOM stand-in (extension tests run without jsdom), following
// stat-panel.test.ts: renderers only create elements, set text/dataset
// and append children.
interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: FakeNode[];
  title: string;
  type: string;
  disabled: boolean;
  append(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(): void;
}

function installFakeDocument(): void {
  const fake = {
    createElement: (tag: string): FakeNode => {
      const node: FakeNode = {
        tag,
        className: "",
        textContent: "",
        dataset: {},
        style: {},
        children: [],
        title: "",
        type: "",
        disabled: false,
        append(...nodes: FakeNode[]) {
          node.children.push(...nodes);
        },
        setAttribute() {},
        addEventListener() {},
      };
      return node;
    },
  };
  (globalThis as { document?: unknown }).document = fake;
}

function findAll(node: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (pred(node)) out.push(node);
  for (const child of node.children) findAll(child, pred, out);
  return out;
}

function renderWithWarband(progress: number, claimed: boolean): FakeNode {
  installFakeDocument();
  const clan = {
    id: "c1",
    tribeId: "mossborn",
    name: "Bog Lanterns",
    bannerSeed: "c1",
    createdAt: new Date(0).toISOString(),
    memberCount: 12,
    activeMembers: 9,
    bracket: "small",
    rank: "member",
    warband: 2,
    joinedAt: new Date(0).toISOString(),
    weekPoints: 34,
    totalPoints: 210,
    goal: clanGoalView({ week: 1, progress: 0, activeMembers: 9, claimedTiers: [] }),
    warbandGoal: clanWarbandGoalView({
      week: 1,
      warband: 2,
      progress,
      activeMembers: 4,
      claimed,
    }),
  };
  state.me = { clan, profile: {} } as never;
  state.clanPanel = null;
  const card = renderClan() as unknown as FakeNode | null;
  if (!card) throw new Error("no clan card");
  return card;
}

afterEach(() => {
  state.me = null;
  state.clanPanel = null;
});

describe("warband goal claim button", () => {
  it("in progress: heading shows, no Claim button", () => {
    const card = renderWithWarband(3, false);
    expect(findAll(card, (n) => n.textContent === "Your warband")).toHaveLength(1);
    expect(findAll(card, (n) => n.dataset.action === "warband-claim")).toHaveLength(0);
  });

  it("claimable at target: Claim button shows", () => {
    const card = renderWithWarband(30, false);
    const buttons = findAll(card, (n) => n.dataset.action === "warband-claim");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe("Claim");
  });

  it("claimed: no Claim button, Claimed marker shows", () => {
    const card = renderWithWarband(30, true);
    expect(findAll(card, (n) => n.dataset.action === "warband-claim")).toHaveLength(0);
    expect(findAll(card, (n) => n.textContent.includes("Claimed")).length).toBeGreaterThan(0);
  });
});
