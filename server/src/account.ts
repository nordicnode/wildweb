import type { Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import { hasSupabaseConfig, supabaseServiceHeaders } from "./supabase-rpc";

// Self-serve account deletion + data export (task #68, ADR-0585).
// The player acts only on their own account: the id always comes from the
// verified token, never from the request. Export is one service-role RPC
// (account_export, migration 0151) built from the explicit column allow-lists
// below, so no site-shaped column (domain / den_domain / den_key, ADR-0043),
// no other player's battle input, and no PostgREST 1,000-row truncation can
// reach the file. Deletion runs account_prepare_delete first (leave_clan
// succession/disband + text-keyed counter clear, one transaction), then
// deletes the Supabase Auth user; every game table cascades from profiles.

/** One exported table, its player key column, and its column allow-list.
 * Mirrors account_export in migration 0151; the supabase guard test fails if
 * the catalog's player-FK tables, this list, and the RPC keys drift apart. */
export interface ExportTable {
  table: string;
  column: string;
  /** Filter value prefix (rate_limit_windows keys are `acct:<id>`). */
  prefix?: string;
  columns: readonly string[];
}

export const EXPORT_TABLES: readonly ExportTable[] = [
  {
    table: "profiles",
    column: "id",
    columns: [
      "id",
      "display_name",
      "free_rename_used",
      "tribe_id",
      "tribe_picked_at",
      "energy",
      "energy_updated_at",
      "hatched_at",
      "created_at",
      "smallest_tribe_bonus",
      "shells",
      "clan_left_at",
      "title",
      "materials",
      "renown",
      "prestige",
      "first_catch_at",
      "trail_done",
      "trail_steps",
      "trail_skipped_at",
      "trail_show_everything",
      "trail_updated_at",
      "scrolls",
      "village_helps",
    ],
  },
  {
    table: "creatures",
    column: "owner_id",
    columns: [
      "id",
      "owner_id",
      "species_id",
      "stats",
      "care",
      "care_day",
      "status",
      "ko_until",
      "created_at",
      "is_starter",
      "ko_tends",
      "last_tended_at",
      "genome",
      "genes",
      "temperament",
      "xp",
      "tp",
      "tp_unspent",
      "bred_at",
      "blighted_at",
      "cleansed_at",
      "blight_care_days",
      "blight_care_day",
      "loadout",
      "held_item",
      "orders",
      "bond",
      "bond_tier",
      "bond_day",
      "bond_day_gain",
      "nickname",
      "known_techniques",
      "stage",
      "evolution",
      "evolved_from",
      "evolved_at",
    ],
  },
  {
    table: "eggs",
    column: "owner_id",
    columns: [
      "id",
      "owner_id",
      "species_id",
      "found_at",
      "hatch_at",
      "genome",
      "training",
      "hatched_at",
      "request_id",
      "warm_nest_at",
    ],
  },
  { table: "den_guards", column: "player_id", columns: ["creature_id", "player_id", "posted_at"] },
  {
    table: "encounter_attempts",
    column: "player_id",
    columns: [
      "player_id",
      "slot_start",
      "species_id",
      "rarity",
      "caught",
      "creature_id",
      "attempted_at",
    ],
  },
  {
    table: "player_dex",
    column: "player_id",
    columns: [
      "player_id",
      "species_id",
      "times_seen",
      "first_seen_at",
      "times_caught",
      "first_caught_at",
    ],
  },
  {
    table: "player_dex_tiers",
    column: "player_id",
    columns: ["player_id", "species_id", "variant", "night", "weathers", "bred", "updated_at"],
  },
  {
    table: "battles",
    column: "attacker_id",
    columns: ["id", "attacker_tribe", "defender_tribe", "winner", "flipped", "created_at"],
  },
  {
    table: "blight_contributions",
    column: "player_id",
    columns: [
      "player_id",
      "week",
      "cleanses",
      "cell_points",
      "heart_damage",
      "day_index",
      "day_count",
      "last_at",
    ],
  },
  {
    table: "blight_heart_contributions",
    column: "player_id",
    columns: ["heart_id", "player_id", "damage", "strikes", "rewarded", "clan_id"],
  },
  {
    table: "blight_heart_strikes",
    column: "player_id",
    columns: ["id", "player_id", "heart_id", "week", "damage", "created_at"],
  },
  {
    table: "quest_activity",
    column: "player_id",
    columns: ["player_id", "day", "counters", "updated_at"],
  },
  {
    table: "quest_rerolls",
    column: "player_id",
    columns: ["player_id", "day", "slot", "rerolled_at"],
  },
  {
    table: "quest_claims",
    column: "player_id",
    columns: ["player_id", "period_kind", "period", "slot", "template_id", "reward", "claimed_at"],
  },
  {
    table: "quest_streaks",
    column: "player_id",
    columns: ["player_id", "current", "best", "last_day", "bonuses"],
  },
  {
    table: "quest_unlocks",
    column: "player_id",
    columns: ["player_id", "period_kind", "period", "systems", "created_at"],
  },
  {
    table: "clans",
    column: "created_by",
    columns: [
      "id",
      "tribe_id",
      "name",
      "banner_seed",
      "created_by",
      "created_at",
      "member_count",
      "active_members",
      "cached_at",
    ],
  },
  {
    table: "clan_members",
    column: "player_id",
    columns: [
      "player_id",
      "clan_id",
      "rank",
      "warband",
      "joined_at",
      "last_active_at",
      "week",
      "week_points",
      "total_points",
      "day_index",
      "day_points",
    ],
  },
  {
    table: "clan_reward_claims",
    column: "player_id",
    columns: ["clan_id", "player_id", "week", "tier", "claimed_at"],
  },
  {
    table: "clan_warband_claims",
    column: "player_id",
    columns: ["clan_id", "warband", "player_id", "week", "claimed_at"],
  },
  {
    table: "material_forages",
    column: "owner_id",
    columns: ["owner_id", "day", "material", "foraged_at"],
  },
  {
    table: "site_lures",
    column: "owner_id",
    columns: ["owner_id", "biome", "tiers", "expires_at", "created_at"],
  },
  {
    table: "den_fixtures",
    column: "owner_id",
    columns: ["owner_id", "tribe_id", "kind", "strength", "placed_at", "expires_at"],
  },
  {
    table: "player_items",
    column: "user_id",
    columns: ["user_id", "item_id", "quantity", "first_at"],
  },
  {
    table: "trades",
    column: "user_id",
    columns: ["user_id", "request_id", "sku", "price", "outcome", "created_at"],
  },
  {
    table: "activity_events",
    column: "player_id",
    columns: ["id", "player_id", "kind", "tribe", "data", "created_at"],
  },
  { table: "season_renown_days", column: "player_id", columns: ["player_id", "day", "renown"] },
  {
    table: "player_titles",
    column: "player_id",
    columns: ["id", "player_id", "season_number", "kind", "title", "awarded_at"],
  },
  { table: "trainer_titles", column: "player_id", columns: ["player_id", "title_id", "earned_at"] },
  {
    table: "creature_releases",
    column: "player_id",
    columns: [
      "id",
      "player_id",
      "creature_id",
      "species_id",
      "biome",
      "shells",
      "released_at",
      "created_at",
    ],
  },
  {
    table: "event_grants",
    column: "user_id",
    columns: ["user_id", "grant_key", "event_id", "kind", "item_id", "quantity", "granted_at"],
  },
  {
    table: "village_claims",
    column: "player_id",
    columns: ["player_id", "utc_day", "bucket16", "claimed_at"],
  },
  {
    table: "village_donations",
    column: "player_id",
    columns: ["id", "player_id", "utc_day", "bucket16", "shells", "donated_at"],
  },
  {
    table: "world_boss_strikes",
    column: "player_id",
    columns: ["id", "player_id", "week", "damage", "created_at"],
  },
  { table: "wild_action_days", column: "player_id", columns: ["player_id", "day", "actions"] },
  {
    table: "training_weights_refunds",
    column: "user_id",
    columns: ["user_id", "request_id", "shells_refunded", "refunded_at"],
  },
  {
    table: "rate_limit_windows",
    column: "key",
    prefix: "acct:",
    columns: ["key", "window_start", "hits"],
  },
];

/** Stricter per-route limits on top of the shared 60/min account limit:
 * one export per 10 minutes, three delete attempts per hour (ADR-0585). */
export const EXPORT_RATE_LIMIT = { limit: 1, windowMs: 10 * 60_000 } as const;
export const DELETE_RATE_LIMIT = { limit: 3, windowMs: 60 * 60_000 } as const;
/** DELETE /me needs a token issued within this long (cheap re-auth). */
export const DELETE_FRESH_TOKEN_MS = 10 * 60_000;

/** Columns that name a site or a den; stripped recursively as a second line
 * of defence behind the SQL allow-lists (ADR-0043). */
const STRIPPED_KEYS = new Set(["domain", "den_domain", "den_key"]);

function stripDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDeep);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!STRIPPED_KEYS.has(key)) {
      out[key] = stripDeep(entry);
    }
  }
  return out;
}

export interface AccountRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  now: () => number;
  /** Supabase HTTP calls; tests inject a stub. Defaults to global fetch. */
  fetchImpl?: typeof fetch | undefined;
}

export function registerAccountRoutes(app: Hono<AppEnv>, ctx: AccountRouteContext): void {
  const fetchImpl = ctx.fetchImpl ?? fetch;

  const supabase = (env: AppEnv["Bindings"]) => {
    if (!hasSupabaseConfig(env)) {
      return null;
    }
    return {
      baseUrl: env.SUPABASE_URL.trim().replace(/\/$/, ""),
      headers: supabaseServiceHeaders(env.SUPABASE_SERVICE_ROLE_KEY.trim()),
    };
  };

  type Supabase = NonNullable<ReturnType<typeof supabase>>;

  const rpc = async (sb: Supabase, name: string, body: Record<string, unknown>) => {
    const res = await fetchImpl(`${sb.baseUrl}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: sb.headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`${name} failed with status ${res.status}`);
    }
    return (await res.json()) as unknown;
  };

  /** One strict fixed-window hit via rate_limit_hit. Fails closed: a counter
   * error throws and the route answers 503 rather than lifting the limit. */
  const strictLimit = async (
    sb: Supabase,
    kind: "export" | "delete",
    userId: string,
    rule: { limit: number; windowMs: number },
  ): Promise<number | null> => {
    const nowMs = ctx.now();
    const windowStart = Math.floor(nowMs / rule.windowMs) * rule.windowMs;
    const allowed = await rpc(sb, "rate_limit_hit", {
      p_key: `acct:${userId}:${kind}`,
      p_window_start: new Date(windowStart).toISOString(),
      p_limit: rule.limit,
    });
    if (allowed === true) {
      return null;
    }
    if (allowed === false) {
      return Math.max(1, Math.ceil((windowStart + rule.windowMs - nowMs) / 1000));
    }
    throw new Error("rate_limit_hit returned an unexpected body");
  };

  app.get("/me/export", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const sb = supabase(c.env);
    if (!sb) {
      return errorResponse(c, 500, "internal_error", "Account data unavailable");
    }
    try {
      const retryAfter = await strictLimit(sb, "export", userId, EXPORT_RATE_LIMIT);
      if (retryAfter !== null) {
        c.header("Retry-After", String(retryAfter));
        return errorResponse(c, 429, "rate_limited", "Too many requests");
      }
      const accountRes = await fetchImpl(
        `${sb.baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { headers: sb.headers },
      );
      if (!accountRes.ok) {
        throw new Error(`auth admin read failed with status ${accountRes.status}`);
      }
      const authUser = (await accountRes.json()) as Record<string, unknown>;
      // Only the account facts the policy names; provider metadata (which can
      // carry a real name) and identity blobs never leave.
      const account = {
        id: userId,
        email: typeof authUser.email === "string" ? authUser.email : null,
        created_at: typeof authUser.created_at === "string" ? authUser.created_at : null,
        last_sign_in_at:
          typeof authUser.last_sign_in_at === "string" ? authUser.last_sign_in_at : null,
      };
      const tables = stripDeep(await rpc(sb, "account_export", { p_user_id: userId }));
      if (typeof tables !== "object" || tables === null || Array.isArray(tables)) {
        throw new Error("account_export returned an unexpected body");
      }
      c.header("Content-Disposition", 'attachment; filename="wildweb-export.json"');
      c.header("Cache-Control", "no-store");
      return c.json({
        exported_at: new Date(ctx.now()).toISOString(),
        account,
        tables,
      });
    } catch {
      return errorResponse(c, 503, "export_failed", "Your data could not be gathered. Try again.");
    }
  });

  app.delete("/me", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    let confirm: unknown;
    try {
      const body = (await c.req.json()) as Record<string, unknown> | null;
      confirm = body?.confirm;
    } catch {
      confirm = undefined;
    }
    // The Settings screen makes the player type DELETE; the server checks it
    // too, so a stray or replayed call cannot wipe an account.
    if (confirm !== "DELETE") {
      return errorResponse(
        c,
        400,
        "confirm_required",
        "Type DELETE to confirm deleting your account.",
      );
    }
    // Cheap re-auth: a leaked token (valid up to an hour) is not enough on
    // its own; the sign-in that issued this token must be recent.
    const issuedAt = c.get("tokenIssuedAt");
    if (
      typeof issuedAt !== "number" ||
      ctx.now() - issuedAt * 1000 > DELETE_FRESH_TOKEN_MS ||
      issuedAt * 1000 - ctx.now() > 60_000
    ) {
      return errorResponse(
        c,
        403,
        "reauth_required",
        "Sign in again, then confirm deleting your account.",
      );
    }
    const sb = supabase(c.env);
    if (!sb) {
      return errorResponse(c, 500, "internal_error", "Account deletion unavailable");
    }
    try {
      const retryAfter = await strictLimit(sb, "delete", userId, DELETE_RATE_LIMIT);
      if (retryAfter !== null) {
        c.header("Retry-After", String(retryAfter));
        return errorResponse(c, 429, "rate_limited", "Too many requests");
      }
      // Clan departure (successor promoted, sole-member clan disbanded,
      // counters fixed) and the text-keyed rate-limit counters clear in one
      // transaction; if this fails, delete nothing.
      await rpc(sb, "account_prepare_delete", {
        p_user_id: userId,
        p_now: new Date(ctx.now()).toISOString(),
      });
      // Deleting the auth user cascades through profiles to every game
      // table (migration 0151). A 404 means an earlier attempt already
      // deleted the user (its response was lost), so that is success.
      const res = await fetchImpl(
        `${sb.baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        { method: "DELETE", headers: sb.headers },
      );
      if (!res.ok && res.status !== 404) {
        throw new Error(`auth admin delete failed with status ${res.status}`);
      }
      return c.json({ deleted: true });
    } catch {
      return errorResponse(
        c,
        503,
        "delete_failed",
        "Your account could not be deleted. Try again.",
      );
    }
  });
}
