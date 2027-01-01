import { MAP_CELL_COUNT, MAP_CLOSE_COLS, MAP_CLOSE_ROWS, MAP_FILE_VERSION } from "@wildweb/shared";
import type { Context, Hono } from "hono";
import type { AppEnv } from "./app";
import { errorResponse } from "./errors";
import type { GameRepository } from "./repository";

// Public, unauthenticated map files (ADR-0132, docs/design/map-scale.md).
// Requests carry no auth header, no query, no domain or den key; the Worker
// stores each file in its Cache API. Versioned Close and Village URLs are
// immutable; the World file and curated owners file are short-lived.

export const MAP_WORLD_CACHE_CONTROL = "public, max-age=60";
export const MAP_OWNERS_CACHE_CONTROL = "public, max-age=600";
export const MAP_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export interface MapCache {
  match(request: Request): Promise<Response | null>;
  put(request: Request, response: Response): Promise<void>;
}

interface CacheStorageLike {
  default?: Cache;
}

/** The Worker's Cache API, or null where the runtime has none (tests, Node). */
export function defaultMapCache(): MapCache | null {
  const cache = (globalThis as { caches?: CacheStorageLike }).caches?.default;
  if (!cache) {
    return null;
  }
  return {
    async match(request) {
      try {
        return (await cache.match(request)) ?? null;
      } catch {
        return null;
      }
    },
    async put(request, response) {
      try {
        await cache.put(request, response);
      } catch {
        // Cache API is best effort; the SQL result is still served.
      }
    },
  };
}

export interface MapRouteContext {
  resolveRepository: (env: AppEnv["Bindings"]) => GameRepository | null;
  cache?: MapCache | null;
  now: () => number;
}

function cacheRequest(c: { req: { url: string } }): Request {
  const url = new URL(c.req.url);
  url.search = "";
  url.hash = "";
  return new Request(url.toString(), { method: "GET" });
}

async function cachedJson(
  c: Context<AppEnv>,
  ctx: MapRouteContext,
  cacheControl: string,
  produce: () => Promise<unknown | null>,
): Promise<Response> {
  const request = cacheRequest(c);
  const cache = ctx.cache ?? null;
  if (cache) {
    const hit = await cache.match(request);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set("X-Map-Cache", "hit");
      return new Response(hit.body, { status: hit.status, headers });
    }
  }
  const value = await produce();
  if (value === null) {
    c.header("Cache-Control", "no-store");
    return errorResponse(c, 404, "map_not_found", "Map file not found");
  }
  const response = new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Map-Cache": "miss",
    },
  });
  if (cache) {
    await cache.put(request, response.clone());
  }
  return response;
}

function isDigits(value: string | undefined): value is string {
  return typeof value === "string" && /^[0-9]{1,15}$/.test(value);
}

export function registerMapRoutes(app: Hono<AppEnv>, ctx: MapRouteContext): void {
  app.get("/map/v1/world", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    return cachedJson(c, ctx, MAP_WORLD_CACHE_CONTROL, async () => {
      const file = await repository.mapWorld();
      if (file.v !== MAP_FILE_VERSION) {
        throw new Error("map_world version mismatch");
      }
      return file;
    });
  });

  app.get("/map/v1/owners", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    return cachedJson(c, ctx, MAP_OWNERS_CACHE_CONTROL, async () => {
      const file = await repository.mapCuratedOwners(ctx.now());
      if (file.v !== MAP_FILE_VERSION) {
        throw new Error("map_curated_owners version mismatch");
      }
      return file;
    });
  });

  app.get("/map/v1/close/:tx/:ty/:ver", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const txRaw = c.req.param("tx");
    const tyRaw = c.req.param("ty");
    const verRaw = c.req.param("ver");
    if (!isDigits(txRaw) || !isDigits(tyRaw) || !isDigits(verRaw)) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 404, "map_not_found", "Map tile not found");
    }
    const tx = Number(txRaw);
    const ty = Number(tyRaw);
    if (tx >= MAP_CLOSE_COLS || ty >= MAP_CLOSE_ROWS) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 404, "map_not_found", "Map tile not found");
    }
    return cachedJson(c, ctx, MAP_IMMUTABLE_CACHE_CONTROL, async () => {
      const tile = await repository.mapCloseTile(tx, ty);
      if (!tile || String(tile.ver) !== verRaw) {
        return null;
      }
      return tile;
    });
  });

  app.get("/map/v1/village/:cell/:ward/:ver", async (c) => {
    const repository = ctx.resolveRepository(c.env);
    if (!repository) {
      return errorResponse(c, 500, "internal_error", "Repository unavailable");
    }
    const cellRaw = c.req.param("cell");
    const wardRaw = c.req.param("ward");
    const verRaw = c.req.param("ver");
    if (!isDigits(cellRaw) || !isDigits(wardRaw) || !isDigits(verRaw)) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 404, "map_not_found", "Map file not found");
    }
    const cell = Number(cellRaw);
    const ward = Number(wardRaw);
    if (cell >= MAP_CELL_COUNT || ward !== 0) {
      c.header("Cache-Control", "no-store");
      return errorResponse(c, 404, "map_not_found", "Map file not found");
    }
    return cachedJson(c, ctx, MAP_IMMUTABLE_CACHE_CONTROL, async () => {
      const page = await repository.mapVillage(cell, ward);
      if (!page || String(page.ver) !== verRaw) {
        return null;
      }
      return page;
    });
  });
}
