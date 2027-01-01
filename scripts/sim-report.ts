// Prints the seeded economy and battle band numbers (ADR-0230).
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/sim-report.ts
//
// Deterministic: the same seed prints the same numbers. The ADR records a run.

import {
  compareStreakPatterns,
  runBattleBands,
  SIM_ARCHETYPES,
  simulateEconomy,
} from "../shared/src/sim/index";

const ARCHETYPES = ["casual", "regular", "grinder"] as const;
const DAYS = Number(process.argv[2] ?? 28);

const fmt = (n: number, digits = 1): string => n.toFixed(digits);
const pct = (n: number): string => `${fmt(n * 100, 1)}%`;

console.log(`Economy simulation — ${DAYS} days per archetype, seed "sim:report:v1"`);
for (const archetype of ARCHETYPES) {
  const sim = simulateEconomy({ seed: "sim:report:v1", days: DAYS, archetype });
  const a = SIM_ARCHETYPES[archetype];
  console.log(
    `\n=== ${archetype} (sessions ${a.sessionsPerDay}/day, dens ${a.dens} x ${a.guardsPerDen} guards)`,
  );
  console.log(
    `energy: available ${sim.energy.available}, spent ${sim.energy.spent} (${pct(sim.energy.usedPct)}), ${fmt(sim.energy.perActiveDay)} per active day`,
  );
  console.log(
    `shells: earned ${sim.shells.earned} (${fmt(sim.shells.earnedPerActiveDay)}/active day, max day ${sim.shells.maxDayEarned}), spent ${sim.shells.spent} (${fmt(sim.shells.spentPerActiveDay)}/active day), end ${sim.shells.end}`,
  );
  console.log(
    `  by source: ${Object.entries(sim.shells.bySource)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}`,
  );
  console.log(`materials: ${sim.materials.gained} (${fmt(sim.materials.perActiveDay)}/active day)`);
  console.log(
    `tp: total ${sim.tp.earned} from battles ${sim.tp.fromBattles}, level-ups ${sim.tp.fromLevelUps}, quests ${sim.tp.fromQuests}, tonics ${sim.tp.fromTonics}; wasted at cap ${sim.tp.wastedAtCap}; filled on day ${sim.tp.filledOnDay ?? "never"}`,
  );
  console.log(
    `den yield: ${sim.denYield.shells} shells + ${sim.denYield.material} materials over ${sim.days} days, avg tier ${fmt(sim.denYield.averageTier, 2)}`,
  );
  console.log(
    `trader: spent ${sim.trader.spent}, items owned ${sim.trader.ownedItems}, sink saturated on day ${sim.sinkSaturationDay ?? "never"}`,
  );
  const purchases = Object.entries(sim.trader.purchases);
  if (purchases.length > 0) {
    console.log(
      `  bought: ${purchases
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([k, v]) => `${k}×${v}`)
        .join(", ")}`,
    );
  }
}

const bands = runBattleBands({ seed: "sim:report:v1", battlesPerTier: 240, pairedBattles: 200 });
console.log("\nBattle bands (seed sim:report:v1)");
for (const tier of bands.tiers) {
  console.log(`  ${tier.id}: attacker win rate ${pct(tier.rate)} (${tier.wins}/${tier.battles})`);
}
console.log(`  newcomer: ${pct(bands.newcomerRate)}`);
console.log(
  `  species: ${bands.species.map((r) => `${r.id} ${pct(r.rate)} (${r.battles})`).join(", ")}`,
);
console.log(
  `  types: ${bands.types.map((r) => `${r.id} ${pct(r.rate)} (${r.battles})`).join(", ")}`,
);
console.log(
  `  home advantage: away ${pct(bands.home.awayRate)} -> home ${pct(bands.home.homeRate)} (delta ${fmt(bands.home.delta * 100)}pp, n=${bands.home.battles})`,
);
console.log(
  `  paid training: base ${pct(bands.paid.baseRate)} -> paid ${pct(bands.paid.paidRate)} (delta ${fmt(bands.paid.delta * 100)}pp, n=${bands.paid.battles})`,
);

// Streak fairness (Backlog B-27, ADR-0430): what one missed day costs, and a one-day grace.
console.log("\nStreak fairness (seed sim:streak:v1, 56 days)");
console.log(
  "pattern              no-grace bonuses/shells  resets loss | 1-grace bonuses/shells  gain",
);
for (const row of compareStreakPatterns({ seed: "sim:streak:v1", days: 56 })) {
  console.log(
    `${row.pattern.padEnd(20)} ${String(row.noGrace.bonuses).padStart(4)} / ${String(row.noGrace.bonusShells).padStart(4)}          ${String(row.noGrace.resets).padStart(3)} ${String(row.noGrace.worstLoss).padStart(4)} | ${String(row.oneGrace.bonuses).padStart(4)} / ${String(row.oneGrace.bonusShells).padStart(4)}      +${row.gainShells}`,
  );
}
