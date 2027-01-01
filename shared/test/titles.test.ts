import { describe, expect, it } from "vitest";
import {
  canEquipTitle,
  EMPTY_TITLE_FACTS,
  earnedTitleIds,
  newlyEarnedTitleIds,
  nextTitle,
  PAID_TITLE_SLUGS,
  TITLES,
  type TitleFacts,
  titleLedgerLine,
  titleNameFor,
  titleViews,
} from "../src/titles";

const NONE: TitleFacts = { ...EMPTY_TITLE_FACTS };

describe("titles and milestones (ADR-0260)", () => {
  it("a fresh trainer has earned nothing and the ledger points at the first title", () => {
    const views = titleViews(NONE);
    expect(views.every((v) => !v.earned)).toBe(true);
    expect(earnedTitleIds(views)).toEqual([]);
    const next = nextTitle(views);
    expect(next?.id).toBe("first-steps");
    expect(titleLedgerLine(views)).toBe(
      "0 of 8 titles earned. Next: First Steps — Raise a creature to level 5. (0 of 5)",
    );
  });

  it("levels, dens and a tribe earn their titles", () => {
    const views = titleViews({ ...NONE, topLevel: 10, densTaken: 1, tribePicked: 1 });
    expect(earnedTitleIds(views)).toEqual([
      "first-steps",
      "rising-star",
      "den-claimer",
      "tribe-member",
    ]);
    // Champion is next by share: 10 of 20.
    expect(nextTitle(views)?.id).toBe("champion");
  });

  it("bond and season titles stay unearned until those systems report facts", () => {
    const views = titleViews(NONE);
    expect(views.find((v) => v.id === "bonded")?.earned).toBe(false);
    expect(views.find((v) => v.id === "season-regular")?.earned).toBe(false);
    const done = titleViews({ ...NONE, topBond: 3, seasonsFinished: 1 });
    expect(done.find((v) => v.id === "bonded")?.earned).toBe(true);
    expect(done.find((v) => v.id === "season-regular")?.earned).toBe(true);
  });

  it("progress is capped at the goal and the ledger summary names the next title", () => {
    const views = titleViews({ ...NONE, topLevel: 99, densTaken: 2 });
    const champion = views.find((v) => v.id === "champion");
    expect(champion?.progress).toBe(20);
    expect(titleLedgerLine(views)).toBe(
      "4 of 8 titles earned. Next: Den Holder — Take five dens. (2 of 5)",
    );
    expect(
      titleLedgerLine(
        titleViews({ topLevel: 99, densTaken: 9, tribePicked: 1, topBond: 9, seasonsFinished: 2 }),
      ),
    ).toBe("All 8 titles earned.");
  });

  it("a title recorded in the ledger stays earned even if the facts dip", () => {
    const views = titleViews(NONE, { "den-claimer": "2027-01-01T00:00:00.000Z" });
    const den = views.find((v) => v.id === "den-claimer");
    expect(den?.earned).toBe(true);
    expect(den?.earnedAt).toBe("2027-01-01T00:00:00.000Z");
    expect(earnedTitleIds(views)).toEqual(["den-claimer"]);
  });

  it("only unrecorded earned titles are newly earned", () => {
    const views = titleViews({ ...NONE, topLevel: 5, tribePicked: 1 });
    expect(newlyEarnedTitleIds(views, [])).toEqual(["first-steps", "tribe-member"]);
    expect(newlyEarnedTitleIds(views, ["first-steps"])).toEqual(["tribe-member"]);
    expect(newlyEarnedTitleIds(views, ["first-steps", "tribe-member"])).toEqual([]);
  });

  it("equipping allows earned titles, owned Trader titles and clearing", () => {
    expect(canEquipTitle(null, [], [])).toBe(true);
    expect(canEquipTitle("rising-star", ["rising-star"], [])).toBe(true);
    expect(canEquipTitle("rising-star", [], [])).toBe(false);
    expect(canEquipTitle("bazaar-patron", [], ["bazaar-patron"])).toBe(true);
    expect(canEquipTitle("bazaar-patron", [], [])).toBe(false);
    expect(canEquipTitle("not-a-title", [], ["bazaar-patron"])).toBe(false);
    expect(PAID_TITLE_SLUGS).toContain("bazaar-patron");
    // Event titles are bought at the Trader like the other paid titles (ADR-0190).
    expect(PAID_TITLE_SLUGS).toContain("starwatcher");
    expect(canEquipTitle("starwatcher", [], ["starwatcher"])).toBe(true);
    expect(canEquipTitle("starwatcher", [], [])).toBe(false);
  });

  it("names resolve for earned and paid titles", () => {
    expect(titleNameFor("rising-star")).toBe("Rising Star");
    expect(titleNameFor("shell-collector")).toBe("Shell Collector");
    expect(titleNameFor("starwatcher")).toBe("Starwatcher");
    expect(titleNameFor("lantern-bearer")).toBe("Lantern Bearer");
    expect(titleNameFor("nope")).toBeNull();
    expect(titleNameFor(null)).toBeNull();
    expect(TITLES.every((t) => t.id === t.id.toLowerCase())).toBe(true);
  });
});
