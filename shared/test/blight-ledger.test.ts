import {
  HEART_LEDGER_EMPTY,
  HEART_LEDGER_NO_CHAPTERS,
  type HeartLedger,
  heartLedgerChapterLine,
  heartLedgerModel,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

// The Blight story ledger (ADR-0280): plain-words lines for the Heart history
// and the season story chapters.

function ledger(overrides: Partial<HeartLedger> = {}): HeartLedger {
  return {
    week: 2974,
    seasonStartWeek: 2972,
    chapters: [],
    hearts: [],
    ...overrides,
  };
}

describe("heart ledger view-model", () => {
  it("starts with plain-words empty states", () => {
    const model = heartLedgerModel(ledger());
    expect(model.empty).toBe(HEART_LEDGER_EMPTY);
    expect(model.emptyChapters).toBe(HEART_LEDGER_NO_CHAPTERS);
    expect(model.rows).toEqual([]);
    expect(model.chapters).toEqual([]);
    expect(model.seasonLine).toBe("Season story: no chapters yet (Blight week 2974).");
  });

  it("describes a live Heart: HP, damage by tribe, top clan and my part", () => {
    const model = heartLedgerModel(
      ledger({
        hearts: [
          {
            id: 7,
            week: 2974,
            cell: 10,
            biome: "caverns",
            maxHp: 300,
            hp: 120,
            placedAt: "2027-01-04T00:00:00.000Z",
            defeatedAt: null,
            cleared: false,
            damage: 180,
            tribes: [
              { tribe: "mossborn", damage: 100, strikers: 2 },
              { tribe: "emberclaw", damage: 80, strikers: 1 },
            ],
            clans: [{ clanName: "Fern Wardens", damage: 100 }],
            myDamage: 12,
            myStrikes: 2,
            brokenByTribe: null,
            brokenByMe: false,
            region: null,
            chapter: null,
          },
        ],
      }),
    );
    expect(model.seasonLine).toBe(
      "Season story: no chapters yet (Blight week 2974).",
    );
    const row = model.rows[0];
    expect(row?.title).toBe("Heart of the Caverns");
    expect(row?.state).toBe("Still beating: 120 / 300 HP.");
    expect(row?.tribesLine).toBe("Mossborn 100 · Emberclaw 80");
    expect(row?.clansLine).toBe("Top clan: Fern Wardens (100).");
    expect(row?.mine).toBe("You dealt 12 damage in 2 strikes.");
    expect(row?.brokenLine).toBeNull();
    expect(row?.regionLine).toBeNull();
    expect(row?.chapterLine).toBeNull();
    expect(row?.broken).toBe(false);
  });

  it("describes a broken Heart: who broke it, the name it was given and its chapter", () => {
    const model = heartLedgerModel(
      ledger({
        chapters: [
          {
            chapter: 1,
            heartId: 3,
            week: 2972,
            biome: "swamp",
            region: "Mirefen",
            clanName: "Fern Wardens",
            brokenByTribe: "mossborn",
            defeatedAt: "2027-01-01T10:00:00.000Z",
          },
        ],
        hearts: [
          {
            id: 3,
            week: 2972,
            cell: 5,
            biome: "swamp",
            maxHp: 300,
            hp: 0,
            placedAt: "2026-12-29T00:00:00.000Z",
            defeatedAt: "2027-01-01T10:00:00.000Z",
            cleared: true,
            damage: 300,
            tribes: [{ tribe: "mossborn", damage: 300, strikers: 3 }],
            clans: [{ clanName: "Fern Wardens", damage: 300 }],
            myDamage: 300,
            myStrikes: 4,
            brokenByTribe: "mossborn",
            brokenByMe: true,
            region: "Mirefen",
            chapter: 1,
          },
        ],
      }),
    );
    expect(model.seasonLine).toBe(
      "Season story: 1 chapter so far this season (Blight week 2974).",
    );
    const row = model.rows[0];
    expect(row?.state).toBe("Broken, and the land around it is clear.");
    expect(row?.brokenLine).toBe("The breaking blow was yours.");
    expect(row?.regionLine).toBe("The land was named Mirefen.");
    expect(row?.chapterLine).toBe("Season story, chapter 1.");
    expect(row?.broken).toBe(true);
    expect(model.chapters[0]).toBe(
      "Chapter 1: the Heart of the Swamp fell at Mirefen, broken by the Mossborn tribe; the Fern Wardens clan named the land.",
    );
  });

  it("names another tribe's breaking blow and keeps hearts newest first", () => {
    const model = heartLedgerModel(
      ledger({
        hearts: [
          {
            id: 1,
            week: 2973,
            cell: 1,
            biome: "reef",
            maxHp: 300,
            hp: 300,
            placedAt: null,
            defeatedAt: null,
            cleared: false,
            damage: 0,
            tribes: [],
            clans: [],
            myDamage: 0,
            myStrikes: 0,
            brokenByTribe: null,
            brokenByMe: false,
            region: null,
            chapter: null,
          },
          {
            id: 2,
            week: 2974,
            cell: 2,
            biome: "jungle",
            maxHp: 300,
            hp: 0,
            placedAt: null,
            defeatedAt: "2027-01-02T00:00:00.000Z",
            cleared: false,
            damage: 300,
            tribes: [],
            clans: [],
            myDamage: 0,
            myStrikes: 0,
            brokenByTribe: "tidewalkers",
            brokenByMe: false,
            region: null,
            chapter: 2,
          },
        ],
      }),
    );
    expect(model.rows.map((r) => r.id)).toEqual([2, 1]);
    expect(model.rows[0]?.brokenLine).toBe(
      "The Tidewalkers tribe struck the breaking blow.",
    );
    // A Heart that is broken but not yet cleared says so.
    expect(model.rows[0]?.state).toBe("Broken. The land clears at the next pulse.");
    expect(model.rows[0]?.brokenLine).toContain("breaking blow");
  });

  it("builds a chapter line without a region or a tribe", () => {
    expect(
      heartLedgerChapterLine({
        chapter: 3,
        heartId: 9,
        week: 2974,
        biome: "bazaar",
        region: null,
        clanName: null,
        brokenByTribe: null,
        defeatedAt: null,
      }),
    ).toBe("Chapter 3: the Heart of the Bazaar fell.");
  });
});
