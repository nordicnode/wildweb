import { BOND, BOND_AWARDS, type BondSource, parseNickname } from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { CreatureRecord, GameRepository } from "./repository";

// Bond on the Worker (cohesion audit #10, ADR-0175). The Worker decides which
// creatures earned bond and how much (shared BOND_AWARDS); Postgres owns the
// row lock, the daily cap and the never-decay-below-tier guard (award_bond,
// migration 0058). Awarding is always best effort: a failure is logged and
// never undoes the action that earned the bond.

/** One target of an award: a creature id, or `{ partner: true }` (starter, else oldest). */
export type BondTarget = string | { partner: true };

/** One row of the `award_bond` call (migration 0058). */
export type BondAward = { creatureId: string; amount: number } | { partner: true; amount: number };

export interface BondAwardInput {
  userId: string;
  now: number;
  source: BondSource;
  /** Explicit amount, or omitted for the source's default (BOND_AWARDS). */
  amount?: number | undefined;
  targets: readonly BondTarget[];
}

export interface BondChange {
  creatureId: string;
  bond: number;
  bondTier: number;
  added: number;
}

export interface SetNicknameInput {
  userId: string;
  creatureId: string;
  nickname: string | null;
}

export type SetNicknameResult =
  | { outcome: "updated"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "bond_low" | "invalid_nickname" };

export interface BondRepository {
  /** Awards bond (migration 0058); answers only the creatures that changed. */
  awardBond(userId: string, awards: readonly BondAward[], now: number): Promise<BondChange[]>;
  setCreatureNickname(input: SetNicknameInput): Promise<SetNicknameResult>;
}

/** The awards `awardBond` should send for one source and target list. */
export function bondAwardsFor(targets: readonly BondTarget[], amount: number): BondAward[] {
  const clamped = Math.min(BOND.awardMax, Math.max(0, Math.floor(amount)));
  if (clamped <= 0) {
    return [];
  }
  return targets.map((target) =>
    typeof target === "string"
      ? { creatureId: target, amount: clamped }
      : { partner: true, amount: clamped },
  );
}

/**
 * Awards bond best effort and answers the changes (empty list when nothing
 * changed or the call failed). Never throws.
 */
export async function awardBondSafely(
  repository: Pick<GameRepository, "awardBond">,
  input: BondAwardInput,
  onError?: () => void,
): Promise<BondChange[]> {
  const amount = input.amount ?? BOND_AWARDS[input.source];
  const awards = bondAwardsFor(input.targets, amount);
  if (awards.length === 0) {
    return [];
  }
  try {
    return await repository.awardBond(input.userId, awards, input.now);
  } catch {
    onError?.();
    return [];
  }
}

export interface BondRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function registerBondRoutes(app: Hono<AppEnv>, ctx: BondRouteContext): void {
  // Give a creature a nickname (or clear it with an empty string / null). Free,
  // unlocks at Trusted (bond 30); the Worker checks the text, Postgres re-checks
  // the bond gate and the 16-character ceiling.
  app.post("/creatures/nickname", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJson(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const parsed = parseNickname(body?.nickname);
    if (!parsed.ok) {
      return errorResponse(
        c,
        400,
        "invalid_nickname",
        parsed.reason === "too_long"
          ? "Names are 16 characters at most"
          : "That name has characters a creature can't wear",
      );
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.setCreatureNickname({
      userId,
      creatureId: creatureId.toLowerCase(),
      nickname: parsed.nickname,
    });
    switch (result.outcome) {
      case "updated":
        return c.json({ creature: result.creature });
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "bond_low":
        return errorResponse(
          c,
          409,
          "bond_low",
          "Your bond must reach Trusted (30) before you can name this creature",
        );
      default:
        return errorResponse(c, 400, "invalid_nickname", "Names are 16 characters at most");
    }
  });
}
