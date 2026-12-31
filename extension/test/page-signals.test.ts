import { readdirSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signalsFromHtml } from "../../shared/src/page-signals-html";
import { readPageSignals, type SignalDoc, titleOnlySignals } from "../src/page-signals";

const fixturesDir = new URL("../../shared/test/fixtures/pages/", import.meta.url);
const source = readFileSync(new URL("../src/page-signals.ts", import.meta.url), "utf8");

type FakeEl = { tag: string; attrs: Record<string, string>; text: string };

/** A tiny stand-in for Document: parses start tags and supports the selectors the extractor uses. */
function fakeDoc(html: string): SignalDoc {
  const els: FakeEl[] = [];
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of (m[2] ?? "").matchAll(/([a-z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      attrs[(a[1] ?? "").toLowerCase()] = (a[2] ?? a[3] ?? "").replace(/&amp;/g, "&");
    }
    const tag = (m[1] ?? "").toLowerCase();
    let text = "";
    if (tag === "script" || tag === "title") {
      const end = html.indexOf(`</${tag}`, (m.index ?? 0) + m[0].length);
      text = html.slice((m.index ?? 0) + m[0].length, end);
    }
    els.push({ tag, attrs, text });
  }
  const matchOne = (el: FakeEl, sel: string): boolean => {
    const m = sel.match(/^([a-z]*)(?:\[([a-z-]+)(\*=|~=|=)"([^"]*)"\])?$/);
    if (!m) throw new Error(`fake doc: unsupported selector ${sel}`);
    const [, tag, attr, op, val] = m;
    if (tag && el.tag !== tag) return false;
    if (!attr) return true;
    const v = el.attrs[attr];
    if (v === undefined) return false;
    if (op === "=") return v === val;
    if (op === "~=") return v.split(/\s+/).includes(val ?? "");
    return v.includes(val ?? "");
  };
  const title = els.find((e) => e.tag === "title")?.text.replace(/&amp;/g, "&") ?? "";
  return {
    title: title.replace(/\s+/g, " ").trim(),
    documentElement: {
      getAttribute: (n) => els.find((e) => e.tag === "html")?.attrs[n] ?? null,
    },
    querySelectorAll: (selector) =>
      els
        .filter((el) => selector.split(",").some((s) => matchOne(el, s.trim())))
        .map((el) => ({ getAttribute: (n: string) => el.attrs[n] ?? null, textContent: el.text })),
  };
}

const fixtures = readdirSync(fixturesDir).filter((f) => f.endsWith(".html"));

describe("readPageSignals on saved fixtures (ADR-0131)", () => {
  it.each(fixtures)("%s matches the offline HTML reader", (file) => {
    const html = readFileSync(new URL(file, fixturesDir), "utf8");
    const got = readPageSignals(fakeDoc(html));
    const want = signalsFromHtml(html);
    for (const key of [
      "title",
      "description",
      "ogType",
      "ogSiteName",
      "hasFeed",
      "videoCount",
      "codeCount",
      "priceCount",
      "commentCount",
      "lang",
    ] as const) {
      expect(got[key], key).toEqual(want[key]);
    }
    expect([...(got.schemaTypes ?? [])].sort()).toEqual([...(want.schemaTypes ?? [])].sort());
  });

  it("reads the store fixture's schema types, prices and language", () => {
    const s = readPageSignals(fakeDoc(readFileSync(new URL("ikea.html", fixturesDir), "utf8")));
    expect(s.schemaTypes).toContain("FurnitureStore");
    expect(s.priceCount).toBe(12);
    expect(s.lang).toBe("en-us");
  });

  it("caps marker counts and survives broken JSON-LD", () => {
    const html = `<html><head><title>x</title><script type="application/ld+json">{oops</script></head><body>${"<video></video>".repeat(500)}</body></html>`;
    const s = readPageSignals(fakeDoc(html));
    expect(s.videoCount).toBe(50);
    expect(s.schemaTypes).toEqual([]);
  });

  it("title-only path trims and caps the tab title", () => {
    expect(titleOnlySignals("  Hello \n World ")).toEqual({ title: "Hello World" });
    expect(titleOnlySignals(undefined)).toEqual({ title: "" });
    expect(titleOnlySignals("x".repeat(500)).title).toHaveLength(200);
  });
});

describe("page-signals privacy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("the extractor source uses no network, messaging or storage API", () => {
    const banned =
      /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|postMessage|localStorage|sessionStorage|indexedDB|importScripts)\b|\bchrome\.|\bbrowser\.|navigator\.|document\.cookie|import\(/;
    // Comments explain what the code must never do; check the code only.
    const code = source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(banned);
    expect(readPageSignals.toString()).not.toMatch(banned);
  });

  it("is self-contained, so it can be injected with scripting.executeScript({ func })", () => {
    const html = readFileSync(new URL("bbc-news.html", fixturesDir), "utf8");
    const doc = fakeDoc(html);
    const sandbox = vm.createContext({ doc });
    const out = vm.runInContext(`(${readPageSignals.toString()})(doc)`, sandbox);
    expect(JSON.parse(JSON.stringify(out))).toEqual(
      JSON.parse(JSON.stringify(readPageSignals(doc))),
    );
  });

  it("makes no network call when it runs", () => {
    const trap = vi.fn(() => {
      throw new Error("network call from page-signals");
    });
    vi.stubGlobal("fetch", trap);
    vi.stubGlobal("XMLHttpRequest", trap);
    vi.stubGlobal("WebSocket", trap);
    for (const f of fixtures)
      readPageSignals(fakeDoc(readFileSync(new URL(f, fixturesDir), "utf8")));
    expect(trap).not.toHaveBeenCalled();
  });
});
