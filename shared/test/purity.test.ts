import { describe, expect, it } from "vitest";
import battleV2ChallengeSource from "../src/battle/v2/challenge.ts?raw";
import battleV2ContentSource from "../src/battle/v2/content.ts?raw";
import battleV2DenSource from "../src/battle/v2/den.ts?raw";
import battleV2EngineSource from "../src/battle/v2/engine.ts?raw";
import battleV2FieldSource from "../src/battle/v2/field.ts?raw";
import battleV2IndexSource from "../src/battle/v2/index.ts?raw";
import battleV2LoadoutSource from "../src/battle/v2/loadout.ts?raw";
import battleV2OrdersSource from "../src/battle/v2/orders.ts?raw";
import battleV2PassivesSource from "../src/battle/v2/passives.ts?raw";
import battleV2RulesSource from "../src/battle/v2/rules.ts?raw";
import battleV2StatusesSource from "../src/battle/v2/statuses.ts?raw";
import battleV2TechniquesSource from "../src/battle/v2/techniques.ts?raw";
import battleSource from "../src/battle.ts?raw";
import challengeSource from "../src/challenge.ts?raw";
import clansSource from "../src/clans.ts?raw";
import constantsSource from "../src/constants.ts?raw";
import composeSource from "../src/creature-compose.ts?raw";
import genomeSource from "../src/creature-genome.ts?raw";
import paletteSource from "../src/creature-palette.ts?raw";
import partsSource from "../src/creature-parts.ts?raw";
import qualitySource from "../src/creature-quality.ts?raw";
import skeletonSource from "../src/creature-skeleton.ts?raw";
import creatureStatsSource from "../src/creature-stats.ts?raw";
import variantsSource from "../src/creature-variants.ts?raw";
import denKeySource from "../src/den-key.ts?raw";
import domainsSource from "../src/domains.ts?raw";
import encounterSource from "../src/encounter.ts?raw";
import energySource from "../src/energy.ts?raw";
import indexSource from "../src/index.ts?raw";
import onboardingSource from "../src/onboarding.ts?raw";
import publicSuffixSource from "../src/public-suffix.ts?raw";
import questsSource from "../src/quests.ts?raw";
import rngSource from "../src/rng.ts?raw";
import simBattleBandsSource from "../src/sim/battle-bands.ts?raw";
import simEconomySource from "../src/sim/economy.ts?raw";
import simIndexSource from "../src/sim/index.ts?raw";
import simPacingSource from "../src/sim/pacing.ts?raw";
import simSinksSource from "../src/sim/sinks.ts?raw";
import simStreakSource from "../src/sim/streak.ts?raw";
import speciesSource from "../src/species.ts?raw";
import speciesStatsSource from "../src/species-stats.ts?raw";
import speciesStatsRulesSource from "../src/species-stats-rules.ts?raw";
import starterSource from "../src/starter.ts?raw";
import statsBridgeSource from "../src/stats-bridge.ts?raw";
import tendSource from "../src/tend.ts?raw";
import typesSource from "../src/types.ts?raw";
import wildDailySource from "../src/wild-daily.ts?raw";
import blightSource from "../src/world/blight.ts?raw";
import bustleSource from "../src/world/bustle.ts?raw";
import clockSource from "../src/world/clock.ts?raw";
import worldIndexSource from "../src/world/index.ts?raw";
import pulseSource from "../src/world/pulse.ts?raw";
import worldSpawnSource from "../src/world/spawn.ts?raw";
import weatherSource from "../src/world/weather.ts?raw";
import worldmapSource from "../src/worldmap.ts?raw";

const sources: Record<string, string> = {
  "battle.ts": battleSource,
  "battle/v2/challenge.ts": battleV2ChallengeSource,
  "battle/v2/content.ts": battleV2ContentSource,
  "battle/v2/den.ts": battleV2DenSource,
  "battle/v2/engine.ts": battleV2EngineSource,
  "battle/v2/field.ts": battleV2FieldSource,
  "battle/v2/index.ts": battleV2IndexSource,
  "battle/v2/loadout.ts": battleV2LoadoutSource,
  "battle/v2/orders.ts": battleV2OrdersSource,
  "battle/v2/passives.ts": battleV2PassivesSource,
  "battle/v2/rules.ts": battleV2RulesSource,
  "battle/v2/statuses.ts": battleV2StatusesSource,
  "battle/v2/techniques.ts": battleV2TechniquesSource,
  "challenge.ts": challengeSource,
  "clans.ts": clansSource,
  "constants.ts": constantsSource,
  "creature-compose.ts": composeSource,
  "creature-genome.ts": genomeSource,
  "creature-palette.ts": paletteSource,
  "creature-parts.ts": partsSource,
  "creature-quality.ts": qualitySource,
  "creature-skeleton.ts": skeletonSource,
  "creature-stats.ts": creatureStatsSource,
  "creature-variants.ts": variantsSource,
  "den-key.ts": denKeySource,
  "domains.ts": domainsSource,
  "encounter.ts": encounterSource,
  "energy.ts": energySource,
  "index.ts": indexSource,
  "onboarding.ts": onboardingSource,
  "public-suffix.ts": publicSuffixSource,
  "quests.ts": questsSource,
  "rng.ts": rngSource,
  "sim/battle-bands.ts": simBattleBandsSource,
  "sim/economy.ts": simEconomySource,
  "sim/index.ts": simIndexSource,
  "sim/streak.ts": simStreakSource,
  "sim/pacing.ts": simPacingSource,
  "sim/sinks.ts": simSinksSource,
  "species.ts": speciesSource,
  "species-stats.ts": speciesStatsSource,
  "species-stats-rules.ts": speciesStatsRulesSource,
  "starter.ts": starterSource,
  "stats-bridge.ts": statsBridgeSource,
  "tend.ts": tendSource,
  "types.ts": typesSource,
  "wild-daily.ts": wildDailySource,
  "worldmap.ts": worldmapSource,
  "world/blight.ts": blightSource,
  "world/bustle.ts": bustleSource,
  "world/clock.ts": clockSource,
  "world/index.ts": worldIndexSource,
  "world/pulse.ts": pulseSource,
  "world/spawn.ts": worldSpawnSource,
  "world/weather.ts": weatherSource,
};

describe("shared/ stays portable", () => {
  const entries = Object.entries(sources);

  it("has source files to check", () => {
    expect(entries.length).toBeGreaterThanOrEqual(5);
    for (const [name, source] of entries) {
      expect(source.length, name).toBeGreaterThan(0);
    }
  });

  it("imports no DOM globals", () => {
    const forbidden =
      /\b(window|document|navigator|localStorage|sessionStorage|chrome|HTMLElement)\b/;
    for (const [name, source] of entries) {
      expect(source, name).not.toMatch(forbidden);
    }
  });

  it("imports no Node-only APIs", () => {
    const forbidden =
      /(from\s+["']node:[^"']+["']|from\s+["'](fs|path|crypto|os|http|https|child_process|worker_threads)["']|\brequire\s*\(|\bprocess\.|\bBuffer\b|__dirname|__filename)/;
    for (const [name, source] of entries) {
      expect(source, name).not.toMatch(forbidden);
    }
  });

  it("re-exports the full shared surface from index", () => {
    for (const moduleName of [
      "./battle/v2",
      "./clans",
      "./constants",
      "./creature-compose",
      "./creature-genome",
      "./creature-palette",
      "./creature-parts",
      "./creature-skeleton",
      "./creature-stats",
      "./domains",
      "./encounter",
      "./energy",
      "./onboarding",
      "./quests",
      "./rng",
      "./species",
      "./species-stats",
      "./species-stats-rules",
      "./stats-bridge",
      "./public-suffix",
      "./types",
      "./wild-daily",
      "./world",
    ]) {
      expect(indexSource).toContain(`export * from "${moduleName}"`);
    }
  });
});
