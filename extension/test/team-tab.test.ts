import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Onboarding-v2 O7 (§8.1, §11): the Team tab is a compact roster that opens a
// creature detail, Battle prep holds loadout + held item + orders with presets
// first and the text editor under Advanced, Breed lives in Team, and the Here
// tab guards through one button plus a creature picker. The panel modules read
// chrome.* at import time, so this pins the rendered selectors/structure in
// source the way plain-words.test.ts pins copy; the shots harness clicks the
// same selectors in the built extension.
const src = (rel: string) =>
  readFileSync(path.join(fileURLToPath(new URL("../src", import.meta.url)), rel), "utf8");

describe("O7 Team tab and Guard picker (onboarding-v2 §8.1)", () => {
  it("Here guards through a single button that opens a creature picker", () => {
    const here = src("panel/here.ts");
    expect(here).toContain('action: "guard-open"');
    expect(here).toContain("guardPicker");
    expect(here).toContain('action: "guard-cancel"');
    // No wall of per-creature Guard buttons on the site card any more.
    expect(here).not.toContain("Guard with ${");
  });

  it("Battle prep fold holds loadout, held item and orders; presets precede Advanced", () => {
    const team = src("panel/team.ts");
    expect(team).toContain("Battle prep");
    expect(team).toContain("prep.append(itemRow)");
    expect(team).not.toContain("card.append(itemRow)");
    const presetAt = team.indexOf('action: "orders-preset"');
    const advancedAt = team.indexOf("Advanced: write your own rules");
    const textareaAt = team.indexOf('document.createElement("textarea")');
    expect(presetAt).toBeGreaterThan(-1);
    expect(advancedAt).toBeGreaterThan(presetAt);
    expect(textareaAt).toBeGreaterThan(advancedAt);
    // The text editor is no longer labelled with the internal format name.
    expect(team).not.toContain("Orders JSON");
  });

  it("moves picker replaces the technique-id text box (task #125)", () => {
    const team = src("panel/team.ts");
    expect(team).toContain("movesPicker");
    expect(team).toContain("movePickerOptions");
    expect(team).toContain("aria-pressed");
    expect(team).not.toContain("sludge-spit, mudslap");
    expect(team).not.toContain("ids or names");
    expect(team).not.toContain("techniqueCatalogueLines");
    expect(team).not.toContain("loadoutInput");
  });

  it("roster rows carry sprite, name, level, status chip, KO timer and Tend; Breed is in Team", () => {
    const team = src("panel/team.ts");
    expect(team).toContain("creatureToggle");
    expect(team).toContain("roster-level");
    expect(team).toContain("status-chip");
    expect(team).toContain("koCountdown");
    expect(team).toContain("tendControl(creature, row.tend, now)");
    expect(team).toContain("renderBreeding()");
  });
});
