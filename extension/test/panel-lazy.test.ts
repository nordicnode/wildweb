import { describe, expect, it } from "vitest";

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

// Minimal DOM stand-in (extension tests run without jsdom), following
// warband-claim.test.ts.
interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, () => void>;
  append(...nodes: FakeNode[]): void;
  addEventListener(name: string, fn: () => void): void;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    dataset: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]) {
      node.children.push(...nodes);
    },
    addEventListener(name: string, fn: () => void) {
      node.listeners[name] = fn;
    },
  };
  return node;
}
(globalThis as { document?: unknown }).document = { createElement: fakeNode };

const { setRenderer } = await import("../src/panel/core");
const { lazyView } = await import("../src/panel/lazy");

function textOf(node: FakeNode): string {
  return node.textContent + node.children.map(textOf).join("");
}

describe("lazyView (ADR-0566)", () => {
  it("draws a loading line, then the loaded module after a redraw", async () => {
    let redraws = 0;
    setRenderer(() => {
      redraws += 1;
    });
    let resolveLoad: (module: { name: string }) => void = () => undefined;
    const view = lazyView("Team", () => new Promise<{ name: string }>((r) => (resolveLoad = r)));
    const root = fakeNode("section");
    const drawn: string[] = [];
    view.renderInto(root as unknown as HTMLElement, (m) => drawn.push(m.name));
    expect(drawn).toEqual([]);
    expect(textOf(root)).toContain("Loading Team…");
    expect(root.children[0]?.dataset).toMatchObject({ lazyView: "Team", lazyState: "loading" });

    resolveLoad({ name: "team-module" });
    await Promise.resolve();
    await Promise.resolve();
    expect(redraws).toBe(1);

    const again = fakeNode("section");
    view.renderInto(again as unknown as HTMLElement, (m) => drawn.push(m.name));
    expect(drawn).toEqual(["team-module"]);
    expect(again.children).toEqual([]);
  });

  it("loads once across repeated draws while loading", async () => {
    setRenderer(() => undefined);
    let loads = 0;
    const view = lazyView("Quests", async () => {
      loads += 1;
      return { name: "quests" };
    });
    const draw = () => undefined;
    view.renderInto(fakeNode("section") as unknown as HTMLElement, draw);
    view.renderInto(fakeNode("section") as unknown as HTMLElement, draw);
    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toBe(1);
  });

  it("shows a plain error with a retry that reloads", async () => {
    let redraws = 0;
    setRenderer(() => {
      redraws += 1;
    });
    let attempts = 0;
    const view = lazyView("Trader", async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("chunk missing");
      return { name: "trader" };
    });
    const drawn: string[] = [];
    const draw = (m: { name: string }) => drawn.push(m.name);
    view.renderInto(fakeNode("section") as unknown as HTMLElement, draw);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(redraws).toBe(1);

    const errorRoot = fakeNode("section");
    view.renderInto(errorRoot as unknown as HTMLElement, draw);
    expect(drawn).toEqual([]);
    expect(textOf(errorRoot)).toContain("Trader could not load.");
    expect(errorRoot.children[0]?.dataset).toMatchObject({ lazyState: "error" });
    const retry = errorRoot.children[0]?.children[0];
    expect(retry?.textContent).toBe("Try again");
    retry?.listeners.click?.();
    expect(redraws).toBe(2);

    // The redraw after retry starts a fresh load; the next draw uses it.
    view.renderInto(fakeNode("section") as unknown as HTMLElement, draw);
    await Promise.resolve();
    await Promise.resolve();
    view.renderInto(fakeNode("section") as unknown as HTMLElement, draw);
    expect(attempts).toBe(2);
    expect(drawn).toEqual(["trader"]);
  });
});
