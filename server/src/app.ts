import {
  ACTION_COSTS,
  BIOMES,
  CREATURE_STATS,
  canTeach,
  cleanTrainerName,
  createRng,
  effectiveOrders,
  firstWildReady,
  GAME_VERSION,
  getScroll,
  INVENTORY_MAX_STACK,
  inventoryView,
  isItemId,
  isScrollId,
  isWildDenKey,
  knownTechniques,
  koStateAt,
  levelForXp,
  loadoutFor,
  maxOrderSlots,
  parseLoadout,
  parseOrders,
  rollStarter,
  SCOUT_EGG,
  STARTER_ITEM_ID,
  STAT7_KEYS,
  speciesTypes,
  starterSeed,
  TRADER,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
  trainerNameFromSeed,
} from "@wildweb/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { registerAccountRoutes } from "./account";
import { registerActivityRoutes } from "./activity";
import { createSupabaseVerifier, type TokenVerifier } from "./auth";
import { registerBlightRoutes } from "./blight";
import { awardBondSafely, registerBondRoutes } from "./bond";
import { registerBreedRoutes } from "./breeding";
import { registerBustleRoutes } from "./bustle";
import { registerChallengeRoutes } from "./challenge";
import { registerChronicleRoutes } from "./chronicle";
import { noteClan, presentClan, registerClanRoutes } from "./clans";
import {
  configuredExtensionIds,
  configuredFirefoxRedirectHosts,
  isAllowedExtensionOrigin,
  type ServerEnv,
} from "./config";
import { registerCraftRoutes } from "./crafting";
import { registerDenBattleRoutes } from "./den-battle";
import { registerEggRoutes } from "./eggs";
import { registerEncounterRoutes } from "./encounters";
import { errorResponse } from "./errors";
import { registerEvolutionRoutes } from "./evolution";
import { registerGiftRoutes } from "./gifting";
import { registerHeartStrikeRoutes } from "./heart-strike";
import { createJsonLogger, type Logger } from "./logging";
import { defaultMapCache, type MapCache, registerMapRoutes } from "./map";
import { registerMaterialRoutes } from "./materials";
import { grantSquadXpSafely, grantXpSafely } from "./progress";
import { noteQuest, registerQuestRoutes } from "./quests";
import { createSupabaseRateLimiter, DEFAULT_RATE_LIMIT, type RateLimiter } from "./rate-limit";
import { registerReleaseRoutes } from "./release";
import type { CreatureRecord, GameRepository, TribeCounts } from "./repository";
import { noteRenown, registerSeasonRoutes } from "./seasons";
import { createSupabaseRepository } from "./supabase-repository";
import { createSupabaseRpc, hasSupabaseConfig } from "./supabase-rpc";
import { registerTendRoutes } from "./tend";
import { registerTitleRoutes } from "./titles";
import { registerTraderRoutes } from "./trader";
import { registerTrailRoutes } from "./trail";
import { createControlSource, registerTribeRoutes } from "./tribes";
import { createTurnstileVerifier, type TurnstileVerifier } from "./turnstile";
import {
  isAllowedTurnstileRedirect,
  isSafeSiteKey,
  renderTurnstilePage,
  turnstilePageCsp,
} from "./turnstile-page";
import { registerVillageFavourRoutes } from "./village";
import { registerVillageRoutes } from "./villages";
import {
  createDenTargets,
  createDohResolver,
  type DomainResolver,
  denTargetError,
} from "./wild-sites";
import { createPulseSource, registerWorldRoutes } from "./world";
import { registerWorldBossRoutes } from "./world-boss";

export interface AppVariables {
  requestId: string;
  userId: string | undefined;
  tokenIssuedAt: number | null | undefined;
}

export type AppEnv = {
  Bindings: ServerEnv;
  Variables: AppVariables;
};

export interface AppDeps {
  tokenVerifier?: TokenVerifier;
  logger?: Logger;
  rateLimiter?: RateLimiter;
  repository?: GameRepository;
  turnstileVerifier?: TurnstileVerifier;
  gameSeed?: string;
  /** Battle seed source; defaults to 128 random bits. Tests inject a fixed one. */
  battleSeed?: () => string;
  now?: () => number;
  rateLimit?: number;
  /** DNS check for wild sites (ADR-0043); defaults to Cloudflare DNS-over-HTTPS. Tests inject one. */
  domainResolver?: DomainResolver;
  /** Map file Cache API (ADR-0132); defaults to the Worker Cache API, tests inject one. */
  mapCache?: MapCache | null;
  /** Supabase HTTP for account export/deletion (ADR-0585); tests inject a stub. */
  accountFetch?: typeof fetch;
  extend?: (app: Hono<AppEnv>) => void;
}

export const ALLOWED_METHODS = "GET,POST,DELETE,OPTIONS";
export const ALLOWED_HEADERS = "Authorization,Content-Type";

const DEFAULT_GAME_SEED = "wildweb-dev-seed";

function bearerToken(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

async function readJsonObject(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function smallestTribe(counts: TribeCounts): TribeId {
  let best: TribeId = "mossborn";
  for (const id of TRIBE_IDS) {
    if (counts[id] < counts[best]) {
      best = id;
    }
  }
  return best;
}

/**
 * The playing loadout of a stored creature (ADR-0195): its saved ids that it
 * still knows, else the default for its own level, genome and taught moves.
 * Every route answers this same list, and battles use it too.
 */
function loadoutOf(
  creature: Pick<CreatureRecord, "speciesId" | "xp" | "genome" | "knownTechniques" | "loadout">,
): string[] {
  return loadoutFor(
    {
      speciesId: creature.speciesId,
      level: levelForXp(creature.xp ?? 0),
      genome: creature.genome ?? null,
      taught: creature.knownTechniques ?? [],
    },
    creature.loadout ?? null,
  );
}

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const logger = deps.logger ?? createJsonLogger();
  const now = deps.now ?? Date.now;
  const verifierCache = new Map<string, TokenVerifier>();
  // Verified wild dens and the soft daily cap (ADR-0043). The site a player action
  // names is checked and turned into a den key here; it is never logged or stored.
  const denTargets = createDenTargets({
    resolver: deps.domainResolver ?? createDohResolver(),
    logger,
  });

  const resolveVerifier = (env: ServerEnv): TokenVerifier => {
    if (deps.tokenVerifier) {
      return deps.tokenVerifier;
    }
    const key = env.SUPABASE_JWT_SECRET
      ? `hs256:${env.SUPABASE_JWT_SECRET}`
      : `jwks:${env.SUPABASE_URL ?? "none"}`;
    let verifier = verifierCache.get(key);
    if (!verifier) {
      verifier = createSupabaseVerifier(env, now);
      verifierCache.set(key, verifier);
    }
    return verifier;
  };

  // One limiter per Supabase project per isolate, so its bounded fallback
  // budget (used only while the database counter fails) persists across
  // requests instead of resetting on each one.
  const limiterCache = new Map<string, RateLimiter>();

  const resolveRateLimiter = (env: ServerEnv): RateLimiter | null => {
    if (deps.rateLimiter) {
      return deps.rateLimiter;
    }
    if (!hasSupabaseConfig(env)) {
      return null;
    }
    const key = env.SUPABASE_URL.trim();
    let limiter = limiterCache.get(key);
    if (!limiter) {
      limiter = createSupabaseRateLimiter(createSupabaseRpc(env), {
        limit: deps.rateLimit ?? DEFAULT_RATE_LIMIT,
        now,
        logger,
      });
      limiterCache.set(key, limiter);
    }
    return limiter;
  };

  const resolveRepository = (env: ServerEnv): GameRepository | null => {
    if (deps.repository) {
      return deps.repository;
    }
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      return createSupabaseRepository(env);
    }
    return null;
  };

  const resolveTurnstile = (env: ServerEnv): TurnstileVerifier | null => {
    if (deps.turnstileVerifier) {
      return deps.turnstileVerifier;
    }
    if (env.TURNSTILE_SECRET_KEY) {
      return createTurnstileVerifier(env.TURNSTILE_SECRET_KEY);
    }
    return null;
  };

  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const startedAt = now();
    let failed = false;
    try {
      await next();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      c.header("X-Request-Id", requestId);
      const userId = c.get("userId");
      const fields: Record<string, string | number | boolean> = {
        requestId,
        method: c.req.method,
        status: failed ? 500 : c.res.status,
        durationMs: Math.max(0, now() - startedAt),
      };
      if (userId) {
        fields.userId = userId;
      }
      if (failed) {
        logger.error("request_failed", fields);
      } else {
        logger.info("request_completed", fields);
      }
    }
  });

  app.use("*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (!origin) {
      await next();
      return;
    }
    c.header("Vary", "Origin");
    if (isAllowedExtensionOrigin(c.env, origin)) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Methods", ALLOWED_METHODS);
      c.header("Access-Control-Allow-Headers", ALLOWED_HEADERS);
      if (c.req.method === "OPTIONS") {
        c.header("Access-Control-Max-Age", "600");
        return c.body(null, 204);
      }
      await next();
      return;
    }
    if (c.req.method === "OPTIONS") {
      return errorResponse(c, 403, "cors_forbidden", "Origin not allowed");
    }
    await next();
  });

  const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
    const token = bearerToken(c.req.header("authorization"));
    if (!token) {
      return errorResponse(c, 401, "unauthorized", "Missing bearer token");
    }
    let principal: Awaited<ReturnType<TokenVerifier>> = null;
    try {
      principal = await resolveVerifier(c.env)(token);
    } catch {
      principal = null;
    }
    if (!principal) {
      return errorResponse(c, 401, "unauthorized", "Invalid or expired token");
    }
    c.set("userId", principal.userId);
    c.set("tokenIssuedAt", principal.issuedAt ?? null);
    await next();
  };

  const enforceRateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
    const userId = c.get("userId");
    const limiter = resolveRateLimiter(c.env);
    if (!userId) {
      return errorResponse(c, 401, "unauthorized", "Missing bearer token");
    }
    if (!limiter) {
      return errorResponse(c, 500, "internal_error", "Rate limiter unavailable");
    }
    const decision = await limiter.consume(userId);
    if (!decision.allowed) {
      c.header("Retry-After", String(decision.retryAfterSeconds));
      return errorResponse(c, 429, "rate_limited", "Too many requests");
    }
    await next();
  };

  app.get("/health", (c) => c.json({ ok: true, version: GAME_VERSION }));

  app.get("/turnstile", async (c) => {
    const redirectUri = c.req.query("redirect_uri");
    const firefoxHosts = await configuredFirefoxRedirectHosts(c.env);
    if (!isAllowedTurnstileRedirect(redirectUri, configuredExtensionIds(c.env), firefoxHosts)) {
      return errorResponse(c, 400, "bad_request", "Invalid redirect_uri");
    }
    // The Worker's configured site key always wins; a query value must match it.
    const envSiteKey = c.env.TURNSTILE_SITE_KEY;
    const querySiteKey = c.req.query("sitekey");
    if (envSiteKey && querySiteKey && querySiteKey !== envSiteKey) {
      return errorResponse(c, 400, "bad_request", "Site key does not match Worker configuration");
    }
    const siteKey = envSiteKey || querySiteKey;
    if (!isSafeSiteKey(siteKey)) {
      return errorResponse(c, 400, "bad_request", "Missing or invalid sitekey");
    }
    const nonce = crypto.randomUUID().replace(/-/g, "");
    c.header("Content-Security-Policy", turnstilePageCsp(nonce));
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(renderTurnstilePage({ siteKey, redirectUri, nonce }));
  });

  app.get("/me", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const profile = await repository.getProfile(userId);
    const creatures = profile ? await repository.listCreatures(userId) : [];
    const eggs = profile ? await repository.listEggs(userId) : [];
    // KO recovery is computed on read (ADR-0031): a KO whose time has passed
    // shows as home with no write and no cron.
    const nowMs = now();
    const clanView = profile
      ? await repository.clanForPlayer(userId, nowMs)
      : { clan: null, cooldownUntil: null };
    const guardedDens = profile ? await repository.listGuardedDens(userId, nowMs) : [];
    const inventory = profile ? await repository.listMaterials(userId) : [];
    // Active site lures (ADR-0146): only sent when one stands, so the plain /me
    // shape of a player with no lure is unchanged.
    const lures = profile ? await repository.listLures(nowMs) : [];
    const titles = profile ? await repository.listTitles(userId) : [];
    // Before the tribe pick the counts and den standings ride along, so the
    // tribe cards can show the underdog bonus first (onboarding O8,
    // ADR-0160: under a quarter of held den strength, not fewest members).
    // Server-derived; the pick itself still re-checks everything.
    const tribeCounts = profile && !profile.tribeId ? await repository.getTribeCounts() : null;
    const tribeStandings = tribeCounts
      ? (await control.current(repository, nowMs)).tribes.map((s) => ({
          tribe: s.tribe,
          underdog: s.underdog,
        }))
      : null;
    // How many of each species the player owns: the client says why a creature
    // cannot be released before the player taps (ADR-0167).
    const speciesCounts = new Map<string, number>();
    for (const creature of creatures) {
      speciesCounts.set(creature.speciesId, (speciesCounts.get(creature.speciesId) ?? 0) + 1);
    }
    return c.json({
      userId,
      profile,
      // The guaranteed first wild creature is still owed (ADR-0127): the panel rolls
      // this site's creature with `firstWild`, as the Worker will at catch time.
      firstWildReady: firstWildReady(profile),
      creatures: creatures.map((creature) => {
        const level = levelForXp(creature.xp ?? 0);
        const known = knownTechniques({
          speciesId: creature.speciesId,
          level,
          genome: creature.genome ?? null,
          taught: creature.knownTechniques ?? [],
        });
        const loadout = loadoutOf(creature);
        const maxRules = maxOrderSlots({ level, bond: creature.bond ?? 0 });
        return {
          ...creature,
          ...koStateAt(creature.status, creature.koUntil, nowMs),
          loadout,
          sameSpeciesCount: speciesCounts.get(creature.speciesId) ?? 1,
          known,
          taught: creature.knownTechniques ?? [],
          heldItem: creature.heldItem ?? null,
          orders: effectiveOrders(creature.orders, loadout, { maxRules }),
        };
      }),
      eggs,
      scrolls: profile?.scrolls ?? [],
      inventory,
      ...(lures.length > 0 ? { lures } : {}),
      clan: clanView.clan ? presentClan(clanView.clan) : null,
      clanCooldownUntil: clanView.cooldownUntil,
      ...(titles.length > 0 ? { titles } : {}),
      ...(tribeCounts
        ? {
            tribeNudge: {
              smallestTribe: smallestTribe(tribeCounts),
              counts: tribeCounts,
              standings: tribeStandings ?? [],
            },
          }
        : {}),
      guardedDens: guardedDens.map((den) => ({
        domain: den.domain,
        biome: den.biome,
        ownerTribe: den.ownerTribe,
        tier: den.tier,
      })),
    });
  });

  app.post("/auth/complete-signup", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const turnstileToken = body?.turnstileToken;
    if (typeof turnstileToken !== "string" || turnstileToken.trim().length === 0) {
      return errorResponse(c, 400, "turnstile_failed", "Turnstile token is required");
    }

    const turnstile = resolveTurnstile(c.env);
    if (!turnstile) {
      return errorResponse(c, 500, "internal_error", "Turnstile unavailable");
    }
    let verified = false;
    try {
      verified = await turnstile(turnstileToken);
    } catch {
      return errorResponse(c, 503, "turnstile_unavailable", "Turnstile verification unavailable");
    }
    if (!verified) {
      return errorResponse(c, 400, "turnstile_failed", "Turnstile verification failed");
    }

    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    // The display name is public (clan rosters, season top-10), so it is
    // never the Google/GitHub sign-in name: seed a generated trainer name
    // from curated words, picked on the server from the account id (board
    // task #71, ADR-0586). The player may change it once for free below.
    const profile = await repository.createProfileIfMissing(userId, trainerNameFromSeed(userId));
    return c.json({ profile });
  });

  // One free rename (board task #71, ADR-0586): offered at onboarding so the
  // generated name is a starting point, not a label. Postgres owns the
  // once-only flag (migration 0152); later renames are a Trader purchase.
  app.post("/me/rename", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const name = cleanTrainerName(body?.name);
    if (name === null) {
      return errorResponse(
        c,
        400,
        "invalid_trainer_name",
        `Pick a name of 1 to ${TRADER.renameMaxLength} characters`,
      );
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.freeRename(userId, name);
    switch (result.outcome) {
      case "renamed":
        return c.json({ profile: result.profile });
      case "profile_missing":
        return errorResponse(c, 409, "profile_required", "Complete signup first");
      case "free_rename_used":
        return errorResponse(
          c,
          409,
          "free_rename_used",
          "You have used your free rename. The Trader can rename you again.",
        );
      case "trainer_name_taken":
        return errorResponse(
          c,
          409,
          "trainer_name_taken",
          "Another trainer already uses that name",
        );
      case "invalid_trainer_name":
        return errorResponse(
          c,
          400,
          "invalid_trainer_name",
          `Pick a name of 1 to ${TRADER.renameMaxLength} characters`,
        );
    }
  });

  app.post("/me/tribe", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const tribeId = body?.tribeId;
    if (typeof tribeId !== "string" || !Object.hasOwn(TRIBES, tribeId)) {
      return errorResponse(c, 400, "invalid_tribe", "Unknown tribe");
    }

    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.pickTribe(userId, tribeId as TribeId);
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "invalid_tribe") {
      return errorResponse(c, 400, "invalid_tribe", "Unknown tribe");
    }
    if (result.outcome === "already_picked") {
      return errorResponse(c, 409, "tribe_locked", "Tribe already picked");
    }

    const counts = await repository.getTribeCounts();
    return c.json({
      profile: result.profile,
      nudge: {
        smallestTribe: smallestTribe(counts),
        counts,
      },
    });
  });

  app.post("/me/hatch", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const profile = await repository.getProfile(userId);
    if (!profile) {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }

    const gameSeed = deps.gameSeed ?? c.env.GAME_SEED ?? DEFAULT_GAME_SEED;
    const roll = rollStarter(starterSeed(gameSeed, userId));
    // The old +1 Care bonus for picking the smallest tribe is gone (ADR-0160):
    // the underdog boost in energyCapFor/biome control replaces it.
    const result = await repository.hatchStarter(userId, roll.speciesId, roll.stats, 0);
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "already_hatched") {
      return errorResponse(c, 409, "already_hatched", "Starter already hatched");
    }
    await noteRenown(repository, userId, now(), "hatch", control);
    return c.json({ creature: result.creature }, 201);
  });

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // XP/TP for play that already succeeded (ADR-0040). Best effort: a failed
  // award is logged and never fails or undoes the action itself.
  const logAwardFailure = (userId: string) => () =>
    logger.error("award_progress_failed", { userId });

  app.post("/scout", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    // Scout, guard and every other den action name the den by `site` (ADR-0043):
    // curated domains as before, wild sites verified and keyed here.
    const target = await denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const { key: domain, biome } = target.den;

    const nowMs = now();
    const gameSeed = deps.gameSeed ?? c.env.GAME_SEED ?? DEFAULT_GAME_SEED;
    // Past the day's full-odds wild actions the egg chance tapers (never zero).
    const factor = await denTargets.rewardFactor(repository, userId, target.den, nowMs);
    const eggRoll = createRng(`scout:${gameSeed}:${userId}:${domain}:${nowMs}`).nextFloat();
    const eggSpeciesId = eggRoll < SCOUT_EGG.chance * factor ? BIOMES[biome].nativeSpecies : null;

    const result = await repository.scoutDen({
      userId,
      domain,
      biome,
      cost: ACTION_COSTS.scout,
      now: nowMs,
      eggSpeciesId,
    });
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "insufficient_energy") {
      return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
    }
    await noteQuest(repository, userId, nowMs, {
      kind: "scout",
      biome,
      wilds: isWildDenKey(domain),
    });
    await noteClan(repository, userId, nowMs, "scout");
    await grantSquadXpSafely(repository, userId, "scout", { nowMs }, logAwardFailure(userId));
    await noteRenown(repository, userId, nowMs, "scout", control);
    const guardNames = await repository
      .getDisplayNames(result.guards.map((guard) => guard.playerId))
      .catch(() => new Map<string, string>());
    return c.json({
      domain: result.den.domain,
      denKey: result.den.domain,
      biome: result.den.biome,
      ownerTribe: result.den.ownerTribe,
      strength: result.den.strength,
      // Den story (ADR-0710): how often it changed hands and when last.
      flipCount: result.den.flipCount ?? 0,
      flippedAt: result.den.flippedAt ?? null,
      guards: result.guards.map((guard) => ({
        creatureId: guard.creatureId,
        playerId: guard.playerId,
        playerName: guardNames.get(guard.playerId) ?? null,
        speciesId: guard.speciesId,
        postedAt: guard.postedAt,
      })),
      egg: result.egg,
      favour: result.favour,
      energy: result.energy,
      energyUpdatedAt: result.energyUpdatedAt,
    });
  });

  app.post("/guard", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const target = await denTargets.resolve(c.env, repository, body);
    if (!target.ok) {
      return denTargetError(c, target);
    }
    const { key: domain, biome } = target.den;
    await denTargets.rewardFactor(repository, userId, target.den, now());

    const guardNow = now();
    const result = await repository.guardDen({
      userId,
      creatureId,
      domain,
      biome,
      cost: ACTION_COSTS.guard,
      now: guardNow,
    });
    if (result.outcome === "profile_missing") {
      return errorResponse(c, 409, "profile_required", "Complete signup first");
    }
    if (result.outcome === "tribe_required") {
      return errorResponse(c, 409, "tribe_required", "Pick a tribe first");
    }
    if (result.outcome === "insufficient_energy") {
      return errorResponse(c, 409, "insufficient_energy", "Not enough energy");
    }
    if (result.outcome === "creature_not_found") {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    if (result.outcome === "creature_ko") {
      return errorResponse(c, 409, "creature_ko", "Creature is recovering from KO");
    }
    if (result.outcome === "creature_posted") {
      return errorResponse(c, 409, "creature_posted", "Creature is already posted");
    }
    if (result.outcome === "post_cap") {
      return errorResponse(c, 409, "post_cap", "Maximum posted creatures reached");
    }
    if (result.outcome === "enemy_den") {
      return errorResponse(
        c,
        409,
        "enemy_den",
        "Another tribe holds this den; challenge it instead of guarding",
      );
    }
    if (result.outcome !== "guarded" && result.outcome !== "refreshed") {
      return errorResponse(c, 500, "internal_error", "Internal server error");
    }
    await noteQuest(repository, userId, guardNow, {
      kind: "guard",
      biome,
      wilds: isWildDenKey(domain),
    });
    await noteClan(repository, userId, guardNow, "guard");
    await noteRenown(repository, userId, guardNow, "guard", control);
    await grantXpSafely(
      repository,
      userId,
      result.guard.creatureId,
      result.outcome === "guarded" ? "guardPosted" : "guardRefreshed",
      undefined,
      logAwardFailure(userId),
    );
    // Guarding time builds bond (ADR-0175); best effort, never fails the post.
    const bondChanges = await awardBondSafely(
      repository,
      {
        userId,
        now: guardNow,
        source: "guard",
        targets: [result.guard.creatureId],
      },
      logAwardFailure(userId),
    );
    const bondChange = bondChanges.find((change) => change.creatureId === result.guard.creatureId);
    // Den story (ADR-0710): same best-effort names + flip fields scout sends,
    // so guarding does not blank the "Guarded by ..." / story lines.
    const guardNames = await repository
      .getDisplayNames(result.guards.map((guard) => guard.playerId))
      .catch(() => new Map<string, string>());
    return c.json({
      domain: result.den.domain,
      denKey: result.den.domain,
      biome: result.den.biome,
      ownerTribe: result.den.ownerTribe,
      strength: result.den.strength,
      flipCount: result.den.flipCount ?? 0,
      flippedAt: result.den.flippedAt ?? null,
      guard: {
        creatureId: result.guard.creatureId,
        playerId: result.guard.playerId,
        playerName: guardNames.get(result.guard.playerId) ?? null,
        speciesId: result.guard.speciesId,
        postedAt: result.guard.postedAt,
      },
      guards: result.guards.map((guard) => ({
        creatureId: guard.creatureId,
        playerId: guard.playerId,
        playerName: guardNames.get(guard.playerId) ?? null,
        speciesId: guard.speciesId,
        postedAt: guard.postedAt,
      })),
      refreshed: result.outcome === "refreshed",
      energy: result.energy,
      energyUpdatedAt: result.energyUpdatedAt,
      ...(bondChange ? { bond: bondChange.bond, bondTier: bondChange.bondTier } : {}),
    });
  });

  // Spend training points on one stat (creature depth D2, ADR-0040).
  app.post("/creatures/train", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const stat = body?.stat;
    const points = body?.points ?? 1;
    if (typeof stat !== "string" || !(STAT7_KEYS as readonly string[]).includes(stat)) {
      return errorResponse(c, 400, "invalid_stat", "stat must be one of the seven stats");
    }
    if (
      typeof points !== "number" ||
      !Number.isInteger(points) ||
      points < 1 ||
      points > CREATURE_STATS.tpPerStat
    ) {
      return errorResponse(c, 400, "bad_request", "points must be a whole number 1-40");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.trainCreature({
      userId,
      creatureId: creatureId.toLowerCase(),
      stat,
      points,
    });
    switch (result.outcome) {
      case "trained":
        return c.json({ creature: result.creature });
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "no_points":
        return errorResponse(c, 409, "no_training_points", "Not enough training points");
      case "stat_cap":
        return errorResponse(c, 409, "training_stat_cap", "That stat is fully trained (40)");
      case "total_cap":
        return errorResponse(c, 409, "training_total_cap", "All 120 training points are assigned");
      default:
        return errorResponse(c, 400, "bad_request", "Invalid training request");
    }
  });

  // Equip a loadout of 1-4 different techniques on a creature (battle engine
  // v2 core, ADR-0113). Free and allowed in any state, like training; the
  // Worker checks the ids against data/techniques.json, Postgres checks shape.
  app.post("/creatures/loadout", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const creature = await repository.getCreature(userId, creatureId.toLowerCase());
    if (!creature) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    const knownOf = (record: typeof creature) =>
      knownTechniques({
        speciesId: record.speciesId,
        level: levelForXp(record.xp ?? 0),
        genome: record.genome ?? null,
        taught: record.knownTechniques ?? [],
      });
    const known = knownOf(creature);
    const parsed = parseLoadout(body?.loadout, known);
    if (!parsed.ok) {
      return errorResponse(
        c,
        400,
        "invalid_loadout",
        "loadout must list 1 to 4 different techniques this creature knows",
      );
    }
    const result = await repository.setCreatureLoadout({
      userId,
      creatureId: creatureId.toLowerCase(),
      loadout: parsed.loadout,
    });
    switch (result.outcome) {
      case "updated":
        return c.json({
          creature: {
            ...result.creature,
            loadout: loadoutOf(result.creature),
            known,
            taught: result.creature.knownTechniques ?? [],
          },
        });
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      default:
        return errorResponse(
          c,
          400,
          "invalid_loadout",
          "loadout must list 1 to 4 different technique ids",
        );
    }
  });

  // Teach an owned reusable technique scroll to a creature (B5, ADR-0195):
  // the scroll's technique must match one of the creature's types or be Plain.
  // The Worker checks the scroll and eligibility; Postgres checks ownership.
  app.post("/creatures/teach", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    const scrollId = body?.scrollId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    if (!isScrollId(scrollId)) {
      return errorResponse(c, 400, "invalid_scroll", "Unknown scroll");
    }
    const scroll = getScroll(scrollId);
    if (!scroll) {
      return errorResponse(c, 400, "invalid_scroll", "Unknown scroll");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const creature = await repository.getCreature(userId, creatureId.toLowerCase());
    if (!creature) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    if (!canTeach(speciesTypes(creature.speciesId), scroll.technique)) {
      return errorResponse(
        c,
        400,
        "invalid_scroll",
        "That scroll does not match this creature's types",
      );
    }
    const knownBefore = knownTechniques({
      speciesId: creature.speciesId,
      level: levelForXp(creature.xp ?? 0),
      genome: creature.genome ?? null,
      taught: creature.knownTechniques ?? [],
    });
    if (knownBefore.includes(scroll.technique)) {
      return c.json({
        taught: false,
        creature: {
          ...creature,
          known: knownBefore,
          taught: creature.knownTechniques ?? [],
          loadout: loadoutOf(creature),
        },
      });
    }
    const result = await repository.teachCreatureScroll({
      userId,
      creatureId: creatureId.toLowerCase(),
      scrollId: scroll.id,
      technique: scroll.technique,
    });
    switch (result.outcome) {
      case "taught":
      case "already_known": {
        const known = knownTechniques({
          speciesId: result.creature.speciesId,
          level: levelForXp(result.creature.xp ?? 0),
          genome: result.creature.genome ?? null,
          taught: result.creature.knownTechniques ?? [],
        });
        return c.json({
          taught: result.outcome === "taught",
          creature: {
            ...result.creature,
            known,
            taught: result.creature.knownTechniques ?? [],
            loadout: loadoutOf(result.creature),
          },
        });
      }
      case "missing_scroll":
        return errorResponse(c, 409, "scroll_missing", "You do not own that scroll");
      case "invalid_technique":
        return errorResponse(c, 400, "invalid_scroll", "Unknown scroll");
      default:
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
  });

  // Equip or clear one held item on a creature (battle engine v2 B2b, ADR-0116).
  // Free and allowed in any state, like training and loadouts; the Worker
  // checks the item id against data/items.json, Postgres checks the slug shape.
  app.post("/creatures/item", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const rawItem = body?.item;
    let item: string | null;
    if (rawItem === null) {
      item = null;
    } else if (typeof rawItem === "string" && isItemId(rawItem)) {
      item = rawItem;
    } else {
      return errorResponse(c, 400, "invalid_item", "item must be a held item id or null");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const result = await repository.setCreatureItem({
      userId,
      creatureId: creatureId.toLowerCase(),
      item,
    });
    switch (result.outcome) {
      case "updated":
        return c.json({
          creature: { ...result.creature, heldItem: result.creature.heldItem ?? null },
        });
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      case "item_not_owned":
        return errorResponse(
          c,
          409,
          "item_not_owned",
          "You don't own that item yet. Buy it from the Trader.",
        );
      default:
        return errorResponse(c, 400, "invalid_item", "item must be a held item id or null");
    }
  });

  // Owned held items (audit #1, ADR-0150). Every player starts with and keeps
  // one starter item; the Trader sells more.
  app.get("/inventory", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const owned = await repository.listInventory(userId);
    return c.json({
      items: inventoryView(owned),
      starterItemId: STARTER_ITEM_ID,
      maxStack: INVENTORY_MAX_STACK,
    });
  });

  // Save or clear a creature's orders (battle engine v2 B3, ADR-0117). Free
  // and allowed in any state, like training, loadouts and items; the Worker
  // validates the document against data/orders.json and the creature's level
  // slots, Postgres checks the shape, rule ceiling and 1 KB cap. A null orders
  // value clears back to automatic suggested orders.
  app.post("/creatures/orders", requireAuth, enforceRateLimit, async (c) => {
    const userId = c.get("userId") as string;
    const body = await readJsonObject(c);
    const creatureId = body?.creatureId;
    if (typeof creatureId !== "string" || !UUID_RE.test(creatureId)) {
      return errorResponse(c, 400, "bad_request", "creatureId must be a creature id");
    }
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const normalizedId = creatureId.toLowerCase();
    const existing = await repository.getCreature(userId, normalizedId);
    if (!existing) {
      return errorResponse(c, 404, "creature_not_found", "Creature not found");
    }
    const maxRules = maxOrderSlots({
      level: levelForXp(existing.xp ?? 0),
      bond: existing.bond ?? 0,
    });
    const rawOrders = body?.orders === null ? { rules: [] } : body?.orders;
    const parsed = parseOrders(rawOrders, { maxRules });
    if (!parsed.ok) {
      return errorResponse(c, 400, "invalid_orders", parsed.error);
    }
    const result = await repository.setCreatureOrders({
      userId,
      creatureId: normalizedId,
      orders: parsed.orders,
    });
    switch (result.outcome) {
      case "updated": {
        const loadout = loadoutOf(result.creature);
        const slots = maxOrderSlots({
          level: levelForXp(result.creature.xp ?? 0),
          bond: result.creature.bond ?? 0,
        });
        return c.json({
          creature: {
            ...result.creature,
            loadout,
            heldItem: result.creature.heldItem ?? null,
            orders: effectiveOrders(result.creature.orders, loadout, { maxRules: slots }),
          },
        });
      }
      case "creature_not_found":
        return errorResponse(c, 404, "creature_not_found", "Creature not found");
      default:
        return errorResponse(c, 400, "invalid_orders", "Orders must be valid for this creature");
    }
  });

  app.get("/dens/snapshot", async (c) => {
    const repository = resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const snapshot = await repository.listDenSnapshot(now());
    // A strong validator (ADR-0080): the extension refetches every ten minutes
    // and, when nothing changed, the browser's revalidation gets a bodiless 304.
    const body = JSON.stringify(snapshot);
    const etag = await snapshotEtag(body);
    c.header("Cache-Control", "public, max-age=600");
    c.header("ETag", etag);
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    c.header("Content-Type", "application/json; charset=UTF-8");
    return c.body(body);
  });

  // One pulse cache per app instance (per isolate), shared by /world and catches.
  const pulses = createPulseSource();
  // Weekly biome control (ADR-0160), cached for a minute per isolate.
  const control = createControlSource();

  registerWorldRoutes(app, { resolveRepository, pulses, now });
  registerTribeRoutes(app, { resolveRepository, control, now });
  registerSeasonRoutes(app, { resolveRepository, now });
  registerMapRoutes(app, {
    resolveRepository,
    cache: deps.mapCache === undefined ? defaultMapCache() : deps.mapCache,
    now,
  });
  registerBustleRoutes(app, { resolveRepository });

  registerEncounterRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    resolveGameSeed: (env) => deps.gameSeed ?? env.GAME_SEED ?? DEFAULT_GAME_SEED,
    denTargets,
    pulses,
    control,
    now,
  });

  registerTendRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, now });

  registerMaterialRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    resolveGameSeed: (env) => deps.gameSeed ?? env.GAME_SEED ?? DEFAULT_GAME_SEED,
    denTargets,
    pulses,
    now,
  });

  registerCraftRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, denTargets, now });
  registerBondRoutes(app, { requireAuth, enforceRateLimit, resolveRepository });
  registerEvolutionRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, pulses, now });
  registerEggRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, now });
  registerGiftRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, logger, now });
  registerReleaseRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    denTargets,
    pulses,
    now,
  });

  registerTraderRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, pulses, now });

  registerTitleRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, now });

  registerAccountRoutes(app, {
    requireAuth,
    enforceRateLimit,
    now,
    fetchImpl: deps.accountFetch,
  });

  registerBlightRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    denTargets,
    pulses,
    now,
  });

  registerHeartStrikeRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    pulses,
    battleSeed: deps.battleSeed,
    logger,
    now,
  });

  registerWorldBossRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    pulses,
    battleSeed: deps.battleSeed,
    logger,
    now,
  });

  registerQuestRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, pulses, now });

  registerTrailRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, now });

  registerClanRoutes(app, { requireAuth, enforceRateLimit, resolveRepository, now });

  registerBreedRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    resolveGameSeed: (env) => deps.gameSeed ?? env.GAME_SEED ?? DEFAULT_GAME_SEED,
    now,
    logger,
  });

  registerChallengeRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    denTargets,
    battleSeed: deps.battleSeed,
    pulses,
    control,
    logger,
    now,
  });

  registerDenBattleRoutes(app, { requireAuth, enforceRateLimit, resolveRepository });
  registerActivityRoutes(app, { requireAuth, enforceRateLimit, resolveRepository });
  registerChronicleRoutes(app, { requireAuth, enforceRateLimit, resolveRepository });
  registerVillageFavourRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    denTargets,
    now,
  });

  registerVillageRoutes(app, {
    requireAuth,
    enforceRateLimit,
    resolveRepository,
    resolveGameSeed: (env) => deps.gameSeed ?? env.GAME_SEED ?? DEFAULT_GAME_SEED,
    denTargets,
    pulses,
    now,
  });

  deps.extend?.(app);

  app.notFound((c) => errorResponse(c, 404, "not_found", "Route not found"));

  app.onError((error, c) => {
    logger.error("unhandled_error", {
      requestId: c.get("requestId"),
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return errorResponse(c, 500, "internal_error", "Internal server error");
  });

  return app;
}

/** A short strong ETag for a public JSON body. */
export async function snapshotEtag(body: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)),
  );
  let hex = "";
  for (const b of digest.subarray(0, 12)) hex += b.toString(16).padStart(2, "0");
  return `"${hex}"`;
}

/** If-None-Match: "*", or a comma list of tags (weak tags compare by their opaque part). */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === "*" || t === etag);
}
