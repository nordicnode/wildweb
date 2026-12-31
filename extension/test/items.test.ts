import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, type MeResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import {
  creatureItem,
  formatItemInput,
  formatItemText,
  itemCatalogueLines,
  parseItemText,
} from "../src/loadout";
import { jsonResponse } from "./fakes";

describe("plain-text held item picker (ADR-0116)", () => {
  it("parses item ids and names, and clears with blank or None", () => {
    expect(parseItemText("storm-totem")).toEqual({ ok: true, item: "storm-totem" });
    expect(parseItemText("  Storm Totem  ")).toEqual({ ok: true, item: "storm-totem" });
    expect(parseItemText("STORM TOTEM")).toEqual({ ok: true, item: "storm-totem" });
    expect(parseItemText("warden's banner")).toEqual({ ok: true, item: "wardens-banner" });
    expect(parseItemText("")).toEqual({ ok: true, item: null });
    expect(parseItemText("   ")).toEqual({ ok: true, item: null });
    expect(parseItemText("None")).toEqual({ ok: true, item: null });
    expect(parseItemText("no item")).toEqual({ ok: true, item: null });
  });

  it("explains unknown items instead of guessing", () => {
    expect(parseItemText("fireball")).toEqual({ ok: false, error: "Unknown item: fireball." });
    expect(parseItemText("storm totem extra")).toEqual({
      ok: false,
      error: "Unknown item: storm totem extra.",
    });
  });

  it("formats held items and reads them from older /me payloads", () => {
    expect(formatItemText("storm-totem")).toBe("Storm Totem");
    expect(formatItemText("mystery-item")).toBe("mystery-item");
    expect(formatItemText(null)).toBe("None");
    expect(formatItemText(undefined)).toBe("None");
    expect(formatItemInput("shell-bell")).toBe("shell-bell");
    expect(formatItemInput(null)).toBe("");
    expect(creatureItem({ heldItem: "shell-bell" })).toBe("shell-bell");
    expect(creatureItem({ heldItem: null })).toBeNull();
    expect(creatureItem({})).toBeNull();
  });

  it("lists all 31 items as plain text", () => {
    const lines = itemCatalogueLines();
    expect(lines).toHaveLength(31);
    expect(lines[0]).toMatch(/^Mire Totem \(mire-totem\) · /);
    expect(lines[30]).toMatch(/^Bond Ribbon \(bond-ribbon\) · /);
  });
});

describe("held item API call and error copy", () => {
  it("posts creatureId and item to /creatures/item, including null to clear", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ creature: { id: "c1", heldItem: "shell-bell" } }),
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
    await expect(client.setItem("c1", "shell-bell")).resolves.toEqual({
      creature: { id: "c1", heldItem: "shell-bell" },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/creatures/item");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
    expect(JSON.parse(String(init.body))).toEqual({ creatureId: "c1", item: "shell-bell" });

    await client.setItem("c1", null);
    const [, clearInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(clearInit.body))).toEqual({ creatureId: "c1", item: null });
  });

  it("has friendly copy for invalid_item", () => {
    const copy = friendlyError(new ApiError(400, "invalid_item", "bad item"));
    expect(copy.text).toBe("Pick a held item that exists.");
  });

  it("keeps the /me response type usable without a held item (older servers)", () => {
    const me: MeResponse = { userId: "u", profile: null, creatures: [] };
    expect(me.creatures).toEqual([]);
  });
});
