import { describe, expect, it } from "vitest";
import { BIOME_IDS } from "../src/constants";
import { materialPrice } from "../src/materials";
import { TRADER, traderGoods } from "../src/trader";
import type { BiomeId } from "../src/types";
import { villageFor, villageSeed } from "../src/village";
import {
  isVillageRequestKind,
  REQUEST_KINDS,
  requestFor,
  VILLAGE_REQUEST_CAPS,
  VILLAGE_REQUEST_RENOWN,
} from "../src/village-requests";

// Village requests (living villages C9, reasons.md slice 2, ADR-0537): one
// request per village per UTC day from the day seed and den key alone, three
// families, every reward below Trader value, and no domain anywhere.

const DAY = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

function keys(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `wilds:${String(i).padStart(64, "0").slice(0, 64)}`,
  );
}

describe("village requests (ADR-0537)", () => {
  it("is deterministic per day, village and biome and varies across days", () => {
    const key = keys(1)[0] as string;
    const a = requestFor(DAY, key, "swamp");
    const b = requestFor(DAY, key, "swamp");
    expect(b).toEqual(a);
    const nextDay = requestFor("ffffffffffffffffffffffffffffffff", key, "swamp");
    expect(nextDay.id).not.toBe(a.id);
    const other = requestFor(DAY, keys(2)[1] as string, "swamp");
    expect(other.id).not.toBe(a.id);
  });

  it("derives the request from the den key only, never storing a domain or URL", () => {
    const key = "wilds:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    for (const biome of BIOME_IDS) {
      const request = requestFor(DAY, key, biome as BiomeId);
      const text = JSON.stringify(request);
      expect(text).not.toContain("http");
      expect(text).not.toContain("wilds:");
      expect(text).not.toContain(key);
      expect(request.villageId).toBe(villageFor(key, biome as BiomeId).id);
      expect(request.villageName).toBe(villageFor(key, biome as BiomeId).name);
      expect(request.line).toContain(request.villageName);
    }
  });

  it("covers the three families and keeps every reward below Trader value", () => {
    const cheapestGood = Math.min(...traderGoods().map((good) => good.price));
    const seen = new Set<string>();
    const daySeeds = Array.from({ length: 60 }, (_, i) => i.toString(16).padStart(32, "0"));
    for (const daySeed of daySeeds) {
      for (const key of keys(5)) {
        const request = requestFor(daySeed, key, "bazaar");
        seen.add(request.kind);
        expect(isVillageRequestKind(request.kind)).toBe(true);
        expect(REQUEST_KINDS).toContain(request.kind);
        expect(request.shells).toBeGreaterThanOrEqual(10);
        expect(request.shells).toBeLessThanOrEqual(18);
        expect(request.shells).toBeLessThan(cheapestGood);
        expect(request.shells).toBeLessThan(TRADER.maxPrice);
        expect(request.renown).toBe(VILLAGE_REQUEST_RENOWN);
        if (request.kind === "delivery") {
          expect(request.materialCount).toBe(2);
          expect(materialPrice(request.material)).toBeGreaterThan(0);
          expect(request.bonusMaterial).toBe(villageFor(key, "bazaar").speciality);
          expect(request.shells).toBeLessThan(35);
        } else {
          expect(request.speciesId).toBe(villageFor(key, "bazaar").patron);
        }
      }
    }
    expect([...seen].sort()).toEqual([...REQUEST_KINDS].sort());
  });

  it("asks for another biome's material most of the time", () => {
    let delivery = 0;
    let otherBiome = 0;
    const local = new Set(["brass", "silk"]);
    for (let i = 0; i < 400; i++) {
      const daySeed = i.toString(16).padStart(32, "0");
      const request = requestFor(daySeed, keys(1)[0] as string, "bazaar");
      if (request.kind !== "delivery") {
        continue;
      }
      delivery += 1;
      if (!local.has(request.material)) {
        otherBiome += 1;
      }
    }
    expect(delivery).toBeGreaterThan(50);
    expect(otherBiome / delivery).toBeGreaterThan(0.55);
    expect(otherBiome / delivery).toBeLessThan(0.85);
  });

  it("keeps the economy caps from the request data", () => {
    expect(VILLAGE_REQUEST_CAPS).toEqual({
      perDay: 5,
      perVillagePerDay: 1,
      donationShellsPerDay: 50,
    });
    expect(villageSeed("wilds:" + "a".repeat(64))).toMatch(/^[0-9a-f]{64}$/);
  });
});
