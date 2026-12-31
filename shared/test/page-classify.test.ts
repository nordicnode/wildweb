import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyPage,
  PAGE_CLASSES,
  PAGE_CLASSIFY_ENABLED,
  type PageClass,
  type PageSignals,
  pageTokens,
  parsePageNb,
  trainPageNb,
} from "../src/page-classify";
import { signalsFromHtml } from "../src/page-signals-html";

const modelBytes = new Uint8Array(readFileSync(new URL("../../data/page-nb.bin", import.meta.url)));
const model = parsePageNb(modelBytes);
const fixturesDir = new URL("./fixtures/pages/", import.meta.url);

describe("page-classify rules (ADR-0131)", () => {
  it("is on since S3 wired it into classifySite (ADR-0135)", () => {
    expect(PAGE_CLASSIFY_ENABLED).toBe(true);
  });

  it.each([
    ["NewsArticle", "swamp"],
    ["Product", "bazaar"],
    ["SoftwareSourceCode", "caverns"],
    ["DiscussionForumPosting", "reef"],
    ["VideoObject", "jungle"],
    ["CollegeOrUniversity", "highlands"],
    ["BankOrCreditUnion", "sensitive"],
  ] as const)("a schema.org %s page is %s on rules alone", (type, want) => {
    expect(classifyPage({ title: "", schemaTypes: [type] }, null).biome).toBe(want);
  });

  it("og:type alone is enough (+2), a generic og:type is not", () => {
    expect(classifyPage({ title: "", ogType: "product" }, null).biome).toBe("bazaar");
    expect(classifyPage({ title: "", ogType: "website" }, null).biome).toBeNull();
  });

  it("generic schema types (WebSite, Organization) score nothing", () => {
    const v = classifyPage(
      { title: "", schemaTypes: ["WebSite", "Organization", "WebPage"] },
      null,
    );
    expect(v.biome).toBeNull();
    expect(Object.values(v.scores).every((x) => x === 0)).toBe(true);
  });

  it("capped markers add up: lots of code blocks lean Caverns but never run away", () => {
    const a = classifyPage({ title: "", codeCount: 20, schemaTypes: ["TechArticle"] }, null);
    const b = classifyPage({ title: "", codeCount: 5000, schemaTypes: ["TechArticle"] }, null);
    expect(a.biome).toBe("caverns");
    expect(b.scores).toEqual(a.scores);
  });

  it("strong sensitive evidence wins even when another class edges it out", () => {
    const v = classifyPage(
      { title: "", schemaTypes: ["BankOrCreditUnion", "Product"], priceCount: 10 },
      null,
    );
    expect(v.biome).toBe("sensitive");
  });
});

describe("page-classify abstains when unsure", () => {
  it("abstains on an empty page", () => {
    expect(classifyPage({ title: "" }, model)).toMatchObject({ biome: null, confidence: 0 });
  });

  it("abstains when two classes tie", () => {
    const v = classifyPage({ title: "", schemaTypes: ["NewsArticle", "Product"] }, null);
    expect(v.biome).toBeNull();
    expect(v.confidence).toBe(0);
  });

  it("abstains on words the model has never seen", () => {
    expect(classifyPage({ title: "Qzxv Wlpm Ttrk" }, model).biome).toBeNull();
  });
});

describe("page-classify is deterministic", () => {
  const s: PageSignals = {
    title: "Rust Programming Language",
    description: "A language empowering everyone to build reliable and efficient software.",
    ogType: "website",
    schemaTypes: ["WebSite"],
    codeCount: 4,
  };

  it("gives the same verdict every time", () => {
    const a = classifyPage(s, model);
    for (let i = 0; i < 5; i++) expect(classifyPage(s, parsePageNb(modelBytes))).toEqual(a);
    expect(a.biome).toBe("caverns");
  });

  it("tokenises the same way every time, with stop words dropped and 3-grams added", () => {
    const t = pageTokens({ title: "The Shop of Shoes" });
    expect(t).toEqual(pageTokens({ title: "The Shop of Shoes" }));
    expect(t).toContain("w:shop");
    expect(t).toContain("t:sho");
    expect(t).not.toContain("w:the");
  });

  it("training is pure: same documents, same bytes; the file round-trips", () => {
    const docs = [
      { label: "swamp" as PageClass, signals: { title: "Breaking news and headlines" } },
      { label: "bazaar" as PageClass, signals: { title: "Shop shoes with free shipping" } },
    ];
    const a = trainPageNb(docs, { bucketBits: 10 });
    const b = trainPageNb(docs, { bucketBits: 10 });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const m = parsePageNb(a);
    expect(m.docs).toBe(2);
    expect(classifyPage({ title: "headlines" }, m).biome).toBe("swamp");
    expect(classifyPage({ title: "free shipping" }, m).biome).toBe("bazaar");
  });

  it("rejects a corrupt model file", () => {
    expect(() => parsePageNb(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/magic/);
    expect(() => parsePageNb(modelBytes.subarray(0, modelBytes.length - 1))).toThrow(/size/);
  });
});

describe("data/page-nb.bin", () => {
  it("is a real trained model within the size budget", () => {
    expect(modelBytes.length).toBeLessThanOrEqual(250_000);
    expect(model.classes).toBe(PAGE_CLASSES.length);
    expect(model.docs).toBeGreaterThanOrEqual(300);
    const nonZero = model.q.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    expect(nonZero).toBeGreaterThan(5000);
  });
});

describe("title-only input", () => {
  it.each([
    ["Breaking News, Latest Headlines and Politics | The Daily Ledger", "swamp"],
    ["Shop Women's Shoes & Boots Online | Free Shipping & Returns", "bazaar"],
    ["API Reference — Documentation for Developers", "caverns"],
    ["Watch Live Streams and Gaming Videos", "jungle"],
    ["Department of Physics | University of Somewhere", "highlands"],
  ] as const)("%s -> %s", (title, want) => {
    expect(classifyPage({ title }, model).biome).toBe(want);
  });
});

describe("saved fixtures and the eval set", () => {
  const labels = JSON.parse(readFileSync(new URL("labels.json", fixturesDir), "utf8")) as Record<
    string,
    PageClass
  >;

  it("extracts signals from trimmed HTML", () => {
    const s = signalsFromHtml(readFileSync(new URL("ikea.html", fixturesDir), "utf8"));
    expect(s.title).toBe("Shop Affordable Home Furnishings & Home Goods - IKEA");
    expect(s.schemaTypes).toContain("OnlineStore");
    expect(s.ogType).toBe("article");
    expect(s.priceCount).toBe(12);
    expect(s.lang).toBe("en-us");
  });

  it("gets most fixtures right and the sensitive one always", () => {
    let right = 0;
    let wrong = 0;
    for (const f of readdirSync(fixturesDir).filter((x) => x.endsWith(".html"))) {
      const name = f.replace(/\.html$/, "");
      const got = classifyPage(
        signalsFromHtml(readFileSync(new URL(f, fixturesDir), "utf8")),
        model,
      );
      if (got.biome === labels[name]) right++;
      else if (got.biome !== null) wrong++;
    }
    expect(right).toBeGreaterThanOrEqual(6);
    expect(wrong).toBeLessThanOrEqual(1);
    const bank = signalsFromHtml(readFileSync(new URL("bank-synthetic.html", fixturesDir), "utf8"));
    expect(classifyPage(bank, model).biome).toBe("sensitive");
  });

  it("keeps eval accuracy on answered pages at 85%+ with at most 35% abstaining", () => {
    const saved = JSON.parse(
      readFileSync(new URL("../../data/eval-signals.json", import.meta.url), "utf8"),
    ) as Record<string, PageSignals | null>;
    const rows = readFileSync(new URL("../../data/eval-domains.csv", import.meta.url), "utf8")
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .map((l) => l.split(",") as [string, PageClass]);
    expect(rows.length).toBeGreaterThanOrEqual(100);
    let n = 0;
    let right = 0;
    let abstain = 0;
    for (const [domain, label] of rows) {
      const s = saved[domain];
      if (!s?.title) continue;
      n++;
      const got = classifyPage(s, model).biome;
      if (got === null) abstain++;
      else if (got === label) right++;
    }
    expect(n).toBeGreaterThanOrEqual(60);
    expect(right / (n - abstain)).toBeGreaterThanOrEqual(0.85);
    expect(abstain / n).toBeLessThanOrEqual(0.35);
  });
});
