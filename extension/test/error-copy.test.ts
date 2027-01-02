import { describe, expect, it } from "vitest";
import { ApiError, NETWORK_ERROR_STATUS } from "../src/api";
import { AuthError } from "../src/auth";
import { friendlyError, GAME_ERROR_COPY } from "../src/error-copy";

// Every code the Worker can send (server/src/errors.ts ErrorCode) except the ones
// the panel treats as transport errors.
const SERVER_GAME_CODES = [
  "already_attempted",
  "already_hatched",
  "breed_cap",
  "breed_cooldown",
  "catch_cap",
  "cell_cleansing",
  "cleanse_cap",
  "cleanse_throttled",
  "conflict",
  "creature_ko",
  "creature_not_found",
  "creature_posted",
  "den_cooldown",
  "den_unowned",
  "egg_hatched",
  "egg_not_found",
  "egg_not_ready",
  "enemy_den",
  "first_wild_claimed",
  "heart_cell",
  "heart_gone",
  "insufficient_energy",
  "invalid_domain",
  "invalid_tribe",
  "no_battle",
  "no_spawn",
  "not_blighted",
  "not_ko",
  "own_den",
  "post_cap",
  "profile_required",
  "quest_claimed",
  "quest_incomplete",
  "quest_not_found",
  "quest_reroll_used",
  "roster_full",
  "same_parent",
  "site_not_playable",
  "site_unverified",
  "tend_cap",
  "tend_cooldown",
  "tribe_locked",
  "tribe_required",
  "turnstile_failed",
  "turnstile_unavailable",
  "wild_site_required",
  "wilds_unavailable",
  "world_unavailable",
  "wrong_biome",
];

describe("error copy (ADR-0036)", () => {
  it("has friendly copy for every game refusal the server sends", () => {
    for (const code of SERVER_GAME_CODES) {
      const text = friendlyError(new ApiError(409, code, `raw ${code}`)).text;
      expect(text, code).not.toContain(code);
      expect(text, code).not.toContain("raw");
      expect(Object.hasOwn(GAME_ERROR_COPY, code), code).toBe(true);
    }
  });

  it("offers a retry when the site check could not run (ADR-0043)", () => {
    const failed = friendlyError(new ApiError(503, "site_check_unavailable", "raw"));
    expect(failed).toMatchObject({ kind: "server", retry: true });
    expect(failed.text).not.toContain("site_check");
  });

  it("never shows a raw code or server message for unknown errors", () => {
    const weird = friendlyError(
      new ApiError(400, "bad_request", "creatureId must be a creature id"),
    );
    expect(weird.text).not.toMatch(/bad_request|creatureId/);
    expect(weird.retry).toBe(true);
    const crash = friendlyError(new ApiError(500, "internal_error", "Internal server error"));
    expect(crash).toMatchObject({ kind: "server", retry: true });
    expect(crash.text).not.toMatch(/internal/i);
    expect(friendlyError(new Error("ECONNRESET at foo.ts:12")).text).not.toContain("ECONNRESET");
    expect(friendlyError("weird").kind).toBe("server");
  });

  it("explains an unreachable server with a retry", () => {
    const offline = friendlyError(new ApiError(NETWORK_ERROR_STATUS, "network_error", "x"));
    expect(offline).toMatchObject({ kind: "network", retry: true });
    expect(offline.text).toContain("Can't reach");
    expect(friendlyError(new TypeError("Failed to fetch")).kind).toBe("network");
  });

  it("tells a rate-limited player how long to wait", () => {
    expect(friendlyError(new ApiError(429, "rate_limited", "x", 17)).text).toContain("in 17s");
    expect(friendlyError(new ApiError(429, "rate_limited", "x", 125)).text).toContain("in 3 min");
    const unknownWait = friendlyError(new ApiError(429, "rate_limited", "x"));
    expect(unknownWait).toMatchObject({ kind: "rate", retry: true });
    expect(unknownWait.text).toContain("in a moment");
    expect(friendlyError(new ApiError(409, "tend_cooldown", "x", 1200)).text).toContain("20 min");
  });

  it("sends an expired session back to sign in", () => {
    expect(friendlyError(new ApiError(401, "unauthorized", "Invalid or expired token"))).toEqual({
      text: "Your sign-in has expired. Please sign in again.",
      kind: "auth",
      retry: false,
    });
  });

  it("rewrites sign-in failures without leaking provider details", () => {
    expect(friendlyError(new AuthError("Sign-in was cancelled")).text).toContain("cancelled");
    const failed = friendlyError(new AuthError("Sign-in failed: access_denied"));
    expect(failed.text).not.toContain("access_denied");
    expect(friendlyError(new AuthError("Human verification was cancelled")).text).toContain(
      "human check",
    );
  });

  it("names the other sign-in button when a popup is closed or denied (task #87)", () => {
    const googleClosed = friendlyError(
      new AuthError("Sign-in was cancelled", undefined, {
        provider: "google",
        failure: "closed",
        fallback: "github",
      }),
    );
    expect(googleClosed.text).toBe("Google sign-in isn't open to you yet. Try GitHub.");

    const githubDenied = friendlyError(
      new AuthError("Sign-in failed: access_denied", undefined, {
        provider: "github",
        failure: "denied",
        fallback: "google",
      }),
    );
    expect(githubDenied.text).toBe("GitHub sign-in isn't open to you yet. Try Google.");
    expect(githubDenied.text).not.toContain("access_denied");

    const noFallback = friendlyError(
      new AuthError("Sign-in was cancelled", undefined, {
        provider: "github",
        failure: "closed",
      }),
    );
    expect(noFallback.text).toBe("GitHub sign-in isn't open to you yet. Try again later.");
  });
});
