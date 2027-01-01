import { describe, expect, it } from "vitest";
import { simulateEconomy } from "../src/sim/economy";
import {
  compareSinkProposals,
  PROPOSAL_BAZAAR_TRADES,
  PROPOSAL_ROTATING_TITLES,
  PROPOSAL_SQUAD_TONICS,
} from "../src/sim/sinks";

// Backlog B-25 (ADR-0420): the recommendation matrix for a repeatable Shells
// sink. The Trader's shelf is finite, so a regular player banks Shells from
// about day 33 and a grinder from day 21; of the three candidate sinks the
// Bazaar material trade is the only one that closes the hoard on every
// lifestyle, squad tonics cut it by about half, and rotating titles barely
// move it. The numbers are the same seed the ADR records.

const SEED = "sim:sinks:b25:v1";
const ARCHETYPES = ["casual", "regular", "grinder"] as const;

describe("Shells repeatable sink matrix (B-25, ADR-0420)", () => {
  const rows = compareSinkProposals({ seed: SEED });

  it("records the Trader-alone hoard at day 84 for every lifestyle", () => {
    const hoard = (archetype: (typeof ARCHETYPES)[number]) =>
      rows.find((r) => r.archetype === archetype && r.variant === "none")?.shellsEnd84 as number;
    expect(hoard("casual")).toBeGreaterThanOrEqual(500);
    expect(hoard("regular")).toBeGreaterThanOrEqual(3000);
    expect(hoard("grinder")).toBeGreaterThanOrEqual(8000);
  });

  it("ranks the candidates the same way for the regular and grinder player", () => {
    for (const archetype of ["regular", "grinder"] as const) {
      const idle = (variant: string) =>
        rows.find((r) => r.archetype === archetype && r.variant === variant)?.shellsEnd84 as number;
      expect(idle("none"), `${archetype} none`).toBeGreaterThan(idle(PROPOSAL_ROTATING_TITLES.id));
      expect(idle(PROPOSAL_ROTATING_TITLES.id)).toBeGreaterThan(idle(PROPOSAL_SQUAD_TONICS.id));
      expect(idle(PROPOSAL_SQUAD_TONICS.id)).toBeGreaterThan(idle(PROPOSAL_BAZAAR_TRADES.id));
    }
  });

  it("recommends the Bazaar trade: it closes the hoard on every lifestyle", () => {
    for (const archetype of ARCHETYPES) {
      const row = rows.find(
        (r) => r.archetype === archetype && r.variant === PROPOSAL_BAZAAR_TRADES.id,
      );
      expect(row?.shellsEnd84 as number, `${archetype} hoard`).toBeLessThanOrEqual(100);
    }
  });

  it("holds the Bazaar trade's pick at every price from 10 to 60 Shells", () => {
    for (const price of [10, 15, 20, 30, 45, 60]) {
      for (const archetype of ARCHETYPES) {
        const sim = simulateEconomy({
          seed: SEED,
          days: 84,
          archetype,
          sinkProposals: [{ id: PROPOSAL_BAZAAR_TRADES.id, price }],
        });
        expect(sim.shells.end, `${archetype} at ${price}`).toBeLessThanOrEqual(100);
      }
    }
  });

  it("closes the hoard with all three stacked too", () => {
    for (const archetype of ARCHETYPES) {
      const sim = simulateEconomy({
        seed: SEED,
        days: 84,
        archetype,
        sinkProposals: [PROPOSAL_SQUAD_TONICS, PROPOSAL_ROTATING_TITLES, PROPOSAL_BAZAAR_TRADES],
      });
      expect(sim.shells.end, `${archetype} stacked`).toBeLessThanOrEqual(100);
    }
  });

  it("flags that the Bazaar trade is also a materials faucet", () => {
    const baseline = simulateEconomy({ seed: SEED, days: 84, archetype: "grinder" });
    const traded = simulateEconomy({
      seed: SEED,
      days: 84,
      archetype: "grinder",
      sinkProposals: [PROPOSAL_BAZAAR_TRADES],
    });
    const bought = traded.trader.purchases[PROPOSAL_BAZAAR_TRADES.id] ?? 0;
    expect(bought).toBeGreaterThanOrEqual(400);
    // The trade converts Shells into materials but the sim counts only foraged
    // and den-yielded materials today: the trade's 1:1 materials are extra, so
    // the sink only closes both hoards once materials have a sink of their own.
    expect(traded.materials.gained).toBe(baseline.materials.gained);
  });
});
