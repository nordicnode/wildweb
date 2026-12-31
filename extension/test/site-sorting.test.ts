import { readFileSync } from "node:fs";
import {
  decodeSiteTable,
  encodeSiteTable,
  parsePageNb,
  type SiteTable,
  siteTableHash,
} from "@wildweb/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BIOME_VOTES_KEY, biomeVoteState, recordBiomeVote } from "../src/biome-votes";
import { updateSettings } from "../src/settings";
import {
  classifySiteOnDevice,
  hasSharperSortingPermission,
  loadSortingAssets,
  readFullPageSignals,
  recordVisitVote,
  removeSharperSortingPermission,
  requestSharperSortingPermission,
  resetSortingAssetsForTests,
  siteDomainOf,
} from "../src/site-sorting";
import { rememberDenKey, WILD_KEYS_KEY } from "../src/wild-keys";
import { MemoryKeyValueStore } from "./fakes";

const tableBytes = new Uint8Array(
  readFileSync(new URL("../../data/site-table.bin", import.meta.url)),
);
const modelBytes = new Uint8Array(readFileSync(new URL("../../data/page-nb.bin", import.meta.url)));
const model = parsePageNb(modelBytes);
const bundledTable = decodeSiteTable(tableBytes);

function smallTable(entries: Array<[string, number]>): SiteTable {
  return decodeSiteTable(
    encodeSiteTable(
      entries.map(([domain, value]) => ({ hash: siteTableHash(domain), value })),
      { buildDate: 20261231, sources: 1 },
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSortingAssetsForTests();
});

describe("bundled site sorting assets (ADR-0130, ADR-0131, ADR-0135)", () => {
  it("loads the same table and page model bytes that ship in extension/public", async () => {
    const assets: Record<string, Uint8Array> = {
      "site-table.bin": tableBytes,
      "page-nb.bin": modelBytes,
    };
    vi.stubGlobal("chrome", {
      runtime: { getURL: (asset: string) => `chrome-extension://test/${asset}` },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const bytes = assets[url.split("/").pop() as string];
        return new Response(bytes ? new Uint8Array(bytes) : null);
      }),
    );
    const { table, model: loadedModel } = await loadSortingAssets();
    expect(table?.count).toBe(bundledTable.count);
    expect(table?.buildDate).toBe(bundledTable.buildDate);
    expect(loadedModel?.docs).toBe(model.docs);
    // A second call uses the cached promise, not another fetch.
    await loadSortingAssets();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it("falls back to null when the assets cannot be read", async () => {
    vi.stubGlobal("chrome", {
      runtime: { getURL: (asset: string) => `chrome-extension://test/${asset}` },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 404 })),
    );
    expect(await loadSortingAssets()).toEqual({ table: null, model: null });
  });
});

describe("classifySiteOnDevice", () => {
  const table = smallTable([
    ["quiet-heron-birding-forum.org", 11], // caverns high confidence
    ["bank-themed-shop.com", 7], // sensitive
  ]);

  it("uses the category table before page signals and name rules", async () => {
    expect(
      await classifySiteOnDevice("https://www.quiet-heron-birding-forum.org/x", {
        table,
        model,
        signals: { title: "Shop Women's Shoes & Boots Online | Free Shipping & Returns" },
      }),
    ).toEqual({
      domain: "quiet-heron-birding-forum.org",
      biome: "caverns",
      tier: "wilds",
    });
    expect(await classifySiteOnDevice("bank-themed-shop.com", { table, model })).toBeNull();
  });

  it("uses title-only page signals with the bundled model when the table has no entry", async () => {
    const site = await classifySiteOnDevice("quiet-heron-birding-forum.org", {
      table: null,
      model,
      title: "Shop Women's Shoes & Boots Online | Free Shipping & Returns",
    });
    expect(site?.biome).toBe("bazaar");
    const abstained = await classifySiteOnDevice("quiet-heron-birding-forum.org", {
      table: null,
      model,
      title: "",
    });
    expect(abstained?.biome).toBe("reef");
  });

  it("refuses a sensitive page verdict", async () => {
    expect(
      await classifySiteOnDevice("quiet-heron-birding-forum.org", {
        table: null,
        model,
        signals: { title: "", schemaTypes: ["BankOrCreditUnion"] },
      }),
    ).toBeNull();
  });

  it("uses a locked on-device vote and keeps a stable den biome above everything", async () => {
    const store = new MemoryKeyValueStore();
    const domain = "quiet-heron-birding-forum.org";
    await recordBiomeVote(store, domain, "jungle", { homepage: true }, 1);
    expect((await biomeVoteState(store, domain)).locked).toBe("jungle");
    expect(await classifySiteOnDevice(domain, { store, table, model })).toEqual({
      domain,
      biome: "caverns",
      tier: "wilds",
    });
    expect(await classifySiteOnDevice(domain, { store, table: null, model })).toEqual({
      domain,
      biome: "jungle",
      tier: "wilds",
    });

    await rememberDenKey(
      store,
      { domain, biome: "reef", tier: "wilds" },
      `wilds:${"ef".repeat(32)}`,
      1,
      "highlands",
    );
    expect(await classifySiteOnDevice(domain, { store, table, model })).toEqual({
      domain,
      biome: "highlands",
      tier: "wilds",
    });
  });

  it("keeps curated sites hand-tuned", async () => {
    expect(await classifySiteOnDevice("gist.github.com", { table, model })).toEqual({
      domain: "github.com",
      biome: "caverns",
      tier: "curated",
    });
  });

  it("reads no network while classifying with supplied assets or page signals", async () => {
    const trap = vi.fn(() => {
      throw new Error("network used");
    });
    vi.stubGlobal("fetch", trap);
    const store = new MemoryKeyValueStore();
    await classifySiteOnDevice("quiet-heron-birding-forum.org", {
      store,
      table: null,
      model,
      signals: { title: "Breaking News, Latest Headlines and Politics | The Daily Ledger" },
    });
    expect(trap).not.toHaveBeenCalled();
  });
});

describe("page votes stay on device and never store a domain", () => {
  it("records a verdict under a salted hash, homepage counts double, lock at two", async () => {
    const store = new MemoryKeyValueStore();
    const domain = "quiet-heron-birding-forum.org";
    const signals = { title: "Shop Women's Shoes & Boots Online | Free Shipping & Returns" };
    expect(await recordVisitVote(store, `https://${domain}/`, domain, signals, model, 1)).toBe(
      "bazaar",
    );
    expect(await biomeVoteState(store, domain)).toMatchObject({ locked: "bazaar", visits: 1 });
    const raw = JSON.stringify(store.data.get(BIOME_VOTES_KEY));
    expect(raw).not.toContain(domain);
    expect(raw).not.toContain("quiet");
    expect(JSON.stringify(store.data.get(WILD_KEYS_KEY) ?? null)).not.toContain(domain);
  });
});

describe("Sharper sorting opt-in and full page signals (ADR-0135)", () => {
  function stubChrome(options: { granted?: boolean; result?: unknown } = {}) {
    let granted = options.granted ?? false;
    const executeScript = vi.fn(async () => [{ result: options.result ?? null }]);
    const contains = vi.fn(async () => granted);
    const request = vi.fn(async () => {
      granted = true;
      return true;
    });
    const remove = vi.fn(async () => {
      granted = false;
      return true;
    });
    vi.stubGlobal("chrome", {
      permissions: { contains, request, remove },
      scripting: { executeScript },
    });
    return { contains, request, remove, executeScript, setGranted: (v: boolean) => (granted = v) };
  }

  it("asks for scripting + all-sites only when requested, and removes them when turned off", async () => {
    const chrome = stubChrome();
    expect(await hasSharperSortingPermission()).toBe(false);
    expect(await requestSharperSortingPermission()).toBe(true);
    expect(chrome.request).toHaveBeenCalledWith({
      permissions: ["scripting"],
      origins: ["<all_urls>"],
    });
    expect(await hasSharperSortingPermission()).toBe(true);
    await removeSharperSortingPermission();
    expect(chrome.remove).toHaveBeenCalledWith({
      permissions: ["scripting"],
      origins: ["<all_urls>"],
    });
  });

  it("reads full page metadata only when the setting is on and permission is granted", async () => {
    const store = new MemoryKeyValueStore();
    const signals = { title: "Shop shoes", priceCount: 3 };
    const chrome = stubChrome({ granted: false, result: signals });
    await updateSettings(store, { sharperSorting: true });
    expect(await readFullPageSignals(7, store)).toBeNull();
    expect(chrome.executeScript).not.toHaveBeenCalled();

    chrome.setGranted(true);
    expect(await readFullPageSignals(7, store)).toEqual(signals);
    expect(chrome.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      func: expect.any(Function),
    });

    await updateSettings(store, { sharperSorting: false });
    expect(await readFullPageSignals(7, store)).toBeNull();
    expect(chrome.executeScript).toHaveBeenCalledTimes(1);
  });

  it("returns null if the tab cannot be scripted", async () => {
    const store = new MemoryKeyValueStore();
    await updateSettings(store, { sharperSorting: true });
    stubChrome({ granted: true });
    vi.stubGlobal("chrome", {
      permissions: {
        contains: vi.fn(async () => true),
        request: vi.fn(async () => true),
        remove: vi.fn(async () => true),
      },
      scripting: {
        executeScript: vi.fn(async () => {
          throw new Error("no host permission");
        }),
      },
    });
    expect(await readFullPageSignals(7, store)).toBeNull();
  });

  it("derives the registrable domain for a vote without keeping the URL", () => {
    expect(siteDomainOf("https://blog.quiet-heron-birding-forum.org/a?b=1")).toBe(
      "quiet-heron-birding-forum.org",
    );
    expect(siteDomainOf("chrome://settings")).toBeNull();
  });
});
