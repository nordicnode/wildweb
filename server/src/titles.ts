import {
  canEquipTitle,
  earnedTitleIds,
  levelForXp,
  newlyEarnedTitleIds,
  nextTitle,
  type TitleFacts,
  type TitleView,
  titleLedgerLine,
  titleNameFor,
  titleViews,
} from "@wildweb/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Titles and milestones (ADR-0260): the Worker reads the trainer's facts (top
// creature level, dens taken, tribe, and later bond and seasons), turns them
// into the shared ledger view and records newly earned titles in
// `player_titles` (migration 0084). The client sends only an equip request; the
// Worker decides whether the title is earned or owned. Nothing about browsing
// is ever read, stored or logged.

export interface TitleRouteContext {
  requireAuth: MiddlewareHandler<AppEnv>;
  enforceRateLimit: MiddlewareHandler<AppEnv>;
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  now: () => number;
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

/** The trainer's facts for the ledger, read from their own profile and roster. */
export async function titleFacts(repository: GameRepository, userId: string): Promise<TitleFacts> {
  const [profile, creatures, densTaken] = await Promise.all([
    repository.getProfile(userId),
    repository.listCreatures(userId),
    repository.countDenWins(userId),
  ]);
  let topLevel = 0;
  for (const creature of creatures) {
    topLevel = Math.max(topLevel, levelForXp(creature.xp ?? 0));
  }
  return {
    topLevel,
    densTaken,
    tribePicked: profile?.tribeId ? 1 : 0,
    // The bond and season systems are not on main yet (ADR-0260).
    topBond: 0,
    seasonsFinished: 0,
  };
}

export interface TitleLedger {
  facts: TitleFacts;
  titles: TitleView[];
  earned: number;
  total: number;
  next: TitleView | null;
  line: string;
  earnedIds: string[];
}

/** Facts + stored ledger -> the full view, recording any newly earned titles. */
export async function titleLedger(
  repository: GameRepository,
  userId: string,
  now: number,
): Promise<TitleLedger> {
  const facts = await titleFacts(repository, userId);
  const stored = await repository.listPlayerTitles(userId).catch(() => []);
  const earnedAt: Record<string, string> = {};
  for (const row of stored) {
    earnedAt[row.titleId] = row.earnedAt;
  }
  let views = titleViews(facts, earnedAt);
  const newly = newlyEarnedTitleIds(views, Object.keys(earnedAt));
  if (newly.length > 0) {
    try {
      const stamp = new Date(now).toISOString();
      const added = await repository.notePlayerTitles(userId, newly, now);
      for (const id of added) {
        earnedAt[id] = stamp;
      }
      views = titleViews(facts, earnedAt);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "title_note_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }
  const earnedIds = earnedTitleIds(views);
  return {
    facts,
    titles: views,
    earned: earnedIds.length,
    total: views.length,
    next: nextTitle(views),
    line: titleLedgerLine(views),
    earnedIds,
  };
}

export function registerTitleRoutes(app: Hono<AppEnv>, ctx: TitleRouteContext): void {
  app.get("/me/titles", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const ledger = await titleLedger(repository, userId, ctx.now());
    const profile = await repository.getProfile(userId);
    const owned = await repository.listOwnedTitles(userId).catch(() => [] as string[]);
    const equipped = profile?.title ?? null;
    return c.json({
      facts: ledger.facts,
      titles: ledger.titles,
      earned: ledger.earned,
      total: ledger.total,
      next: ledger.next,
      line: ledger.line,
      equipped,
      equippedName: titleNameFor(equipped),
      owned: owned.filter((slug) => canEquipTitle(slug, ledger.earnedIds, owned)),
    });
  });

  app.post("/me/titles/equip", ctx.requireAuth, ctx.enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const body = await readBody(c);
    if (!body || !("titleId" in body)) {
      return errorResponse(c, 400, "bad_request", "titleId is required (null clears it)");
    }
    const raw = body.titleId;
    if (raw !== null && typeof raw !== "string") {
      return errorResponse(c, 400, "bad_request", "titleId must be a title id or null");
    }
    const slug = raw === null ? null : raw.trim().toLowerCase();
    const ledger = await titleLedger(repository, userId, ctx.now());
    const owned = await repository.listOwnedTitles(userId).catch(() => [] as string[]);
    if (!canEquipTitle(slug, ledger.earnedIds, owned)) {
      return errorResponse(c, 400, "title_not_earned", "Earn or buy that title first");
    }
    const profile = await repository.setProfileTitle(userId, slug);
    if (!profile) {
      return errorResponse(c, 404, "profile_missing", "No trainer profile yet");
    }
    const name = titleNameFor(slug);
    return c.json({
      equipped: slug,
      equippedName: name,
      line: name ? `Title equipped: ${name}.` : "Title cleared.",
    });
  });
}
