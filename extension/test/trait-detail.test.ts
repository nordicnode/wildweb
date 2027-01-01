import { describe, expect, it } from "vitest";
import { traitDetail, traitDetailRows } from "../src/trait-detail";

describe("trait detail view (B-20)", () => {
  it("describes a named trait", () => {
    expect(traitDetail("warden")).toMatchInlineSnapshot(`
      {
        "effect": "Warden — When defending a den: Guard +1 and Ward +1 at battle start.",
        "kind": "Named trait",
        "source": "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.",
        "title": "Warden",
        "traitId": "warden",
      }
    `);
  });

  it("describes a type adept", () => {
    expect(traitDetail("mire-adept")).toMatchInlineSnapshot(`
      {
        "effect": "Mire Adept — Mire techniques deal 15% more damage.",
        "kind": "Type adept",
        "source": "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.",
        "title": "Mire Adept",
        "traitId": "mire-adept",
      }
    `);
  });

  it("describes a creature with no trait", () => {
    expect(traitDetail(null)).toMatchInlineSnapshot(`
      {
        "effect": "No trait yet. Hatch it again, evolve it, or bring its bond to Devoted.",
        "kind": "",
        "source": "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.",
        "title": "No trait yet",
        "traitId": null,
      }
    `);
  });

  it("treats an unknown trait id like no trait", () => {
    expect(traitDetail("not-a-trait")).toEqual(traitDetail(null));
  });

  it("lists the rows a trait block shows, without a Kind row when there is no trait", () => {
    expect(traitDetailRows("warden")).toMatchInlineSnapshot(`
      [
        {
          "label": "Trait",
          "value": "Warden",
        },
        {
          "label": "Kind",
          "value": "Named trait",
        },
        {
          "label": "Effect",
          "value": "Warden — When defending a den: Guard +1 and Ward +1 at battle start.",
        },
        {
          "label": "Where it comes from",
          "value": "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.",
        },
      ]
    `);
    expect(traitDetailRows(null)).toMatchInlineSnapshot(`
      [
        {
          "label": "Trait",
          "value": "No trait yet",
        },
        {
          "label": "Effect",
          "value": "No trait yet. Hatch it again, evolve it, or bring its bond to Devoted.",
        },
        {
          "label": "Where it comes from",
          "value": "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.",
        },
      ]
    `);
  });
});
