import type { Context } from "hono";

export type ErrorCode =
  | "already_attempted"
  | "already_hatched"
  | "bad_request"
  | "breed_cap"
  | "breed_cooldown"
  | "catch_cap"
  | "cell_cleansing"
  | "cleanse_cap"
  | "cleanse_throttled"
  | "conflict"
  | "cors_forbidden"
  | "creature_ko"
  | "creature_not_found"
  | "creature_posted"
  | "den_cooldown"
  | "den_unowned"
  | "egg_hatched"
  | "egg_not_found"
  | "egg_not_ready"
  | "enemy_den"
  | "heart_cell"
  | "heart_gone"
  | "insufficient_energy"
  | "internal_error"
  | "invalid_domain"
  | "invalid_item"
  | "invalid_loadout"
  | "invalid_orders"
  | "invalid_stat"
  | "invalid_tribe"
  | "no_battle"
  | "no_spawn"
  | "no_training_points"
  | "not_ko"
  | "not_blighted"
  | "not_found"
  | "own_den"
  | "post_cap"
  | "profile_required"
  | "quest_claimed"
  | "quest_incomplete"
  | "quest_not_found"
  | "quest_reroll_used"
  | "rate_limited"
  | "site_check_unavailable"
  | "site_not_playable"
  | "site_unverified"
  | "roster_full"
  | "same_parent"
  | "tend_cap"
  | "tend_cooldown"
  | "training_stat_cap"
  | "training_total_cap"
  | "tribe_locked"
  | "tribe_required"
  | "turnstile_failed"
  | "turnstile_unavailable"
  | "unauthorized"
  | "wild_site_required"
  | "wilds_unavailable"
  | "world_unavailable"
  | "wrong_biome";

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
  };
}

export function errorEnvelope(code: ErrorCode, message: string): ErrorEnvelope {
  return { error: { code, message } };
}

export function errorResponse(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503,
  code: ErrorCode,
  message: string,
): Response {
  return c.json(errorEnvelope(code, message), status);
}
