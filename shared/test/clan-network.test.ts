import {
  CLAN_NETWORK,
  CLAN_PING,
  CLAN_PINGS,
  clanPingDenLabel,
  clanPingLabel,
  clanPingText,
  isClanPingKind,
  isClanPingTarget,
  parseClanDenNetwork,
  strongholdStats,
} from "../src/clan-network";
import { describe, expect, it } from "vitest";

describe("clan den network and pings (ADR-0181, ADR-0182)", () => {
  it("keeps the network constants and scales stronghold guard stats by 10%", () => {
    expect(CLAN_NETWORK.bannerShareBp).toBeGreaterThan(5000);
    expect(CLAN_NETWORK.strongholdMinDens).toBe(3);
    expect(CLAN_NETWORK.strongholdStatBp).toBe(11_000);
    expect(strongholdStats({ vigor: 20, bite: 10, guard: 15, wits: 8 })).toEqual({
      vigor: 22,
      bite: 11,
      guard: 16,
      wits: 8,
    });
    // At least 1 each, floored.
    expect(strongholdStats({ vigor: 1, bite: 1, guard: 1, wits: 1 })).toEqual({
      vigor: 1,
      bite: 1,
      guard: 1,
      wits: 1,
    });
  });

  it("parses a den network payload strictly", () => {
    expect(parseClanDenNetwork(null)).toBeNull();
    expect(parseClanDenNetwork("nope")).toBeNull();
    const parsed = parseClanDenNetwork({
      clanId: "clan-1",
      clanName: "Amber Wardens",
      bannerSeed: "0123456789abcdef0123456789abcdef",
      guards: 2,
      totalGuards: 3,
      banner: true,
      nearbyDens: 4,
      stronghold: true,
    });
    expect(parsed).toMatchObject({
      clanName: "Amber Wardens",
      guards: 2,
      totalGuards: 3,
      banner: true,
      nearbyDens: 4,
      stronghold: true,
    });
    expect(parseClanDenNetwork({})).toMatchObject({
      clanId: null,
      banner: false,
      stronghold: false,
      guards: 0,
    });
  });

  it("accepts only preset ping kinds and curated or preset targets", () => {
    expect(CLAN_PINGS.map((p) => p.label)).toEqual(["Hold", "Help", "Strike"]);
    expect(isClanPingKind("help")).toBe(true);
    expect(isClanPingKind("hello")).toBe(false);
    expect(clanPingLabel("strike")).toBe("Strike");
    expect(clanPingLabel("other")).toBe("Call");
    expect(CLAN_PING.cooldownMs).toBe(10 * 60 * 1000);
    expect(CLAN_PING.hourlyPerClan).toBe(6);
    expect(CLAN_PING.ringSize).toBe(50);
    for (const biome of ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"] as const) {
      expect(isClanPingTarget("den", clanPingDenLabel(biome))).toBe(true);
    }
    expect(isClanPingTarget("den", "My house")).toBe(false);
    expect(isClanPingTarget("landmark", "Ashen Spire")).toBe(true);
    expect(isClanPingTarget("landmark", "free text please")).toBe(false);
    expect(isClanPingTarget("landmark", "https://example.com")).toBe(false);
    expect(isClanPingTarget("other", "Ashen Spire")).toBe(false);
    expect(
      clanPingText({ clanName: "Amber Wardens", kind: "hold", target: "Ashen Spire" }),
    ).toBe("The Amber Wardens call Hold at Ashen Spire.");
  });
});
