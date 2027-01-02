import { defaultLoadout, knownFor } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, type MeResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import {
  creatureKnownMoveIds,
  creatureLoadout,
  formatLoadoutText,
  knownTechniqueNames,
  moveEffectLine,
  movePickerOptions,
  staminaPips,
  teachableScrolls,
  toggleMovePick,
  validateMovePick,
} from "../src/loadout";
import { jsonResponse } from "./fakes";

describe("moves picker (task #125)", () => {
  it("offers only the moves this creature knows, never the whole catalogue", () => {
    // Server-sent known list wins and is cleaned of repeats and unknowns.
    expect(
      creatureKnownMoveIds({
        speciesId: "bognewt",
        known: ["mudslap", "mudslap", "not-a-move", "tackle"],
      }),
    ).toEqual(["mudslap", "tackle"]);
    // Older servers: learnset at its level, parts and taught scrolls.
    const computed = creatureKnownMoveIds({ speciesId: "bognewt", xp: 0, taught: ["zap"] });
    expect(computed).toContain("tackle");
    expect(computed).toContain("sludge-spit");
    expect(computed).toContain("zap");
    expect(computed).not.toContain("mudslap");
    const options = movePickerOptions({ speciesId: "bognewt", known: ["sludge-spit"] }, []);
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      id: "sludge-spit",
      name: "Sludge Spit",
      typeName: "Mire",
      stamina: 6,
      selected: false,
    });
    expect(options[0]?.effect).toContain("40 power");
    expect(options[0]?.effect.toLowerCase()).toContain("poison");
    // No raw id or STA shorthand in anything a player reads.
    const visible = options.map((o) => `${o.name} ${o.typeName} ${o.effect}`).join(" ");
    expect(visible).not.toContain("sludge-spit");
    expect(visible).not.toContain("STA");
  });

  it("taps add and remove, capped at four, and unknown moves cannot be picked", () => {
    const known = ["tackle", "sludge-spit", "mudslap", "mirefield", "leech-mire"];
    expect(toggleMovePick([], "tackle", known)).toEqual(["tackle"]);
    expect(toggleMovePick(["tackle"], "tackle", known)).toEqual([]);
    expect(toggleMovePick(["tackle"], "zap", known)).toBeNull();
    const full = known.slice(0, 4);
    expect(toggleMovePick(full, "leech-mire", known)).toBeNull();
    expect(toggleMovePick(full, "tackle", known)).toEqual(full.slice(1));
    expect(validateMovePick([], known)).toEqual({
      ok: false,
      error: "Pick at least one move.",
    });
    expect(validateMovePick(["zap"], known).ok).toBe(false);
    expect(validateMovePick(full, known)).toEqual({ ok: true, loadout: full });
  });

  it("says each move in plain words with stamina pips", () => {
    expect(moveEffectLine("sludge-spit")).toContain("40 power");
    expect(moveEffectLine("second-wind")?.toLowerCase()).toContain("stamina back");
    expect(moveEffectLine("not-a-move")).toBeNull();
    expect(staminaPips(0)).toBe(0);
    expect(staminaPips(6)).toBeGreaterThan(0);
    expect(staminaPips(22)).toBeLessThanOrEqual(6);
    expect(formatLoadoutText(["sludge-spit", "mudslap"])).toBe("Sludge Spit, Mudslap");
    expect(formatLoadoutText(["mystery-move"])).toBe("None yet");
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
