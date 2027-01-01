import { describe, expect, it } from "vitest";
import {
  closeTileOfCell,
  denCell,
  MAP_CELL_COUNT,
  MAP_CLOSE_COLS,
  MAP_CLOSE_TILE_COUNT,
  MAP_FLAG_CONTESTED,
  MAP_FLAG_FLIPPED,
  MAP_SCORE_BLIGHT,
  MAP_SCORE_CONTESTED,
  MAP_SCORE_FLIPPED,
  MAP_SCORE_STRONGHOLD,
  MAP_SCORE_TIER,
  mapBits,
  mapKeyPrefix,
  mapScore,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapVillagePage,
  parseMapWorldFile,
  settlementClassFor,
} from "../src/map-scale";

describe("map scale geometry and rank (ADR-0132)", () => {
  it("maps dens into the fixed 64x40 cell grid deterministically", () => {
    expect(MAP_CELL_COUNT).toBe(2560);
    expect(MAP_CLOSE_TILE_COUNT).toBe(MAP_CLOSE_COLS * 10);
    const a = denCell("github.com", "caverns");
    expect(a).not.toBeNull();
    expect(denCell("github.com", "caverns")).toBe(a);
    expect(denCell("github.com", "reef")).not.toBe(a);
    expect(denCell("unknown.example", null)).toBeNull();
    for (const cell of [0, 63, 64, 2559]) {
      const tile = closeTileOfCell(cell);
      expect(tile.index).toBe(tile.ty * MAP_CLOSE_COLS + tile.tx);
      expect(tile.tx).toBeGreaterThanOrEqual(0);
      expect(tile.ty).toBeLessThan(10);
    }
  });

  it("builds the 31-bit tie-break and 48-bit roster prefix deterministically", () => {
    const bits = mapBits("github.com");
    expect(Number.isInteger(bits)).toBe(true);
    expect(bits).toBeGreaterThanOrEqual(0);
    expect(bits).toBeLessThan(2 ** 31);
    expect(mapBits("github.com")).toBe(bits);
    expect(mapBits("youtube.com")).not.toBe(bits);
    for (const key of ["github.com", `wilds:${"ab".repeat(32)}`]) {
      expect(mapKeyPrefix(key)).toMatch(/^[0-9a-f]{12}$/);
      expect(mapKeyPrefix(key)).toBe(mapKeyPrefix(key));
    }
    expect(mapKeyPrefix("github.com")).not.toBe(mapKeyPrefix("youtube.com"));
  });

  it("ranks higher terms above lower ones, with map_bits as the separate tie-break", () => {
    const base = mapScore({
      blightHeart: false,
      contested: false,
      flippedRecently: false,
      stronghold: false,
      tier: 0,
      hoursHeld: 0,
    });
    expect(base).toBe(0);
    expect(MAP_SCORE_BLIGHT).toBeGreaterThan(
      MAP_SCORE_CONTESTED + MAP_SCORE_FLIPPED + MAP_SCORE_STRONGHOLD + 3 * MAP_SCORE_TIER + 72,
    );
    const low = mapScore({
      blightHeart: false,
      contested: false,
      flippedRecently: false,
      stronghold: false,
      tier: 0,
      hoursHeld: 72,
    });
    const higherTier = mapScore({
      blightHeart: false,
      contested: false,
      flippedRecently: false,
      stronghold: false,
      tier: 1,
      hoursHeld: 0,
    });
    expect(higherTier).toBeGreaterThan(low);
    const stronghold = mapScore({
      blightHeart: false,
      contested: false,
      flippedRecently: false,
      stronghold: true,
      tier: 0,
      hoursHeld: 72,
    });
    const contested = mapScore({
      blightHeart: false,
      contested: true,
      flippedRecently: false,
      stronghold: false,
      tier: 3,
      hoursHeld: 72,
    });
    expect(contested).toBeGreaterThan(stronghold);
    const blight = mapScore({
      blightHeart: true,
      contested: false,
      flippedRecently: false,
      stronghold: false,
      tier: 0,
      hoursHeld: 0,
    });
    expect(blight).toBe(MAP_SCORE_BLIGHT);
    expect(
      mapScore({
        blightHeart: false,
        contested: true,
        flippedRecently: true,
        stronghold: true,
        tier: 3,
        hoursHeld: 99,
      }),
    ).toBe(
      MAP_SCORE_CONTESTED + MAP_SCORE_FLIPPED + MAP_SCORE_STRONGHOLD + 3 * MAP_SCORE_TIER + 72,
    );
  });

  it("raises settlement classes at thresholds and lowers only below 80%", () => {
    expect(settlementClassFor(1)).toBe(0);
    expect(settlementClassFor(2)).toBe(0);
    expect(settlementClassFor(3)).toBe(1);
    expect(settlementClassFor(12)).toBe(1);
    expect(settlementClassFor(13)).toBe(2);
    expect(settlementClassFor(60)).toBe(2);
    expect(settlementClassFor(61)).toBe(3);
    expect(settlementClassFor(400)).toBe(4);
    // Hysteresis: a city stays a city down to 320, a village down to 11.
    expect(settlementClassFor(320, 4)).toBe(4);
    expect(settlementClassFor(319, 4)).toBe(3);
    expect(settlementClassFor(11, 2)).toBe(2);
    expect(settlementClassFor(10, 2)).toBe(1);
    expect(settlementClassFor(2, 1)).toBe(0);
    expect(settlementClassFor(0, 4)).toBe(0);
  });
});

describe("map wire parsers", () => {
  const clans = ["11111111-1111-4111-8111-111111111111"];
  const key = `wilds:${"ab".repeat(32)}`;

  it("accepts the compact world, close, village and owners shapes", () => {
    const world = parseMapWorldFile({
      v: 1,
      clans,
      c: [[5, 3, 1, 2, 0, 0, 1, 1, MAP_FLAG_CONTESTED]],
      tv: Array.from({ length: MAP_CLOSE_TILE_COUNT }, () => 0),
    });
    expect(world?.c[0]?.[0]).toBe(5);
    const close = parseMapCloseTile({
      v: 1,
      tx: 0,
      ty: 0,
      ver: 2,
      clans,
      c: [
        [
          0,
          1,
          1,
          0,
          0,
          null,
          0,
          0,
          MAP_FLAG_FLIPPED,
          2,
          [[key, 0, 2, 0, MAP_FLAG_CONTESTED]],
          [[mapKeyPrefix(key), 0, 2]],
        ],
      ],
    });
    expect(close?.c[0]?.[10][0]?.[0]).toBe(key);
    const village = parseMapVillagePage({
      v: 1,
      cell: 0,
      ward: 0,
      ver: 2,
      total: 1,
      clans,
      d: [[key, 0, 2, 0, 0]],
    });
    expect(village?.d).toHaveLength(1);
    const owners = parseMapCuratedOwners({ v: 1, d: [["github.com", 1, 2]] });
    expect(owners?.d[0]).toEqual(["github.com", 1, 2]);
  });

  it("rejects malformed files instead of trusting server JSON", () => {
    expect(parseMapWorldFile(null)).toBeNull();
    expect(parseMapWorldFile({ v: 2, clans: [], c: [], tv: [] })).toBeNull();
    expect(
      parseMapWorldFile({
        v: 1,
        clans: [],
        c: [[0, 1, 0, 0, 0, 0, 0, 0, 0]],
        tv: [],
      }),
    ).toBeNull();
    expect(
      parseMapCloseTile({
        v: 1,
        tx: 0,
        ty: 0,
        ver: 1,
        clans: [],
        c: [[0, 1, 0, 0, 0, null, 0, 0, 0, 1, [["not-a-key", 0, 0, null, 0]], null]],
      }),
    ).toBeNull();
    expect(parseMapCloseTile({ v: 1, tx: 99, ty: 0, ver: 1, clans: [], c: [] })).toBeNull();
    expect(
      parseMapVillagePage({ v: 1, cell: 0, ward: -1, ver: 1, total: 0, clans: [], d: [] }),
    ).toBeNull();
    expect(parseMapCuratedOwners({ v: 1, d: [[key, 0, 0]] })).toBeNull();
    expect(parseMapCuratedOwners({ v: 1, d: [["github.com", 3, 0]] })).toBeNull();
  });
});
