import { defaultLoadout, knownFor } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, type MeResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import {
  creatureLoadout,
  formatLoadoutInput,
  formatLoadoutText,
  knownTechniqueNames,
  parseLoadoutText,
  teachableScrolls,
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

  it("uses the creature's saved loadout when it knows it, else its own level default", () => {
    const known = knownFor({ speciesId: "bognewt", level: 1 });
    const kept = known.slice(0, 2);
    expect(creatureLoadout({ speciesId: "bognewt", loadout: kept })).toEqual(kept);
    expect(creatureLoadout({ speciesId: "bognewt" })).toEqual(
      defaultLoadout("bognewt", undefined, 1),
    );
    expect(creatureLoadout({ speciesId: "reef-puffer", loadout: [] })).toEqual(
      defaultLoadout("reef-puffer", undefined, 1),
    );
    // Something it has not learned is dropped, never fought with (ADR-0195).
    expect(creatureLoadout({ speciesId: "bognewt", loadout: ["mudslap", "nope"] })).toEqual(
      defaultLoadout("bognewt", undefined, 1),
    );
  });

  it("names the techniques a creature knows and the scrolls that can teach more", () => {
    expect(knownTechniqueNames(["tackle", "sludge-spit", "mystery", "tackle"])).toBe(
      "Tackle, Sludge Spit",
    );
    expect(knownTechniqueNames([])).toBe("None yet");
    expect(knownTechniqueNames(undefined)).toBe("None yet");
    expect(
      teachableScrolls({ speciesId: "bognewt", known: ["tackle", "sludge-spit"] }, [
        "scroll-zap",
        "scroll-mudslap",
        "scroll-tackle",
        "scroll-mudslap",
      ]),
    ).toEqual([{ id: "scroll-mudslap", technique: "mudslap", name: "Mudslap" }]);
    expect(teachableScrolls({ speciesId: "bognewt" }, [])).toEqual([]);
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

  it("posts creatureId and scrollId to /creatures/teach", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ taught: true, creature: { id: "c1", known: ["tackle", "bog-surge"] } }),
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
    await expect(client.teachScroll("c1", "scroll-bog-surge")).resolves.toEqual({
      taught: true,
      creature: { id: "c1", known: ["tackle", "bog-surge"] },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/creatures/teach");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      creatureId: "c1",
      scrollId: "scroll-bog-surge",
    });
  });

  it("has friendly copy for loadout and scroll errors", () => {
    const copy = friendlyError(new ApiError(400, "invalid_loadout", "bad loadout"));
    expect(copy.text).toBe("Pick 1 to 4 different techniques this creature knows.");
    expect(friendlyError(new ApiError(400, "invalid_scroll", "bad")).text).toBe(
      "That scroll does not match this creature's types.",
    );
    expect(friendlyError(new ApiError(409, "scroll_missing", "bad")).text).toBe(
      "You do not own that scroll yet.",
    );
  });

  it("keeps the /me response type usable without a loadout (older servers)", () => {
    const me: MeResponse = { userId: "u", profile: null, creatures: [] };
    expect(me.creatures).toEqual([]);
  });
});
