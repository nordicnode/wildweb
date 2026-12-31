import { defaultLoadout } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, type MeResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import {
  creatureLoadout,
  formatLoadoutInput,
  formatLoadoutText,
  parseLoadoutText,
  techniqueCatalogueLines,
} from "../src/loadout";
import { jsonResponse } from "./fakes";

describe("plain-text loadout editor (ADR-0113)", () => {
  it("parses technique ids separated by commas, newlines or spaces", () => {
    expect(parseLoadoutText("sludge-spit, mudslap")).toEqual({
      ok: true,
      loadout: ["sludge-spit", "mudslap"],
    });
    expect(parseLoadoutText("zap\nping\nmudslap\nsludge-spit")).toEqual({
      ok: true,
      loadout: ["zap", "ping", "mudslap", "sludge-spit"],
    });
    expect(parseLoadoutText("zap ping mudslap")).toEqual({
      ok: true,
      loadout: ["zap", "ping", "mudslap"],
    });
    expect(parseLoadoutText("  Sludge Spit ,  MUDSLAP  ")).toEqual({
      ok: true,
      loadout: ["sludge-spit", "mudslap"],
    });
    expect(parseLoadoutText("Sludge Spit")).toEqual({
      ok: true,
      loadout: ["sludge-spit"],
    });
  });

  it("explains bad loadouts instead of guessing", () => {
    expect(parseLoadoutText("")).toEqual({
      ok: false,
      error: "Type 1 to 4 technique ids or names, separated by commas.",
    });
    expect(parseLoadoutText(" , ")).toMatchObject({ ok: false });
    expect(parseLoadoutText("zap, ping, mudslap, sludge-spit, bog-surge")).toEqual({
      ok: false,
      error: "A loadout holds at most 4 techniques.",
    });
    expect(parseLoadoutText("zap, zap")).toEqual({
      ok: false,
      error: "Each technique can only be equipped once.",
    });
    expect(parseLoadoutText("zap, fireball")).toEqual({
      ok: false,
      error: "Unknown technique: fireball.",
    });
  });

  it("formats a loadout as names and as input ids", () => {
    expect(formatLoadoutText(["sludge-spit", "mudslap"])).toBe("Sludge Spit, Mudslap");
    expect(formatLoadoutText(["mystery-move"])).toBe("mystery-move");
    expect(formatLoadoutInput(["sludge-spit", "mudslap"])).toBe("sludge-spit, mudslap");
  });

  it("uses the creature's saved loadout or the species default", () => {
    expect(creatureLoadout({ speciesId: "bognewt", loadout: ["zap", "ping"] })).toEqual([
      "zap",
      "ping",
    ]);
    expect(creatureLoadout({ speciesId: "bognewt" })).toEqual(defaultLoadout("bognewt"));
    expect(creatureLoadout({ speciesId: "reef-puffer", loadout: [] })).toEqual(
      defaultLoadout("reef-puffer"),
    );
  });

  it("lists the launch technique catalogue as plain text", () => {
    const lines = techniqueCatalogueLines();
    expect(lines).toHaveLength(80);
    expect(lines[0]).toBe("Sludge Spit (sludge-spit) · mire special · 6 STA");
    expect(lines[39]).toBe("Drizzle Call (drizzle-call) · tide status · 12 STA");
    expect(lines[79]).toBe("Second Wind (second-wind) · plain status · 0 STA");
  });
});

describe("loadout API call and error copy", () => {
  it("posts creatureId and loadout to /creatures/loadout", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ creature: { id: "c1", loadout: ["zap", "ping"] } }),
    );
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.setLoadout("c1", ["zap", "ping"])).resolves.toEqual({
      creature: { id: "c1", loadout: ["zap", "ping"] },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/creatures/loadout");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
    expect(JSON.parse(String(init.body))).toEqual({ creatureId: "c1", loadout: ["zap", "ping"] });
  });

  it("has friendly copy for invalid_loadout", () => {
    const copy = friendlyError(new ApiError(400, "invalid_loadout", "bad loadout"));
    expect(copy.text).toBe("Pick 1 to 4 different techniques that exist.");
  });

  it("keeps the /me response type usable without a loadout (older servers)", () => {
    const me: MeResponse = { userId: "u", profile: null, creatures: [] };
    expect(me.creatures).toEqual([]);
  });
});
