import {
  type BattleLog,
  type BattleLogV2,
  type BattleSide,
  type BattleSummaryPerspective,
  battleSummaryV2,
  type TribeId,
} from "@wildweb/shared";
import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { battleLogFor } from "./challenge";
import { resolveDenKey } from "./domains";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Den battle history for the Hub den card (ADR-0105). Returns the latest stored
// battle for a den key as the same BattleLog the challenge response carries,
// plus public game data only (tribes, outcome, time): no player ids or names.
// Den keys only — curated domains or strict wilds keys — so no site lookup is
// needed and the domain never enters this route.

export interface DenBattleRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
}

export interface DenBattleResponse {
  denKey: string;
  winner: BattleSide;
  flipped: boolean;
  attackerTribe: TribeId;
  defenderTribe: TribeId;
  createdAt: string;
  log: BattleLog | BattleLogV2;
  /** Three plain-words lines from the v2 log (ADR-0172); null for v1 battles. */
  summary: string[] | null;
}

export function registerDenBattleRoutes(app: Hono<AppEnv>, ctx: DenBattleRouteContext): void {
  app.get("/dens/battle", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const denKey = c.req.query("denKey");
    if (typeof denKey !== "string" || denKey.length === 0) {
      return errorResponse(c, 400, "bad_request", "denKey is required");
    }
    const resolved = resolveDenKey(denKey);
    if (!resolved) {
      return errorResponse(c, 404, "no_battle", "No battle recorded for this den");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const battle = await repository.latestDenBattle(resolved.key);
    if (!battle) {
      return errorResponse(c, 404, "no_battle", "No battle recorded for this den");
    }
    const log = battleLogFor(battle);
    const summary =
      "combatants" in log
        ? battleSummaryV2(
            log,
            await summaryPerspective(repository, c.get("userId") as string, battle, log),
          ).lines
        : null;
    const body: DenBattleResponse = {
      denKey: battle.denDomain,
      winner: battle.winner,
      flipped: battle.flipped,
      attackerTribe: battle.attackerTribe,
      defenderTribe: battle.defenderTribe,
      createdAt: battle.createdAt,
      log,
      summary,
    };
    return c.json(body);
  });
}

/**
 * Whose eyes the summary is written for (ADR-0172): the challenger sees "your"
 * about the attacker side, a den guard's owner sees "your" about the defender
 * side, and anyone else reads "the attacker's" / "the defender's".
 */
async function summaryPerspective(
  repository: GameRepository,
  userId: string,
  battle: { attackerId: string },
  log: BattleLogV2,
): Promise<BattleSummaryPerspective> {
  if (userId === battle.attackerId) {
    return "attacker";
  }
  const defenderIds = new Set(
    log.combatants.filter((combatant) => combatant.side === "defender").map((c) => c.id),
  );
  const creatures = await repository.listCreatures(userId);
  return creatures.some((creature) => defenderIds.has(creature.id)) ? "defender" : "none";
}
