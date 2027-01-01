// Prints the seeded economy and battle band numbers (ADR-0230).
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/sim-report.ts
//
// Deterministic: the same seed prints the same numbers. The ADR records a run.

import {
  compareMarketLedger,
  compareSinkProposals,
  compareStreakPatterns,
  pacingClock,
  pacingDayLine,
  runBattleBands,
  SIM_ARCHETYPES,
  simulateEconomy,
  simulateFreshPlayer,
  sweepFreshPlayers,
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
    `renown: ${sim.renown.total} total (${fmt(sim.renown.perActiveDay)}/active day, cap 60/day, ${sim.renown.cappedDays} days at cap)`,
  );
  console.log(
    `village: request shells ${sim.village.requestShells} (${fmt(sim.village.requestShells / Math.max(1, sim.activeDays))}/active day), materials spent ${sim.village.materialSpent}, donations ${sim.village.donations}`,
  );
  console.log(
    `trader: spent ${sim.trader.spent} (proposals ${sim.trader.proposalSpent}), items owned ${sim.trader.ownedItems}, sink saturated on day ${sim.sinkSaturationDay ?? "never"}`,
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
// Fresh-player pacing (ADR-0295): the first three days of a brand-new account.
for (const guarantee of [false, true]) {
  const pacing = simulateFreshPlayer({
    seed: "sim:report:v1",
    playerId: "fresh-player",
    days: 3,
    firstCatchGuaranteed: guarantee,
  });
  console.log(
    `\nFresh-player pacing (first catch guaranteed: ${guarantee}) — milestones: first action ${pacingClock(pacing.milestones.firstActionMinute)}, first scout ${pacingClock(pacing.milestones.firstScoutMinute)}, first catch ${pacingClock(pacing.milestones.firstCatchMinute)}, first egg ${pacingClock(pacing.milestones.firstEggMinute)}, first quest ${pacingClock(pacing.milestones.firstQuestClaimedMinute)}, first Shells ${pacingClock(pacing.milestones.firstShellsMinute)}; total stall ${pacing.totalStallMinutes} min`,
  );
  for (const day of pacing.perDay) {
    console.log(`  ${pacingDayLine(day)}`);
  }
  if (pacing.day1Unclaimed.length > 0) {
    console.log(
      `  day 1 unclaimed: ${pacing.day1Unclaimed
        .map((q) => `${q.id} (${q.reason}, ${q.progress}/${q.goal})`)
        .join("; ")}`,
    );
  }
}

// Repeatable Shells sink proposals (ADR-0296): before/after ledger.
console.log("\nSink proposals (seed sim:sinks:v1)");
console.log("archetype  variant                   earned  spent  end@28  end@84  sat@28  sat@84");
for (const row of compareSinkProposals({ seed: "sim:sinks:v1" })) {
  console.log(
    `${row.archetype.padEnd(10)} ${row.variant.padEnd(24)} ${String(row.shellsEarned).padStart(6)} ${String(row.shellsSpent).padStart(6)} ${String(row.shellsEnd28).padStart(7)} ${String(row.shellsEnd84).padStart(7)} ${String(row.saturationDay28 ?? "-").padStart(6)} ${String(row.saturationDay84 ?? "-").padStart(6)}`,
  );
}

// Hub market (living villages trade S3, ADR-0535): before and after the sink.
console.log("\nHub market (seed sim:market:v1)");
console.log(
  "archetype  variant   earned  spent  end@28  end@84  sat@28  sat@84  bought  sold  mktSpent  mktEarned",
);
for (const row of compareMarketLedger({ seed: "sim:market:v1" })) {
  console.log(
    `${row.archetype.padEnd(10)} ${row.variant.padEnd(8)} ${String(row.shellsEarned).padStart(6)} ${String(row.shellsSpent).padStart(6)} ${String(row.shellsEnd28).padStart(7)} ${String(row.shellsEnd84).padStart(7)} ${String(row.saturationDay28 ?? "-").padStart(6)} ${String(row.saturationDay84 ?? "-").padStart(6)} ${String(row.marketBought).padStart(7)} ${String(row.marketSold).padStart(5)} ${String(row.marketSpent).padStart(9)} ${String(row.marketEarned).padStart(10)}`,
  );
}

console.log("\nFresh-player sweep over 50 accounts (day 1)");
for (const guarantee of [false, true]) {
  for (const minutes of [10, 20, 30]) {
    const row = sweepFreshPlayers({
      players: 50,
      seed: "sim:report:sweep",
      sessionMinutes: minutes,
      firstCatchGuaranteed: guarantee,
    });
    console.log(
      `  guarantee ${String(guarantee).padEnd(5)} session ${String(minutes).padStart(2)} min: first-session catch ${pct(row.caughtInFirstSessionPct)}, day-1 catch ${pct(row.caughtOnDayOnePct)}, any day-1 quest ${pct(row.claimedDayOnePct)}, all three ${pct(row.claimedAllDayOnePct)}, median first catch ${pacingClock(row.medianFirstCatchMinute)}, median first Shells ${pacingClock(row.medianFirstShellsMinute)}, locked day-1 quests ${fmt(row.averageLockedDayOne, 2)}/3`,
    );
  }
}
