import { describe, expect, it } from "vitest";
import { simulateEconomy } from "../src/sim/economy";
import {
  compareSinkProposals,
  PROPOSAL_BAZAAR_TRADES,
  PROPOSAL_ROTATING_TITLES,
  PROPOSAL_SQUAD_TONICS,
  SINK_PROPOSALS,
} from "../src/sim/sinks";

// Repeatable Shells sink proposals (ADR-0296). The Trader alone leaves a
// grinder with ~9,500 idle Shells after 84 days; these proposal runs measure
// what closes the hoard before anyone touches the Trader's table.

describe("repeatable Shells sink proposals (ADR-0296)", () => {
  const rows = compareSinkProposals({ seed: "sinks:test:v1" });

  it("prices every proposal and keeps its capacity honest", () => {
    for (const proposal of SINK_PROPOSALS) {
      expect(proposal.price, proposal.id).toBeGreaterThan(0);
      if (proposal.capacity !== undefined) {
        expect(proposal.capacity).toBeGreaterThan(0);
      }
    }
    expect(PROPOSAL_SQUAD_TONICS.capacity).toBe(90);
    expect(PROPOSAL_ROTATING_TITLES.capacity).toBe(6);
    expect(PROPOSAL_BAZAAR_TRADES.capacity).toBeUndefined();
  });

  it("is deterministic and covers every archetype and proposal", () => {
    const again = compareSinkProposals({ seed: "sinks:test:v1" });
    expect(again).toEqual(rows);
    expect(rows).toHaveLength(3 * (1 + SINK_PROPOSALS.length));
    for (const row of rows) {
      expect(row.shellsSpent).toBeLessThanOrEqual(row.shellsEarned);
      expect(row.shellsEnd28).toBeGreaterThanOrEqual(0);
    }
  });

  it("documents the Trader-alone hoard the proposals are meant to close", () => {
    const grinder = rows.find((r) => r.archetype === "grinder" && r.variant === "none");
    expect(grinder).toBeDefined();
    expect(grinder?.saturationDay28).not.toBeNull();
    expect(grinder?.saturationDay28 as number).toBeLessThanOrEqual(28);
    expect(grinder?.shellsEnd84 as number).toBeGreaterThan(5000);
  });

  it("cuts the grinder's day-84 hoard with each finite proposal", () => {
    const base = rows.find((r) => r.archetype === "grinder" && r.variant === "none");
    const tonics = rows.find(
      (r) => r.archetype === "grinder" && r.variant === PROPOSAL_SQUAD_TONICS.id,
    );
    const titles = rows.find(
      (r) => r.archetype === "grinder" && r.variant === PROPOSAL_ROTATING_TITLES.id,
    );
    expect(tonics?.shellsEnd84 as number).toBeLessThan(base?.shellsEnd84 as number);
    expect(titles?.shellsEnd84 as number).toBeLessThan(base?.shellsEnd84 as number);
    // Squad tonics add 90 x 40 = 3,600 Shells of shelf on top of the Trader.
    expect(tonics?.shellsSpent).toBeGreaterThan(3000);
  });

  it("leaves no hoard at all with an endless proposal", () => {
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const row = rows.find(
        (r) => r.archetype === archetype && r.variant === PROPOSAL_BAZAAR_TRADES.id,
      );
      expect(row?.shellsEnd84 as number, `${archetype} hoard`).toBeLessThanOrEqual(100);
    }
  });

  it("only buys a proposal a player can afford", () => {
    const grinder = simulateEconomy({
      seed: "sinks:test:v1",
      days: 28,
      archetype: "grinder",
      sinkProposals: [PROPOSAL_SQUAD_TONICS],
    });
    const bought = grinder.trader.purchases[PROPOSAL_SQUAD_TONICS.id] ?? 0;
    expect(bought).toBeGreaterThan(0);
    expect(bought).toBeLessThanOrEqual(PROPOSAL_SQUAD_TONICS.capacity as number);
    expect(grinder.shells.spent).toBeLessThanOrEqual(grinder.shells.earned);
  });
});
