import type { ClanDenNetwork } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  clanBannerLine,
  clanNetworkLines,
  clanStrongholdLine,
  pingSentNotice,
  pingTargetOptions,
} from "../src/clan-network";

const NETWORK: ClanDenNetwork = {
  clanId: "clan-1",
  clanName: "Amber Wardens",
  bannerSeed: "0123456789abcdef0123456789abcdef",
  guards: 2,
  totalGuards: 3,
  banner: true,
  nearbyDens: 3,
  stronghold: true,
};

describe("clan den network text helpers (ADR-0181, ADR-0182)", () => {
  it("describes the banner and stronghold in plain words", () => {
    expect(clanBannerLine(NETWORK)).toBe(
      "The Amber Wardens fly their banner here (2 of 3 guards).",
    );
    expect(clanStrongholdLine(NETWORK)).toBe(
      "Stronghold: the Amber Wardens hold 3 dens nearby, so their guards defend 10% harder here.",
    );
    expect(clanNetworkLines(NETWORK)).toHaveLength(2);
    expect(clanBannerLine({ ...NETWORK, banner: false, clanName: null })).toBeNull();
    expect(clanStrongholdLine({ ...NETWORK, stronghold: false })).toBeNull();
    expect(clanNetworkLines(null)).toEqual([]);
    expect(clanBannerLine({ ...NETWORK, guards: 1, totalGuards: 1 })).toBe(
      "The Amber Wardens fly their banner here (1 of 1 guard).",
    );
  });

  it("offers only own guarded dens and named landmarks as ping targets, once each", () => {
    const options = pingTargetOptions(
      [
        { biome: "swamp" },
        { biome: "swamp" },
        { biome: "reef" },
      ],
      [{ name: "Ashen Spire" }, { name: "Ashen Spire" }, { name: "Amber Reach" }],
    );
    expect(options).toEqual([
      { kind: "den", label: "Swamp den", text: "My swamp den" },
      { kind: "den", label: "Reef den", text: "My reef den" },
      { kind: "landmark", label: "Ashen Spire", text: "Ashen Spire" },
      { kind: "landmark", label: "Amber Reach", text: "Amber Reach" },
    ]);
    expect(pingTargetOptions([], null)).toEqual([]);
    expect(pingSentNotice("strike", "Ashen Spire")).toBe("Call sent: Strike at Ashen Spire.");
  });
});
