import {
  CLAN,
  CLAN_RANKS,
  type ClanBracketId,
  type ClanGoalKind,
  type ClanPingKind,
  clanGoalView,
  isClanPingKind,
  isClanPingTarget,
  clanNameChoices,
  clanSizeBracket,
  clanWarbandGoalView,
  isCuratedClanName,
  questDay,
  questWeek,
  type TribeId,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { resolveDenKey } from "./domains";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Clans v0 on the Worker (ADR-0119). Postgres owns every rule under row locks
// (migration 0028); the Worker validates shapes, turns RPC rows into camelCase
// views and enriches the weekly goal with the shared tier definitions. No
// browsing data is read, stored or returned: clan views show curated names,
// display names, ranks, warbands and aggregate scores only.

export type ClanRankRecord = "leader" | "officer" | "captain" | "member";

export interface ClanGoalRecord {
  week: number;
  kind: ClanGoalKind;
  progress: number;
  target: number;
  tiersClaimed: number[];
}

export interface ClanForPlayerRecord {
  id: string;
  tribeId: TribeId;
  name: string;
  bannerSeed: string;
  createdAt: string;
  memberCount: number;
  activeMembers: number;
  rank: ClanRankRecord;
  warband: number;
  joinedAt: string;
  weekPoints: number;
  totalPoints: number;
  goal: ClanGoalRecord;
  warbandGoal: ClanWarbandGoalRecord;
}

export interface ClanWarbandGoalRecord {
  week: number;
  warband: number;
  kind: ClanGoalKind;
  progress: number;
  target: number;
  claimed: boolean;
}

export interface ClanPlayerViewRecord {
  clan: ClanForPlayerRecord | null;
  cooldownUntil: string | null;
}

export interface CreateClanInput {
  userId: string;
  name: string;
  now: number;
}

export type CreateClanResult =
  | { outcome: "created"; player: ClanPlayerViewRecord }
  | {
      outcome:
        | "profile_missing"
        | "tribe_required"
        | "account_too_new"
        | "already_in_clan"
        | "invalid_name"
        | "name_taken";
    };

export interface JoinClanInput {
  userId: string;
  clanId: string;
  now: number;
}

export type JoinClanResult =
  | { outcome: "joined"; player: ClanPlayerViewRecord }
  | { outcome: "leave_cooldown"; retryAt: string }
  | {
      outcome:
        | "profile_missing"
        | "tribe_required"
        | "account_too_new"
        | "already_in_clan"
        | "clan_not_found"
        | "wrong_tribe"
        | "clan_full";
    };

export interface LeaveClanInput {
  userId: string;
  now: number;
}

export type LeaveClanResult =
  | {
      outcome: "left";
      disbanded: boolean;
      clanId: string;
      successorId: string | null;
      cooldownUntil: string;
    }
  | { outcome: "profile_missing" | "not_in_clan" };

export interface ManageClanInput {
  userId: string;
  targetId: string;
  rank: "officer" | "captain" | "member" | null;
  warband: number | null;
  now: number;
}

export type ManageClanResult =
  | {
      outcome: "updated";
      playerId: string;
      rank: ClanRankRecord;
      warband: number;
    }
  | {
      outcome:
        | "not_in_clan"
        | "member_not_found"
        | "bad_request"
        | "forbidden"
        | "invalid_rank"
        | "leader_locked"
        | "warband_full"
        | "officer_cap"
        | "captain_taken";
    };

export interface NoteClanInput {
  userId: string;
  kind: ClanGoalKind;
  amount: number;
  now: number;
}

export type NoteClanResult =
  | { outcome: "counted"; amount: number; progress: number; target: number; dayPoints: number }
  | { outcome: "not_goal"; goalKind: ClanGoalKind }
  | { outcome: "daily_cap"; dayPoints: number }
  | { outcome: "too_new" | "no_clan" | "invalid_kind" };

export interface ClanGoalClaimInput {
  userId: string;
  tier: number;
  week: number;
  now: number;
}

export type ClanGoalClaimResult =
  | {
      outcome: "claimed" | "already_claimed";
      tier: number;
      shells: number;
      material: string;
      materialCount: number;
      eggSpecies: string | null;
      totalShells: number;
    }
  | { outcome: "incomplete"; tier: number; progress: number; threshold: number }
  | { outcome: "wrong_week"; week: number }
  | { outcome: "profile_missing" | "not_in_clan" | "invalid_tier" | "too_new" };

export interface ClanWarbandClaimInput {
  userId: string;
  week: number;
  now: number;
}

export type ClanWarbandClaimResult =
  | {
      outcome: "claimed" | "already_claimed";
      warband: number;
      shells: number;
      material: string;
      materialCount: number;
      totalShells: number;
    }
  | { outcome: "incomplete"; warband: number; progress: number; target: number }
  | { outcome: "wrong_week"; week: number }
  | { outcome: "profile_missing" | "not_in_clan" | "too_new" };

export interface ClanSummaryInput {
  userId: string;
  clanId: string;
  now: number;
}

export interface ClanSummaryRecord {
  clan: {
    id: string;
    tribeId: TribeId;
    name: string;
    bannerSeed: string;
    createdAt: string;
    memberCount: number;
    activeMembers: number;
  };
  rank: {
    bracket: ClanBracketId;
    rank: number;
    rateBp: number;
    progress: number;
  };
  goal: ClanGoalRecord;
  contributors: Array<{
    playerId: string;
    displayName: string;
    rank: ClanRankRecord;
    warband: number;
    weekPoints: number;
    isMe: boolean;
  }>;
  namedRegions: Array<{
    name: string;
    cell: number;
    biome: string;
    heartId: number | null;
    week: number;
    createdAt: string;
  }>;
  me: {
    rank: ClanRankRecord;
    warband: number;
    joinedAt: string;
    weekPoints: number;
  } | null;
}

export type ClanSummaryResult =
  { outcome: "ok"; summary: ClanSummaryRecord } | { outcome: "profile_missing" | "clan_not_found" };

export interface ClanRosterInput {
  userId: string;
  clanId: string;
  page: number;
  query: string;
  now: number;
}

export interface ClanRosterMemberRecord {
  playerId: string;
  displayName: string;
  rank: ClanRankRecord;
  warband: number;
  joinedAt: string;
  weekPoints: number;
  active: boolean;
}

export type ClanRosterResult =
  | {
      outcome: "ok";
      page: number;
      pageSize: number;
      total: number;
      members: ClanRosterMemberRecord[];
    }
  | { outcome: "profile_missing" | "clan_not_found" | "not_member" };

export interface ClanListInput {
  userId: string;
  query: string;
  page: number;
  now: number;
}

export interface ClanListEntryRecord {
  id: string;
  tribeId: TribeId;
  name: string;
  bannerSeed: string;
  createdAt: string;
  memberCount: number;
  activeMembers: number;
  bracket: ClanBracketId;
  rank: number;
  rateBp: number;
  goal: ClanGoalRecord;
}

export type ClanListResult =
  | {
      outcome: "ok";
      page: number;
      pageSize: number;
      total: number;
      clans: ClanListEntryRecord[];
    }
  | { outcome: "profile_missing" | "tribe_required" };

export interface ClanDenNetworkRecord {
  clanId: string | null;
  clanName: string | null;
  bannerSeed: string | null;
  guards: number;
  totalGuards: number;
  banner: boolean;
  nearbyDens: number;
  stronghold: boolean;
}

export interface ClanPingInput {
  userId: string;
  kind: ClanPingKind;
  targetKind: "landmark" | "den";
  targetLabel: string;
  now: number;
}

export type ClanPingResult =
  | {
      outcome: "sent";
      id: number;
      clanName: string;
      kind: string;
      targetKind: string;
      targetLabel: string;
    }
  | { outcome: "cooldown"; retryAt: string }
  | { outcome: "rate_limited" }
  | { outcome: "invalid_kind" | "invalid_target" | "not_in_clan" | "too_new" };

export interface LandmarkRecord {
  name: string;
  cell: number;
  biome: string;
  clanId: string | null;
  clanName: string;
  heartId: number | null;
  week: number;
  createdAt: string;
}

export interface ClanRepository {
  clanForPlayer(userId: string, now: number): Promise<ClanPlayerViewRecord>;
  createClan(input: CreateClanInput): Promise<CreateClanResult>;
  joinClan(input: JoinClanInput): Promise<JoinClanResult>;
  leaveClan(input: LeaveClanInput): Promise<LeaveClanResult>;
  manageClanMember(input: ManageClanInput): Promise<ManageClanResult>;
  noteClanActivity(input: NoteClanInput): Promise<NoteClanResult>;
  claimClanGoal(input: ClanGoalClaimInput): Promise<ClanGoalClaimResult>;
  claimClanWarbandGoal(input: ClanWarbandClaimInput): Promise<ClanWarbandClaimResult>;
  clanSummary(input: ClanSummaryInput): Promise<ClanSummaryResult>;
  clanRoster(input: ClanRosterInput): Promise<ClanRosterResult>;
  clanList(input: ClanListInput): Promise<ClanListResult>;
  listLandmarks(): Promise<LandmarkRecord[]>;
  clanDenNetwork(domain: string, now: number): Promise<ClanDenNetworkRecord>;
  pingClan(input: ClanPingInput): Promise<ClanPingResult>;
}

export interface ClanRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  now: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_QUERY = 80;

/** Best-effort weekly goal counter after a verified action; never fails the action. */
export async function noteClan(
  repository: Pick<ClanRepository, "noteClanActivity">,
  userId: string,
  nowMs: number,
  kind: ClanGoalKind,
  amount = 1,
): Promise<void> {
  try {
    await repository.noteClanActivity({ userId, kind, amount, now: nowMs });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "clan_note_failed",
        name: error instanceof Error ? error.name : "UnknownError",
      }),
    );
  }
}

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

function queryText(value: string | undefined): string {
  return (value ?? "").trim().slice(0, MAX_QUERY);
}

function pageParam(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) {
    return 1;
  }
  const n = Number(value);
  return Number.isSafeInteger(n) ? Math.max(1, Math.min(CLAN.listMaxPage, n)) : 1;
}

function goalFor(record: ClanGoalRecord, activeMembers: number) {
  return clanGoalView({
    week: record.week,
    progress: record.progress,
    target: record.target,
    activeMembers,
    claimedTiers: record.tiersClaimed,
  });
}

export function presentClan(record: ClanForPlayerRecord) {
  return {
    id: record.id,
    tribeId: record.tribeId,
    name: record.name,
    bannerSeed: record.bannerSeed,
    createdAt: record.createdAt,
    memberCount: record.memberCount,
    activeMembers: record.activeMembers,
    bracket: clanSizeBracket(record.memberCount).id,
    rank: record.rank,
    warband: record.warband,
    joinedAt: record.joinedAt,
    weekPoints: record.weekPoints,
    totalPoints: record.totalPoints,
    goal: goalFor(record.goal, record.activeMembers),
    warbandGoal: clanWarbandGoalView({
      week: record.warbandGoal.week,
      warband: record.warbandGoal.warband,
      progress: record.warbandGoal.progress,
      target: record.warbandGoal.target,
      activeMembers: record.activeMembers,
      claimed: record.warbandGoal.claimed,
    }),
  };
}

export function presentPlayer(player: ClanPlayerViewRecord) {
  return {
    clan: player.clan ? presentClan(player.clan) : null,
    cooldownUntil: player.cooldownUntil,
  };
}

export function registerClanRoutes(app: Hono<AppEnv>, ctx: ClanRouteContext): void {
  app.get("/clans", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.clanList({
      userId,
      query: queryText(c.req.query("q")),
      page: pageParam(c.req.query("page")),
      now: ctx.now(),
    });
    if (result.outcome !== "ok") {
      return result.outcome === "tribe_required"
        ? errorResponse(c, 409, "tribe_required", "Pick a tribe first")
        : errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    c.header("Cache-Control", "no-store");
    return c.json({
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      clans: result.clans.map((entry) => ({
        ...entry,
        goal: goalFor(entry.goal, entry.activeMembers),
      })),
    });
  });

  app.post("/clans", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const body = await readBody(c);
    const rawName = body?.name;
    let requestedName: string | null = null;
    if (rawName !== undefined && rawName !== null) {
      if (typeof rawName !== "string" || !isCuratedClanName(rawName)) {
        return errorResponse(c, 400, "invalid_name", "Pick a name from the curated word lists");
      }
      requestedName = rawName;
    }
    const nowMs = ctx.now();
    const candidates =
      requestedName !== null
        ? [requestedName]
        : clanNameChoices(`${userId}:${Math.floor(nowMs / 60000)}`, 12);
    for (const name of candidates) {
      const result = await repository.createClan({ userId, name, now: nowMs });
      switch (result.outcome) {
        case "created":
          c.header("Cache-Control", "no-store");
          return c.json({ outcome: "created", ...presentPlayer(result.player) }, 201);
        case "name_taken":
          if (requestedName !== null) {
            return errorResponse(c, 409, "name_taken", "That clan name is already taken");
          }
          continue;
        case "profile_missing":
          return errorResponse(c, 409, "profile_required", "Complete signup first");
        case "tribe_required":
          return errorResponse(c, 409, "tribe_required", "Pick a tribe first");
        case "account_too_new":
          return errorResponse(
            c,
            403,
            "account_too_new",
            "Account must be 3 days old to found a clan",
          );
        case "already_in_clan":
          return errorResponse(c, 409, "already_in_clan", "You are already in a clan");
        case "invalid_name":
          return errorResponse(c, 400, "invalid_name", "Pick a name from the curated word lists");
      }
    }
    return errorResponse(c, 409, "name_taken", "That clan name is already taken");
  });

  app.post("/clans/join", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const clanId = body?.clanId;
    if (typeof clanId !== "string" || !UUID_RE.test(clanId)) {
      return errorResponse(c, 400, "bad_request", "clanId must be a clan id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const result = await repository.joinClan({ userId, clanId, now: nowMs });
    switch (result.outcome) {
      case "joined":
        c.header("Cache-Control", "no-store");
        return c.json({ outcome: "joined", ...presentPlayer(result.player) });
      case "leave_cooldown": {
        const seconds = Math.max(1, Math.ceil((Date.parse(result.retryAt) - nowMs) / 1000));
        c.header("Retry-After", String(seconds));
        return c.json(
          {
            error: {
              code: "leave_cooldown",
              message: "You can join another clan 24 hours after leaving",
            },
            retryAt: result.retryAt,
          },
          409,
        );
      }
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "tribe_required":
        return errorResponse(c, 409, "tribe_required", "Pick a tribe first");
      case "account_too_new":
        return errorResponse(
          c,
          403,
          "account_too_new",
          "Account must be 3 days old to join a clan",
        );
      case "already_in_clan":
        return errorResponse(c, 409, "already_in_clan", "You are already in a clan");
      case "clan_not_found":
        return errorResponse(c, 404, "clan_not_found", "Clan not found");
      case "wrong_tribe":
        return errorResponse(c, 409, "wrong_tribe", "Clans live inside one tribe");
      case "clan_full":
        return errorResponse(c, 409, "clan_full", "That clan is full");
    }
  });

  app.post("/clans/leave", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.leaveClan({ userId, now: ctx.now() });
    switch (result.outcome) {
      case "left":
        c.header("Cache-Control", "no-store");
        return c.json({
          outcome: "left",
          disbanded: result.disbanded,
          clanId: result.clanId,
          successorId: result.successorId,
          cooldownUntil: result.cooldownUntil,
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "not_in_clan":
        return errorResponse(c, 409, "not_in_clan", "You are not in a clan");
    }
  });

  app.get("/clans/:id", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const clanId = c.req.param("id");
    if (!UUID_RE.test(clanId)) {
      return errorResponse(c, 400, "bad_request", "Invalid clan id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.clanSummary({ userId, clanId, now: ctx.now() });
    if (result.outcome !== "ok") {
      return result.outcome === "clan_not_found"
        ? errorResponse(c, 404, "clan_not_found", "Clan not found")
        : errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    const { summary } = result;
    c.header("Cache-Control", "no-store");
    return c.json({
      clan: {
        ...summary.clan,
        bracket: summary.rank.bracket,
        rankInBracket: summary.rank.rank,
        rateBp: summary.rank.rateBp,
      },
      goal: goalFor(summary.goal, summary.clan.activeMembers),
      topContributors: summary.contributors,
      namedRegions: summary.namedRegions,
      me: summary.me,
    });
  });

  app.get("/clans/:id/roster", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const clanId = c.req.param("id");
    if (!UUID_RE.test(clanId)) {
      return errorResponse(c, 400, "bad_request", "Invalid clan id");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const page = pageParam(c.req.query("page"));
    const result = await repository.clanRoster({
      userId,
      clanId,
      page: Math.min(page, CLAN.rosterMaxPage),
      query: queryText(c.req.query("q")),
      now: ctx.now(),
    });
    switch (result.outcome) {
      case "ok":
        c.header("Cache-Control", "no-store");
        return c.json({
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          members: result.members,
        });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "clan_not_found":
        return errorResponse(c, 404, "clan_not_found", "Clan not found");
      case "not_member":
        return errorResponse(c, 403, "not_member", "Join the clan to see its roster");
    }
  });

  app.post("/clans/goal/claim", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const tier = body?.tier;
    if (!Number.isSafeInteger(tier) || (tier as number) < 1 || (tier as number) > 3) {
      return errorResponse(c, 400, "invalid_clan_tier", "tier must be 1, 2 or 3");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const week = questWeek(questDay(nowMs));
    const result = await repository.claimClanGoal({
      userId,
      tier: tier as number,
      week,
      now: nowMs,
    });
    switch (result.outcome) {
      case "claimed":
      case "already_claimed":
        c.header("Cache-Control", "no-store");
        return c.json({
          outcome: result.outcome,
          tier: result.tier,
          reward: {
            shells: result.shells,
            material: result.material,
            materialCount: result.materialCount,
            eggSpecies: result.eggSpecies,
          },
          shells: result.totalShells,
          eggSpecies: result.eggSpecies,
        });
      case "incomplete":
        return c.json(
          {
            error: {
              code: "clan_goal_incomplete",
              message: "That clan goal tier is not reached yet",
            },
            tier: result.tier,
            progress: result.progress,
            threshold: result.threshold,
          },
          409,
        );
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "not_in_clan":
        return errorResponse(c, 409, "not_in_clan", "You are not in a clan");
      case "invalid_tier":
        return errorResponse(c, 400, "invalid_clan_tier", "tier must be 1, 2 or 3");
      case "too_new":
        return errorResponse(
          c,
          409,
          "too_new",
          "Contributions and rewards start 24 hours after joining",
        );
      case "wrong_week":
        return errorResponse(c, 409, "conflict", "The clan week has changed; reopen the panel");
    }
  });

  app.post("/clans/warband/claim", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const week = questWeek(questDay(nowMs));
    const result = await repository.claimClanWarbandGoal({ userId, week, now: nowMs });
    switch (result.outcome) {
      case "claimed":
      case "already_claimed":
        c.header("Cache-Control", "no-store");
        return c.json({
          outcome: result.outcome,
          warband: result.warband,
          reward: {
            shells: result.shells,
            material: result.material,
            materialCount: result.materialCount,
          },
          shells: result.totalShells,
        });
      case "incomplete":
        return c.json(
          {
            error: {
              code: "clan_warband_incomplete",
              message: "Your warband has not reached its goal yet",
            },
            warband: result.warband,
            progress: result.progress,
            target: result.target,
          },
          409,
        );
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "not_in_clan":
        return errorResponse(c, 409, "not_in_clan", "You are not in a clan");
      case "too_new":
        return errorResponse(
          c,
          409,
          "too_new",
          "Contributions and rewards start 24 hours after joining",
        );
      case "wrong_week":
        return errorResponse(c, 409, "conflict", "The clan week has changed; reopen the panel");
    }
  });

  app.post("/clans/members", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const playerId = body?.playerId;
    if (typeof playerId !== "string" || !UUID_RE.test(playerId)) {
      return errorResponse(c, 400, "bad_request", "playerId must be a player id");
    }
    const rawRank = body?.rank;
    let rank: "officer" | "captain" | "member" | null = null;
    if (rawRank !== undefined && rawRank !== null) {
      if (
        typeof rawRank !== "string" ||
        !(CLAN_RANKS as readonly string[]).includes(rawRank) ||
        rawRank === "leader"
      ) {
        return errorResponse(c, 400, "invalid_rank", "rank must be officer, captain or member");
      }
      rank = rawRank as "officer" | "captain" | "member";
    }
    const rawWarband = body?.warband;
    let warband: number | null = null;
    if (rawWarband !== undefined && rawWarband !== null) {
      if (
        !Number.isSafeInteger(rawWarband) ||
        (rawWarband as number) < 1 ||
        (rawWarband as number) > 1000
      ) {
        return errorResponse(c, 400, "bad_request", "warband must be a positive number");
      }
      warband = rawWarband as number;
    }
    if (rank === null && warband === null) {
      return errorResponse(c, 400, "bad_request", "Send rank, warband or both");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.manageClanMember({
      userId,
      targetId: playerId,
      rank,
      warband,
      now: ctx.now(),
    });
    switch (result.outcome) {
      case "updated":
        c.header("Cache-Control", "no-store");
        return c.json(result);
      case "not_in_clan":
        return errorResponse(c, 409, "not_in_clan", "You are not in a clan");
      case "member_not_found":
        return errorResponse(c, 404, "member_not_found", "Member not found in your clan");
      case "bad_request":
        return errorResponse(c, 400, "bad_request", "Invalid clan member change");
      case "forbidden":
        return errorResponse(c, 403, "forbidden", "You cannot change that member");
      case "invalid_rank":
        return errorResponse(c, 400, "invalid_rank", "rank must be officer, captain or member");
      case "leader_locked":
        return errorResponse(c, 409, "leader_locked", "The leader's rank cannot be changed here");
      case "warband_full":
        return errorResponse(c, 409, "warband_full", "That warband is full (12)");
      case "officer_cap":
        return errorResponse(c, 409, "officer_cap", "The clan has all its officer places filled");
      case "captain_taken":
        return errorResponse(c, 409, "captain_taken", "That warband already has a captain");
    }
  });

  app.get("/landmarks", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const landmarks = await repository.listLandmarks();
    c.header("Cache-Control", "private, max-age=300");
    return c.json({ landmarks });
  });

  // The clan banner and stronghold of one den (ADR-0181). Den keys only, never
  // a site or a domain: the answer is public game data (clan name, guard share).
  app.get("/dens/clan", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const denKey = c.req.query("denKey");
    if (typeof denKey !== "string" || denKey.length === 0) {
      return errorResponse(c, 400, "bad_request", "denKey is required");
    }
    const resolved = resolveDenKey(denKey);
    if (!resolved) {
      return errorResponse(c, 400, "bad_request", "Invalid den key");
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const network = await repository.clanDenNetwork(resolved.key, ctx.now());
    c.header("Cache-Control", "no-store");
    return c.json({ denKey: resolved.key, ...network });
  });

  // A preset coordination ping ("hold", "help", "strike") at a curated landmark
  // or one of the clan's own dens (ADR-0182). No free text: the target label is
  // validated against the curated landmark names or the six den labels.
  app.post("/clans/ping", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readBody(c);
    const kind = body?.kind;
    if (!isClanPingKind(kind)) {
      return errorResponse(c, 400, "invalid_ping", "kind must be hold, help or strike");
    }
    const targetKind = body?.targetKind;
    const label = typeof body?.label === "string" ? body.label.trim() : "";
    if (
      typeof targetKind !== "string" ||
      !isClanPingTarget(targetKind, label)
    ) {
      return errorResponse(
        c,
        400,
        "invalid_ping_target",
        "Pick a named landmark or one of your dens",
      );
    }
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const nowMs = ctx.now();
    const result = await repository.pingClan({
      userId,
      kind,
      targetKind: targetKind as "landmark" | "den",
      targetLabel: label,
      now: nowMs,
    });
    switch (result.outcome) {
      case "sent":
        c.header("Cache-Control", "no-store");
        return c.json({
          outcome: "sent",
          id: result.id,
          clanName: result.clanName,
          kind: result.kind,
          targetKind: result.targetKind,
          target: result.targetLabel,
        });
      case "cooldown": {
        const seconds = Math.max(1, Math.ceil((Date.parse(result.retryAt) - nowMs) / 1000));
        c.header("Retry-After", String(seconds));
        return c.json(
          {
            error: { code: "ping_cooldown", message: "You can call out again in a few minutes" },
            retryAt: result.retryAt,
          },
          429,
        );
      }
      case "rate_limited":
        return errorResponse(c, 429, "ping_rate_limited", "Your clan has called out a lot lately");
      case "not_in_clan":
        return errorResponse(c, 409, "not_in_clan", "You are not in a clan");
      case "too_new":
        return errorResponse(
          c,
          409,
          "too_new",
          "Calls start 24 hours after joining a clan",
        );
      case "invalid_kind":
        return errorResponse(c, 400, "invalid_ping", "kind must be hold, help or strike");
      case "invalid_target":
        return errorResponse(
          c,
          400,
          "invalid_ping_target",
          "Pick a named landmark or one of your dens",
        );
    }
  });
}
