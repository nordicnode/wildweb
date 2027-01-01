import type { Context } from "hono";

export type ErrorCode =
  | "already_attempted"
  | "already_foraged"
  | "already_evolved"
  | "already_hatched"
  | "account_too_new"
  | "already_in_clan"
  | "captain_taken"
  | "clan_full"
  | "clan_goal_incomplete"
  | "clan_not_found"
  | "bad_request"
  | "season_unavailable"
  | "bond_low"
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
  | "egg_ready"
  | "enemy_den"
<<<<<<< HEAD
  | "first_wild_claimed"
=======
  | "evolution_unmet"
>>>>>>> cb51ede (feat(evolution): evolution with branches (ADR-0176, migration 0059))
  | "heart_cell"
  | "heart_gone"
  | "insufficient_energy"
  | "internal_error"
  | "forbidden"
  | "forage_cap"
  | "invalid_clan_tier"
  | "invalid_domain"
  | "invalid_item"
  | "invalid_loadout"
  | "invalid_branch"
  | "invalid_name"
  | "invalid_nickname"
  | "invalid_trainer_name"
  | "invalid_orders"
  | "invalid_rank"
  | "invalid_sku"
  | "invalid_stat"
  | "insufficient_shells"
  | "invalid_tribe"
  | "inventory_full"
  | "item_not_owned"
  | "leader_locked"
  | "map_not_found"
  | "leave_cooldown"
  | "member_not_found"
  | "name_taken"
  | "no_battle"
  | "no_spawn"
  | "no_training_points"
  | "not_in_clan"
  | "not_ko"
  | "not_member"
  | "not_blighted"
  | "not_found"
  | "officer_cap"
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
  | "too_new"
  | "tp_full"
  | "tp_overflow"
  | "trainer_name_taken"
  | "tribe_locked"
  | "tribe_required"
  | "turnstile_failed"
  | "turnstile_unavailable"
  | "unauthorized"
  | "wild_site_required"
  | "wilds_unavailable"
  | "world_unavailable"
  | "warband_full"
  | "wrong_biome"
  | "wrong_tribe";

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
