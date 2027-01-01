import type { Hono } from "hono";
import type { AppEnv } from "./app";
import { CHARTER_TEXT } from "./charter-data";

// Living villages C1, second half (ADR-0521, docs/design/living-villages/villages.md §1):
// the fixed public `/charter` route. One URL, no query, no auth, no player
// data: the device fetches it at most weekly and looks a site up locally, so
// the Worker never learns which site a player is on.

/** The Charter changes only at a season boundary, so a week of caching is safe. */
export const CHARTER_CACHE_CONTROL = "public, max-age=604800";

/** The fixed URL is a constant: nothing about a site or a player can enter it. */
export const CHARTER_PATH = "/charter";

export function registerCharterRoutes(app: Hono<AppEnv>): void {
  app.get(CHARTER_PATH, (c) => {
    c.header("Content-Type", "application/json; charset=utf-8");
    c.header("Cache-Control", CHARTER_CACHE_CONTROL);
    return c.body(CHARTER_TEXT);
  });
}
