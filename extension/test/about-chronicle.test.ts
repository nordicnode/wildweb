import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHRONICLE_EMPTY, type ChronicleEntry } from "@wildweb/shared";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_API_URL, demoResponse } from "../shots/demo-api";
import { renderAboutCredits, renderPrivacyPolicy } from "../src/about-credits";
import { chronicleWhen, renderChronicleCard } from "../src/chronicle-card";
import { renderHerdLine } from "../src/herd-line";

// Minimal DOM stand-in (the extension tests run without jsdom, like
// stat-panel.test.ts): the renderers only create elements, set text/dataset
// and append children or text nodes.
interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  href: string;
  target: string;
  rel: string;
  type: string;
  disabled: boolean;
  listeners: Record<string, (() => void)[]>;
  append(...nodes: (FakeNode | string)[]): void;
  addEventListener(name: string, fn: () => void): void;
  click(): void;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    dataset: {},
    children: [],
    href: "",
    target: "",
    rel: "",
    type: "",
    disabled: false,
    listeners: {},
    append(...nodes) {
      for (const child of nodes) {
        node.children.push(
          typeof child === "string" ? { ...fakeNode("#text"), textContent: child } : child,
        );
      }
    },
    addEventListener(name, fn) {
      node.listeners[name] = [...(node.listeners[name] ?? []), fn];
    },
    click() {
      for (const fn of node.listeners.click ?? []) fn();
    },
  };
  return node;
}

const originalDocument = globalThis.document;
function installFakeDom(): void {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => fakeNode(tag),
    createTextNode: (text: string) => ({ ...fakeNode("#text"), textContent: text }),
  };
}
afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
});

function walk(node: FakeNode, out: FakeNode[] = []): FakeNode[] {
  out.push(node);
  for (const child of node.children) walk(child, out);
  return out;
}
function textOf(node: FakeNode): string {
  return node.textContent + node.children.map(textOf).join("");
}
function asFake(node: HTMLElement): FakeNode {
  return node as unknown as FakeNode;
}

describe("About credits", () => {
  it("names all five sources with licence links", () => {
    installFakeDom();
    const block = asFake(renderAboutCredits());
    const text = textOf(block);
    for (const name of [
      "Cloudflare Radar",
      "UT1 blacklists",
      "Wikidata",
      "IMO",
      "NOAA SWPC",
      "CC BY-NC 4.0",
      "CC BY-SA 4.0",
      "CC0",
      "not endorsed by NOAA",
    ]) {
      expect(text, name).toContain(name);
    }
    const links = walk(block).filter((n) => n.tag === "a");
    const hrefs = links.map((n) => n.href);
    expect(hrefs).toContain("https://creativecommons.org/licenses/by-nc/4.0/");
    expect(hrefs).toContain("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(hrefs).toContain("https://creativecommons.org/publicdomain/zero/1.0/");
    expect(hrefs).toContain("https://www.imo.net/");
    expect(hrefs).toContain("https://www.swpc.noaa.gov/products/planetary-k-index");
    for (const link of links) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener");
      expect(link.dataset.creditLink).toBeTruthy();
    }
    // The older About hooks survive on the paragraphs.
    const hooks = walk(block).flatMap((n) => Object.keys(n.dataset));
    expect(hooks).toContain("trafficCredits");
    expect(hooks).toContain("eventCredits");
    expect(hooks).toContain("siteCredits");
  });

  it("states per-source licences, never a blanket BY-SA table (ADR-0702)", () => {
    installFakeDom();
    const text = textOf(asFake(renderAboutCredits()));
    // Radar is CC BY-NC: it cannot be relicensed BY-SA, so the merged table
    // must not be claimed under one licence. Each source keeps its own.
    expect(text).not.toContain("shared under");
    expect(text).toContain("Each source keeps its own licence");
    expect(text).toContain("Radar parts are non-commercial only");
    expect(text).toContain("ranks from the Tranco list (CC BY-SA 4.0)");
    // The policy draft and store listing must match the ruling: per-source
    // licences in the policy, no promised purchases while NC data ships.
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const policy = readFileSync(path.join(root, "docs/privacy-policy-draft.md"), "utf8");
    expect(policy).not.toContain("site table is shared under");
    expect(policy).toContain("not offered under a single licence");
    expect(policy).toContain("no purchases are offered while Radar data is part of it");
    const listing = readFileSync(path.join(root, "docs/store/edge-listing.md"), "utf8");
    expect(listing).not.toContain("Cosmetic-only purchases may come later");
    expect(listing).toContain("no purchases are offered while non-commercial data sources");
  });

  it("links each owed source itself, with its own licence beside it (task #59)", () => {
    installFakeDom();
    const block = asFake(renderAboutCredits());
    const links = walk(block).filter((n) => n.tag === "a");
    const bySlug = new Map(links.map((n) => [n.dataset.creditLink, n]));
    // Each of the five owed credits is a link to the source itself, not
    // only to its licence page.
    expect(bySlug.get("radar")?.href).toBe("https://radar.cloudflare.com/about");
    expect(bySlug.get("radar")?.textContent).toBe("Cloudflare Radar");
    expect(bySlug.get("ut1")?.href).toBe("https://dsi.ut-capitole.fr/blacklists/");
    expect(bySlug.get("ut1")?.textContent).toBe("UT1 blacklists");
    expect(bySlug.get("wikidata")?.href).toBe("https://www.wikidata.org/");
    expect(bySlug.get("wikidata")?.textContent).toBe("Wikidata");
    expect(bySlug.get("imo")?.href).toBe("https://www.imo.net/");
    expect(bySlug.get("noaa")?.href).toBe("https://www.swpc.noaa.gov/products/planetary-k-index");
    // And each licence sits beside the source it belongs to, so a swap
    // (Radar under BY-SA, say) fails here rather than shipping.
    const text = textOf(block);
    expect(text).toContain("Cloudflare Radar (CC BY-NC 4.0)");
    expect(text).toContain("UT1 blacklists by Université Toulouse Capitole (CC BY-SA 4.0)");
    expect(text).toContain("Wikidata (CC0)");
    expect(text).toContain("Source: IMO");
    expect(text).toContain("NOAA SWPC planetary K-index data (public domain");
  });

  it("keeps the privacy link hidden while no policy URL is set", () => {
    installFakeDom();
    const pending = asFake(renderPrivacyPolicy(""));
    expect(pending.tag).toBe("p");
    expect(pending.dataset.privacyLink).toBe("pending");
    expect(textOf(pending)).toBe("Privacy policy: published before the public launch.");
    const link = asFake(renderPrivacyPolicy("https://example.invalid/privacy"));
    expect(link.tag).toBe("a");
    expect(link.href).toBe("https://example.invalid/privacy");
    expect(link.dataset.privacyLink).toBe("");
  });
});

const NOW = Date.UTC(2027, 0, 2, 12);
const entry = (id: number, kind: ChronicleEntry["kind"], text: string): ChronicleEntry => ({
  id,
  kind,
  text,
  biome: "caverns",
  tribe: null,
  createdAt: NOW - id * 3_600_000,
});

describe("Chronicle card (ADR-0185)", () => {
  it("renders rows with kind hooks and a Read older button that pages", () => {
    installFakeDom();
    let older = 0;
    const card = asFake(
      renderChronicleCard({
        state: {
          status: "ready",
          entries: [entry(3, "herd", "A herd arrived."), entry(2, "den_flip", "A den flipped.")],
          nextBefore: 2,
        },
        now: NOW,
        onReadOlder: () => older++,
        onRetry: () => undefined,
      }),
    );
    expect(card.dataset.chronicle).toBe("");
    const rows = walk(card).filter((n) => n.dataset.chronicleRow !== undefined);
    expect(rows.map((n) => n.dataset.chronicleRow)).toEqual(["herd", "den_flip"]);
    expect(textOf(card)).toContain("A herd arrived.");
    const button = walk(card).find((n) => n.dataset.chronicleOlder !== undefined);
    expect(button?.textContent).toBe("Read older");
    button?.click();
    expect(older).toBe(1);
  });

  it("shows the shared empty copy, and no Read older at the end", () => {
    installFakeDom();
    const empty = asFake(
      renderChronicleCard({
        state: { status: "ready", entries: [], nextBefore: null },
        now: NOW,
        onReadOlder: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(textOf(empty)).toContain(CHRONICLE_EMPTY);
    const end = asFake(
      renderChronicleCard({
        state: { status: "ready", entries: [entry(1, "first", "First!")], nextBefore: null },
        now: NOW,
        onReadOlder: () => undefined,
        onRetry: () => undefined,
      }),
    );
    expect(walk(end).some((n) => n.dataset.chronicleOlder !== undefined)).toBe(false);
    expect(textOf(end)).toContain("whole Chronicle");
  });

  it("says what to do next when signed out, loading or failed", () => {
    installFakeDom();
    const render = (state: Parameters<typeof renderChronicleCard>[0]["state"]) =>
      asFake(
        renderChronicleCard({
          state,
          now: NOW,
          onReadOlder: () => undefined,
          onRetry: () => undefined,
        }),
      );
    expect(textOf(render({ status: "signed-out" }))).toContain("Sign in to read the Chronicle");
    expect(textOf(render({ status: "loading" }))).toContain("Fetching the Chronicle");
    const failed = render({ status: "error" });
    expect(textOf(failed)).toContain("try again");
    expect(walk(failed).some((n) => n.dataset.chronicleRetry !== undefined)).toBe(true);
  });

  it("ages lines in plain words, never a raw date", () => {
    expect(chronicleWhen(NOW - 30_000, NOW)).toBe("just now");
    expect(chronicleWhen(NOW - 12 * 60_000, NOW)).toBe("12 min ago");
    expect(chronicleWhen(NOW - 5 * 3_600_000, NOW)).toBe("5 h ago");
    expect(chronicleWhen(NOW - 26 * 3_600_000, NOW)).toBe("yesterday");
    expect(chronicleWhen(NOW - 4 * 24 * 3_600_000, NOW)).toBe("4 days ago");
    expect(chronicleWhen(NOW - 40 * 24 * 3_600_000, NOW)).toBe("5 weeks ago");
  });
});

describe("herd line on the site card (ADR-0185)", () => {
  const herd = {
    species: "glowmoth",
    from: "swamp" as const,
    to: "caverns" as const,
    until: NOW + 3_600_000,
  };
  it("shows one plain line while a herd is passing through", () => {
    installFakeDom();
    const line = renderHerdLine([herd], "caverns", NOW);
    expect(line).not.toBeNull();
    const fake = asFake(line as HTMLElement);
    expect(fake.dataset.herd).toBe("caverns");
    expect(textOf(fake)).toContain("A herd of Glowmoth is passing through");
  });
  it("renders nothing with no herd, the wrong biome, or an expired herd", () => {
    installFakeDom();
    expect(renderHerdLine(undefined, "caverns", NOW)).toBeNull();
    expect(renderHerdLine([], "caverns", NOW)).toBeNull();
    expect(renderHerdLine([herd], "reef", NOW)).toBeNull();
    expect(renderHerdLine([herd], "caverns", herd.until)).toBeNull();
  });
});

describe("shots demo Chronicle", () => {
  it("pages with before and empties for a new player", () => {
    const first = demoResponse("GET", `${DEMO_API_URL}/chronicle?limit=20`, NOW).body as {
      entries: ChronicleEntry[];
      nextBefore: number | null;
    };
    expect(first.entries.length).toBeGreaterThan(0);
    expect(first.nextBefore).not.toBeNull();
    const older = demoResponse(
      "GET",
      `${DEMO_API_URL}/chronicle?before=${first.nextBefore}&limit=20`,
      NOW,
    ).body as { entries: ChronicleEntry[]; nextBefore: number | null };
    expect(older.entries.every((e) => e.id < (first.nextBefore as number))).toBe(true);
    expect(older.nextBefore).toBeNull();
    const empty = demoResponse("GET", `${DEMO_API_URL}/chronicle`, NOW, { empty: true }).body as {
      entries: ChronicleEntry[];
    };
    expect(empty.entries).toEqual([]);
  });
});
