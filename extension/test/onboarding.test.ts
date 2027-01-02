import { describe, expect, it } from "vitest";
import {
  autoSignupDue,
  EGG_TAPS,
  eggTapStage,
  helloLine,
  markWelcomeSeen,
  nextEggTaps,
  resetWelcome,
  shouldShowWelcome,
  starterSpeech,
  starterStrengthLine,
  tribeCards,
  WELCOME_KEY,
  WELCOME_SITES,
  WELCOME_VERSION,
  welcomePinLine,
} from "../src/onboarding";
import { MemoryKeyValueStore } from "./fakes";

describe("welcome flow (onboarding O8, ADR-0711)", () => {
  it("retires the intro overlay behind a new version key", async () => {
    const store = new MemoryKeyValueStore();
    // A player who saw the old overlay has no v2 record: the hello card is
    // inline and one tap, so showing it once more is the point of the key.
    store.data.set("wildweb.onboarding", { version: 1, seenAt: 1 });
    expect(WELCOME_KEY).toBe("wildweb.welcome.v2");
    expect(WELCOME_VERSION).toBe(2);
    expect(await shouldShowWelcome(store)).toBe(true);
    await markWelcomeSeen(store, 1234);
    expect(store.data.get(WELCOME_KEY)).toEqual({ version: 2, seenAt: 1234 });
    expect(await shouldShowWelcome(store)).toBe(false);
    await resetWelcome(store);
    expect(await shouldShowWelcome(store)).toBe(true);
    store.data.set(WELCOME_KEY, "garbage");
    expect(await shouldShowWelcome(store)).toBe(true);
  });

  it("does not block the panel if storage fails", async () => {
    const broken = {
      get: async () => {
        throw new Error("quota");
      },
      set: async () => undefined,
      remove: async () => undefined,
    };
    expect(await shouldShowWelcome(broken)).toBe(false);
  });

  it("greets the current site's biome, or the wilds in general off a site", () => {
    expect(helloLine("Caverns")).toBe("This site is a wild place: the Caverns.");
    expect(helloLine(null)).toBe("Every website is a wild place.");
  });

  it("shows tribe personality and the underdog bonus before the pick", () => {
    // Smallest by members (tidewalkers) is NOT the underdog here: emberclaw
    // holds under a quarter of den strength, so only its card gets the badge.
    const cards = tribeCards({
      smallestTribe: "tidewalkers",
      counts: { mossborn: 40, emberclaw: 25, tidewalkers: 9 },
      standings: [
        { tribe: "mossborn", underdog: false },
        { tribe: "emberclaw", underdog: true },
        { tribe: "tidewalkers", underdog: false },
      ],
    });
    expect(cards.map((c) => c.id)).toEqual(["mossborn", "emberclaw", "tidewalkers"]);
    expect(cards.map((c) => c.personality)).toEqual([
      "Patient, holds ground.",
      "Bold, strikes first.",
      "Quick, goes everywhere.",
    ]);
    expect(cards.map((c) => c.members)).toEqual([40, 25, 9]);
    expect(cards.filter((c) => c.underdog).map((c) => c.id)).toEqual(["emberclaw"]);
    expect(cards[1]?.bonus).toContain("Underdog right now");
    expect(cards[1]?.bonus).toContain("+1 max energy");
    expect(cards[1]?.bonus).toContain("under a quarter of the dens");
    expect(cards[2]?.bonus).toBeNull();
    expect(cards[0]?.bonus).toBeNull();
    // No counts yet (older server): cards still render, no badge invented.
    const bare = tribeCards(null);
    expect(bare.every((c) => c.members === null && !c.underdog && c.bonus === null)).toBe(true);
  });

  it("hatches in three taps on the egg itself", () => {
    expect(EGG_TAPS).toBe(3);
    expect(eggTapStage(0)).toBe("whole");
    expect(eggTapStage(1)).toBe("cracked");
    expect(eggTapStage(2)).toBe("splitting");
    expect(eggTapStage(3)).toBe("ready");
    expect(nextEggTaps(0)).toBe(1);
    expect(nextEggTaps(2)).toBe(3);
    expect(nextEggTaps(3)).toBe(3);
  });

  it("reveals one strength line and the starter's first speech", () => {
    expect(
      starterStrengthLine([
        { name: "Vigor", value: 12 },
        { name: "Bite", value: 20 },
        { name: "Guard", value: 18 },
        { name: "Wits", value: 9 },
      ]),
    ).toBe("Strong bite, steady guard.");
    expect(starterStrengthLine([{ name: "Spark", value: 7 }])).toBe("Strong spark.");
    expect(starterStrengthLine([])).toBe("Ready for its first trail.");
    expect(starterSpeech("Bognewt")).toBe("Hi! I'm Bognewt. Let's see what lives here.");
  });

  it("runs the human check once, automatically, only at the signup step", () => {
    expect(autoSignupDue({ step: "signup", configured: true, attempted: false })).toBe(true);
    expect(autoSignupDue({ step: "signup", configured: true, attempted: true })).toBe(false);
    expect(autoSignupDue({ step: "signup", configured: false, attempted: false })).toBe(false);
    expect(autoSignupDue({ step: "tribe", configured: true, attempted: false })).toBe(false);
    expect(autoSignupDue({ step: "signed-out", configured: true, attempted: false })).toBe(false);
  });

  it("points at the pin step on Chrome and the sidebar on Firefox", () => {
    expect(welcomePinLine("side-panel")).toBe("Pin Wildweb, then click it.");
    expect(welcomePinLine("sidebar")).toContain("sidebar");
    expect(welcomePinLine("none")).toContain("toolbar");
  });

  it("offers three starter sites, one per biome, as plain links", () => {
    expect(WELCOME_SITES).toHaveLength(3);
    expect(new Set(WELCOME_SITES.map((s) => s.biome)).size).toBe(3);
    for (const site of WELCOME_SITES) {
      expect(site.url).toMatch(/^https:\/\//);
      expect(site.line.length).toBeGreaterThan(0);
    }
  });
});
