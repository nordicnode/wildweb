import { describe, expect, it } from "vitest";
import { mapStatusText } from "../src/hub/map-status";

// The map status line (ADR-0250): it must match the zoom the player is at,
// never telling a player already at Close over open sea to "zoom in".

describe("map status line (ADR-0250)", () => {
  it("asks for a zoom-in only at World and Region, where dens are clusters", () => {
    expect(mapStatusText({ held: 42, detail: "world", densInView: 0 })).toBe(
      "42 dens held. Zoom in to see each den.",
    );
    expect(mapStatusText({ held: 42, detail: "region", densInView: 0 })).toBe(
      "42 dens held. Zoom in to see each den.",
    );
    expect(mapStatusText({ held: 1, detail: "region", densInView: 0 })).toBe(
      "1 den held. Zoom in to see each den.",
    );
  });

  it("never says Zoom in at Close over open sea", () => {
    const text = mapStatusText({ held: 7, detail: "close", densInView: 0 });
    expect(text).not.toMatch(/zoom in/i);
    expect(text).toContain("No dens in view");
    expect(text).toContain("pan to find one");
  });

  it("points at the dens at Close when there are some on screen", () => {
    const text = mapStatusText({ held: 12, detail: "close", densInView: 3 });
    expect(text).toBe("12 dens held. Click a den to open it.");
  });

  it("says where dens come from when none are claimed yet", () => {
    expect(mapStatusText({ held: 0, detail: "world", densInView: 0 })).toBe(
      "No dens claimed yet. Zoom in to explore.",
    );
    expect(mapStatusText({ held: 0, detail: "close", densInView: 0 })).toBe(
      "No dens claimed yet. Pan to find a den to scout for your tribe.",
    );
    expect(mapStatusText({ held: 0, detail: "close", densInView: 2 })).toBe(
      "No dens claimed yet. Click a den to scout it for your tribe.",
    );
  });

  it("never tells a fully zoomed-in player to zoom in when none are claimed", () => {
    for (const densInView of [0, 2]) {
      const text = mapStatusText({ held: 0, detail: "close", densInView });
      expect(text).not.toMatch(/zoom in/i);
    }
  });
});
