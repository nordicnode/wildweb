import type { WorldEventRecord } from "@wildweb/shared";
import {
  activeEventPackages,
  BLIGHT,
  biomeTitleProgress,
  buildDex,
  catchChanceFactor,
  catchSeed,
  claimableSlot,
  createRng,
  ENCOUNTER,
  encodeGenes,
  eventDropGrantKey,
  eventDropHits,
  eventTagsFor,
  eventTitanbornOdds,
  firstWildReady,
  genomeTypes,
  grantVariant,
  isCreatureSpeciesId,
  isWildDenKey,
  phaseAtHour,
  rollCatch,
  rollCaughtStats,
  rollWorldSpawn,
  scaleCatchXp,
  slotStartMs,
  validateGenome,
  weatherAt,
  whereToFindText,
  wildGenomeSeed,
  wildTraining,
  XP_AWARDS,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { awardBondSafely } from "./bond";
import { noteClan } from "./clans";
import { genomeHasVariant, noteDexTierSafely } from "./dex";
import { errorResponse } from "./errors";
import { grantSquadXpSafely } from "./progress";
import { noteQuest } from "./quests";
import type { GameRepository } from "./repository";
import { noteRenown } from "./seasons";
import type { ControlSource } from "./tribes";
import { attemptBucketKey, type DenTargets, denTargetError } from "./wild-sites";
import type { PulseSource } from "./world";

// Wild encounters (M3-3, ADR-0030). The extension shows a spawn it computed on the
// device; a catch sends only the site (ADR-0043: verified, then keyed and dropped)
// and optionally the slot it saw. The Worker recomputes the spawn from the
// authenticated player id, the site key, its own
// clock and the stored World Pulse of that hour (ADR-0034: the pulse seed and the
// biome's phase and weather), so a client cannot conjure a creature that did not
// spawn for it. The catch itself is rolled from GAME_SEED, which the client never has.
//
// Guaranteed first wild creature (onboarding v2 O3, ADR-0127): while the account
// has hatched and never caught a wild creature (`profiles.first_catch_at` is null,
// read here, never taken from the client), the spawn roll fills an empty hour with
// an easy creature of the site's biome and the catch always succeeds. attempt_catch
// re-checks it under the profile lock, so it happens exactly once per account.

export interface EncounterRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  resolveGameSeed: (env: AppEnv["Bindings"]) => string;
  denTargets: DenTargets;
  pulses: PulseSource;
  /** Weekly biome control (ADR-0160); absent means no control bonus. */
  control?: ControlSource | undefined;
  now: () => number;
}

/** Attempt rows only serve the one-attempt rule and today's cap (ADR-0030). */
export const ENCOUNTER_ATTEMPT_RETENTION_MS = 48 * 60 * 60 * 1000;

async function readBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface EventDropNotice {
  eventId: string;
  packageId: string;
  materialId: string;
  name: string;
  /** Material balance after the drop. */
  balance: number;
}

/**
 * One event package drop for a caught creature (ADR-0191): the highest-priority
 * active package with a drop is rolled once from the catch seed; the grant is
 * idempotent and capped by the package's maxPerEvent. Best effort: a failed
 * grant never fails the catch.
 */
async function grantEventDrop(
  repository: GameRepository,
  userId: string,
  seed: string,
  events: readonly WorldEventRecord[] | undefined,
  nowMs: number,
): Promise<EventDropNotice | null> {
  for (const entry of activeEventPackages(events, nowMs)) {
    const drop = entry.package.drop;
    if (!drop) {
      continue;
    }
    const roll = createRng(`${seed}:eventdrop:${entry.package.id}`).nextFloat();
    if (!eventDropHits(drop, roll)) {
      return null;
    }
    try {
      const count = await repository.countEventGrants(userId, entry.event.id, drop.material);
      if (count >= drop.maxPerEvent) {
        return null;
      }
      const granted = await repository.grantEventReward({
        userId,
        grantKey: eventDropGrantKey(entry.event.id, drop.material, count),
        eventId: entry.event.id,
        itemId: drop.material,
        quantity: 1,
        now: nowMs,
      });
      if (granted.outcome === "granted" || granted.outcome === "already_granted") {
        return {
          eventId: entry.event.id,
          packageId: entry.package.id,
          materialId: drop.material,
          name: entry.package.material?.name ?? drop.material,
          balance: granted.balance,
        };
      }
    } catch {
      console.error(JSON.stringify({ level: "error", event: "event_drop_failed" }));
    }
    return null;
  }
  return null;
}

export function registerEncounterRoutes(app: Hono<AppEnv>, ctx: EncounterRouteContext): void {
  app.post("/encounter/catch", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const requestedSlot = body?.slot;
    if (requestedSlot !== undefined && !Number.isSafeInteger(requestedSlot)) {
      return errorResponse(c, 400, "bad_request", "slot must be an integer");
    }

    const nowMs = ctx.now();
    const slot = claimableSlot(nowMs, requestedSlot as number | undefined);
    if (slot === null) {
      return errorResponse(c, 404, "no_spawn", "That encounter has moved on");
    }

    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const target = await ctx.denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const den = target.den;

    // Whether this account is still owed its first wild creature: the server's own
    // record only. Best effort: if the read fails, the catch keeps the normal odds.
    let firstWild = false;
    try {
      firstWild = firstWildReady(await repository.getProfile(userId));
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "first_wild_read_failed",
          name: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }

    // Only pulses from the stored window count; without the slot's pulse nobody
    // (client included) can have computed its spawn.
    const pulse = await ctx.pulses.forHour(repository, slot, nowMs);
    if (!pulse) {
      return errorResponse(c, 404, "no_spawn", "The wilds are still stirring");
    }
    // Spawns are seeded by the site key (ADR-0043), which the device can compute
    // for a wild site before any action; the den key is the server's own.
    // A site lure (ADR-0146) tilts the rarity bands for as long as it runs.
    const lure = await repository.getLure(den.key, nowMs);
    const spawn = rollWorldSpawn({
      playerId: userId,
      denKey: den.siteKey,
      biome: den.biome,
      pulse,
      ...(lure ? { lure: lure.tiers } : {}),
      firstWild,
    });
    if (!spawn) {
      return errorResponse(c, 404, "no_spawn", "No creature here right now");
    }
    // The genome is the Worker's own computation (ADR-0038), never the client's.
    // It is checked with the shared validator before it can be stored.
    const problems = validateGenome(spawn.genome);
    if (problems.length > 0 || spawn.genome.body !== spawn.speciesId) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "invalid_wild_genome",
          problems: problems.join("; "),
        }),
      );
      return errorResponse(c, 500, "internal_error", "That creature could not be created");
    }

    const gameSeed = ctx.resolveGameSeed(c.env);
    const seed = catchSeed(gameSeed, userId, den.key, slot);
    // Genes, temperament and level come from the same seed as the genome
    // (ADR-0040), so everyone who meets this animal meets the same one.
    const training = wildTraining(
      wildGenomeSeed(pulse.seed, den.siteKey, spawn.slot),
      spawn.rarity,
    );
    // Past the day's full-odds wild actions, catch odds taper (never zero).
    const factor = await ctx.denTargets.rewardFactor(repository, userId, den, nowMs);
    const blightFactor = spawn.blighted ? BLIGHT.catchChanceFactor : 1;
    // The tribe that controls this biome catches 10% better there (ADR-0160).
    const control = ctx.control ? await ctx.control.current(repository, nowMs) : null;
    const profile = control ? await repository.getProfile(userId) : null;
    const controlFactor = catchChanceFactor(control, profile?.tribeId ?? null, den.biome);
    const guaranteed = spawn.firstWild === true;
    // The first wild creature is always caught (ADR-0127); every other catch keeps its odds.
    const caught =
      guaranteed || rollCatch(seed, spawn.rarity, blightFactor * factor * controlFactor);
    // Eclipse weather (E1, ADR-0122): a caught wild creature can be Titanborn.
    // The roll uses the secret catch seed; the client never knows it.
    let genome = spawn.genome;
    const titanbornOdds = eventTitanbornOdds(pulse.state.events, den.biome);
    if (caught && titanbornOdds > 0 && createRng(`${seed}:titanborn`).nextFloat() < titanbornOdds) {
      genome = grantVariant(genome, "titanborn", "titan");
    }
    const result = await repository.attemptCatch({
      userId,
      // The attempt row names a biome and a 16-bit bucket, never the site (ADR-0043).
      denKey: await attemptBucketKey(gameSeed, den.key, den.biome),
      slotStart: slotStartMs(slot),
      speciesId: spawn.speciesId,
      rarity: spawn.rarity,
      genome,
      caught,
      stats: rollCaughtStats(seed, spawn.speciesId),
      training: {
        genes: encodeGenes(training.genes),
        temperament: training.temperament,
        xp: training.xp,
      },
      blighted: spawn.blighted === true,
      ...(guaranteed ? { firstWild: true } : {}),
      cost: ENCOUNTER.catchCost,
      now: nowMs,
      dailyCap: ENCOUNTER.dailyAttemptCap,
      rosterCap: ENCOUNTER.rosterCap,
    });

    switch (result.outcome) {
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "already_attempted":
        return errorResponse(c, 409, "already_attempted", "You already tried to catch this one");
      case "daily_cap":
        return errorResponse(c, 409, "catch_cap", "Daily catch attempts used up");
      case "roster_full":
        return errorResponse(c, 409, "roster_full", "Your roster is full");
      case "insufficient_energy":
        return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
      case "first_wild_claimed":
        // Two first catches raced; the other one won. The panel refreshes /me.
        return errorResponse(
          c,
          409,
          "first_wild_claimed",
          "Your first creature is already on your team",
        );
      default: {
        // Quest counters (ADR-0100): the spawn the Worker itself recomputed, after
        // the database accepted the attempt.
        await noteQuest(repository, userId, nowMs, {
          kind: "catch",
          caught: result.outcome === "caught",
          biome: den.biome,
          wilds: isWildDenKey(den.key),
          phase: phaseAtHour(den.biome, slot),
          weather: weatherAt(pulse, den.biome).id,
          types: genomeTypes(spawn.genome) ?? [],
          rarity: spawn.rarity,
          shiny: spawn.genome.shiny === true,
          blighted: spawn.blighted === true,
          events: eventTagsFor(pulse.state.events, den.biome),
        });
        if (result.outcome === "caught") {
          await noteClan(repository, userId, nowMs, "catch");
          // Dex tiers (ADR-0165): from the Worker's own genome and pulse.
          await noteDexTierSafely(repository, {
            userId,
            speciesId: spawn.speciesId,
            variant: genomeHasVariant(genome),
            night: phaseAtHour(den.biome, slot) === "night",
            weather: weatherAt(pulse, den.biome).id,
            now: nowMs,
          });
          await noteRenown(repository, userId, nowMs, "catch", ctx.control);
        } else {
          await noteRenown(repository, userId, nowMs, "catchEscaped", ctx.control);
        }
        // Event package drop (ADR-0191): a caught creature can drop the active
        // event's material, rolled from the same secret seed as the catch and
        // capped per event. The grant key makes it one-time in Postgres.
        const eventDrop =
          result.outcome === "caught"
            ? await grantEventDrop(repository, userId, seed, pulse.state.events, nowMs)
            : null;
        // The partner earns XP for every attempt, and the healthy team at home
        // earns camp XP alongside it (ADR-0040, ADR-0140); best effort. A
        // creature caught by this very attempt was not at camp for it.
        const xpSource = result.outcome === "caught" ? "catchCaught" : "catchEscaped";
        await grantSquadXpSafely(
          repository,
          userId,
          xpSource,
          {
            // A Scarce species pays half the catch XP (ADR-0109).
            amount:
              spawn.abundance === "scarce"
                ? scaleCatchXp(XP_AWARDS[xpSource].xp, "scarce")
                : undefined,
            excludeIds:
              result.outcome === "caught" && result.creature ? [result.creature.id] : undefined,
            nowMs,
          },
          () => console.error(JSON.stringify({ level: "error", event: "award_progress_failed" })),
        );
        // Catching together builds bond with the partner (ADR-0175); best effort.
        await awardBondSafely(
          repository,
          {
            userId,
            now: nowMs,
            source: result.outcome === "caught" ? "catchCaught" : "catchEscaped",
            targets: [{ partner: true }],
          },
          () => console.error(JSON.stringify({ level: "error", event: "award_bond_failed" })),
        );
        return c.json({
          outcome: result.outcome,
          denKey: den.key,
          biome: den.biome,
          speciesId: spawn.speciesId,
          rarity: spawn.rarity,
          genome,
          blighted: spawn.blighted === true,
          // The player's guaranteed first wild creature (ADR-0127): the panel celebrates it.
          firstWild: guaranteed && result.outcome === "caught",
          slot,
          creature: result.creature,
          energy: result.energy,
          energyUpdatedAt: result.energyUpdatedAt,
          ...(eventDrop !== null ? { eventDrop } : {}),
        });
      }
    }
  });

  app.get("/me/dex", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const rows = await repository.listDex(userId);
    // Today's pulse gives the where-to-find hints (weather, phase, abundance, ADR-0166).
    const pulse = await ctx.pulses.current(repository, ctx.now()).catch(() => null);
    // Founders and every base species (ADR-0038); ids this build does not know are ignored.
    const known = rows.filter((row) => isCreatureSpeciesId(row.speciesId));
    const byId = new Map(known.map((row) => [row.speciesId, row]));
    const entries = buildDex(
      known.filter((row) => row.timesSeen > 0).map((row) => row.speciesId),
      known.filter((row) => row.timesCaught > 0 || row.owned > 0).map((row) => row.speciesId),
    ).map((entry) => {
      const row = byId.get(entry.speciesId);
      return {
        ...entry,
        timesSeen: row?.timesSeen ?? 0,
        timesCaught: row?.timesCaught ?? 0,
        owned: row?.owned ?? 0,
        variant: row?.variant ?? false,
        night: row?.night ?? false,
        weathers: row?.weathers ?? [],
        bred: row?.bred ?? false,
        where: whereToFindText(entry.speciesId, pulse),
      };
    });
    const caughtIds = entries.filter((entry) => entry.caught).map((entry) => entry.speciesId);
    return c.json({
      species: entries,
      seen: entries.filter((entry) => entry.seen).length,
      caught: entries.filter((entry) => entry.caught).length,
      total: entries.length,
      titles: biomeTitleProgress(caughtIds).map((title) => ({
        biome: title.biome,
        title: title.title,
        description: title.description,
        species: title.species,
        caught: title.caught,
        total: title.total,
        earned: title.earned,
      })),
    });
  });
}
