import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEMO_API_URL, DEMO_SUPABASE_URL, demoResponse } from "../shots/demo-api";
import type { MeResponse, QuestsResponse } from "../src/api";
import { eggRows } from "../src/eggs";
import { resolveStep } from "../src/flow";
import { questSectionModel } from "../src/quests";

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, "../src/sidepanel.css"), "utf8");
const NOW = Date.UTC(2026, 11, 31, 8, 0, 0);

/** The declarations of every rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, "g"))];
  return found.map((m) => m[1]).join("\n");
}

describe("side-panel dark pixel theme (ADR-0053)", () => {
  it("is dark only, on the Hub palette", () => {
    expect(rule(":root")).toContain("color-scheme: dark;");
    expect(css).not.toContain("light dark");
    for (const token of [
      "--ink: #f4ecd8",
      "--panel: #141b31",
      "--edge: #2b3558",
      "--accent: #e9b552",
    ]) {
      expect(css).toContain(token);
    }
  });

  it("drops the light system colours", () => {
    expect(css).not.toMatch(/\b(Canvas|CanvasText|GrayText)\b/);
  });

  it("sets the pixel font on body, where Chrome's extension default would win", () => {
    expect(rule("body")).toMatch(/Pixelify/);
    expect(rule("h1")).toMatch(/Silkscreen/);
    expect(rule("button")).toMatch(/Silkscreen/);
  });

  it("loads only bundled fonts that exist", () => {
    const urls = [...css.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1] ?? "");
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith("/fonts/")).toBe(true);
      expect(existsSync(path.join(here, "../public", url))).toBe(true);
    }
  });

  it("frames cards square, with no rounded corners", () => {
    const radii = [...css.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => m[1]?.trim());
    expect(radii.every((value) => value === "0")).toBe(true);
    expect(rule("button")).toContain("border-radius: 0;");
  });
});

describe("shots demo API", () => {
  it("only answers reserved .invalid hosts", () => {
    expect(new URL(DEMO_API_URL).hostname.endsWith(".invalid")).toBe(true);
    expect(new URL(DEMO_SUPABASE_URL).hostname.endsWith(".invalid")).toBe(true);
  });

  it("serves a signed-in player on the home step with eggs and every card's data", () => {
    const me = demoResponse("GET", `${DEMO_API_URL}/me`, NOW);
    expect(me.status).toBe(200);
    const body = me.body as MeResponse;
    expect(resolveStep(body)).toBe("home");
    expect(body.creatures.length).toBeGreaterThanOrEqual(2);
    expect(body.creatures.some((c) => c.blighted)).toBe(true);
    expect(body.creatures.some((c) => c.cleansed)).toBe(true);
    const rows = eggRows(body.eggs ?? [], NOW);
    expect(rows.some((r) => r.canHatch)).toBe(true);
    expect(rows.some((r) => !r.canHatch)).toBe(true);
  });

  it("serves quests the panel model accepts, with one claimable and one in progress", () => {
    const res = demoResponse("GET", `${DEMO_API_URL}/quests`, NOW);
    const model = questSectionModel(res.body as QuestsResponse);
    expect(model.daily).toHaveLength(3);
    expect(model.daily.some((row) => row.canClaim)).toBe(true);
    expect(model.daily.some((row) => !row.canClaim)).toBe(true);
  });

  it("is deterministic and 404s anything it does not fake", () => {
    expect(demoResponse("GET", `${DEMO_API_URL}/quests`, NOW)).toEqual(
      demoResponse("GET", `${DEMO_API_URL}/quests`, NOW),
    );
    expect(demoResponse("POST", `${DEMO_API_URL}/scout`, NOW).status).toBe(404);
  });
});
