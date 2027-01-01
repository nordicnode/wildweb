import { CHRONICLE_EMPTY, CHRONICLE_KINDS, parseChronicleEntries } from "@wildweb/shared";
import { describe, expect, it } from "vitest";

describe("the Chronicle model (ADR-0185)", () => {
  it("parses valid rows and drops malformed ones", () => {
    const rows = parseChronicleEntries([
      {
        id: 2,
        kind: "herd",
        text: "A herd of Glowmoths is crossing into the Reef.",
        biome: "reef",
        tribe: null,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 1,
        kind: "den_flip",
        text: "Mossborn took a Swamp den.",
        biome: "swamp",
        tribe: "mossborn",
        createdAt: 1_690_000_000_000,
      },
      { id: 3, kind: "bogus", text: "x", biome: null, tribe: null, createdAt: 1 },
      { id: 4, kind: "herd", text: "", biome: "reef", tribe: null, createdAt: 1 },
      { id: 5, kind: "herd", text: "Fine.", biome: "atlantis", tribe: "nobody", createdAt: 5_000 },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ id: 2, kind: "herd", biome: "reef", tribe: null });
    expect(rows[1]).toMatchObject({ id: 1, kind: "den_flip", biome: "swamp", tribe: "mossborn" });
    expect(rows[2]).toMatchObject({ id: 5, biome: null, tribe: null });
    expect(parseChronicleEntries("nope")).toEqual([]);
    expect(CHRONICLE_KINDS).toContain("herd");
  });

  it("gives the UI a plain-words empty state with no ids or jargon", () => {
    expect(CHRONICLE_EMPTY.length).toBeGreaterThan(20);
    expect(CHRONICLE_EMPTY).toMatch(/^[A-Z].*\.$/);
    expect(CHRONICLE_EMPTY).not.toMatch(/https?:\/\/|wilds:|null|undefined/);
  });
});
