import {
  ACTIVITY_EMPTY,
  ACTIVITY_NOTIFY_KINDS,
  type ActivityEventRecord,
  buildActivityFeed,
  notifyableEntries,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";

const NOW = Date.UTC(2027, 0, 2, 12);

function event(
  id: number,
  kind: ActivityEventRecord["kind"],
  data: Record<string, unknown>,
  tribe: ActivityEventRecord["tribe"] = "emberclaw",
  createdAt = NOW - id * 1000,
): ActivityEventRecord {
  return { id, kind, tribe, data, createdAt };
}

describe("activity Log feed model (ADR-0156)", () => {
  it("has a plain-words empty state that tells the player what to do next", () => {
    expect(ACTIVITY_EMPTY).toContain("Guard a den");
    expect(buildActivityFeed({ now: NOW, events: [] })).toEqual([]);
  });

  it("turns each server event into a plain-words row with one action", () => {
    const entries = buildActivityFeed({
      now: NOW,
      events: [
        event(1, "den_taken", { biome: "swamp" }, "emberclaw"),
        event(2, "den_held", { biome: "reef" }, "tidewalkers"),
        event(3, "den_yield", {
          biome: "jungle",
          shells: 3,
          material: "vine",
          materialCount: 1,
        }),
        event(4, "heart_broken", { biome: "caverns" }, null),
        event(5, "control_changed", { biome: "highlands" }, "mossborn"),
        event(6, "event_start", { title: "Starfall" }, null),
      ],
    });
    const byKind = new Map(entries.map((entry) => [entry.kind, entry]));
    expect(byKind.get("den_taken")?.text).toBe("The Emberclaw tribe took your Swamp den.");
    expect(byKind.get("den_taken")?.action).toEqual({
      label: "Scout and retake",
      kind: "map",
    });
    expect(byKind.get("den_held")?.text).toContain("Tidewalkers");
    expect(byKind.get("den_held")?.text).toContain("Reef");
    expect(byKind.get("den_yield")?.text).toBe("Your Jungle den paid 3 Shells and 1 Jungle Vine.");
    expect(byKind.get("heart_broken")?.text).toBe("A Blight Heart in the Caverns broke.");
    expect(byKind.get("control_changed")?.text).toBe("Mossborn now controls the Highlands.");
    expect(byKind.get("event_start")?.text).toBe("An event is starting: Starfall.");
    for (const entry of entries) {
      expect(entry.action.label.length).toBeGreaterThan(0);
    }
  });

  it("adds egg ready, quest claimable and streak at risk from the device", () => {
    const entries = buildActivityFeed({
      now: NOW,
      events: [],
      eggs: [
        { id: "e1", speciesId: "bognewt", hatchAt: new Date(NOW - 1000).toISOString() },
        { id: "e2", speciesId: "glowmoth", hatchAt: new Date(NOW + 60_000).toISOString() },
      ],
      quests: { claimable: 2, streakAtRisk: true },
    });
    const kinds = entries.map((entry) => entry.kind).sort();
    expect(kinds).toEqual(["egg_ready", "quest_claimable", "streak_at_risk"]);
    const egg = entries.find((entry) => entry.kind === "egg_ready");
    expect(egg?.text).toContain("Bognewt");
    expect(egg?.action.kind).toBe("hatch");
    expect(entries.find((entry) => entry.kind === "quest_claimable")?.text).toBe(
      "2 quests are ready to claim.",
    );
    expect(entries.find((entry) => entry.kind === "streak_at_risk")?.action.kind).toBe("quests");
  });

  it("orders newest first, caps the list and only notifies the top three kinds", () => {
    const entries = buildActivityFeed({
      now: NOW,
      events: [
        event(1, "den_yield", { biome: "swamp", shells: 1 }, "mossborn", NOW - 50_000),
        event(2, "den_taken", { biome: "swamp" }, "emberclaw", NOW - 10_000),
        event(3, "den_held", { biome: "swamp" }, "emberclaw", NOW - 20_000),
      ],
      eggs: [{ id: "e1", speciesId: "bognewt", hatchAt: new Date(NOW - 5000).toISOString() }],
      limit: 3,
    });
    expect(entries).toHaveLength(3);
    expect(entries[0]?.kind).toBe("egg_ready");
    expect(entries[1]?.kind).toBe("den_taken");
    expect(entries[2]?.kind).toBe("den_held");
    expect(entries.map((entry) => entry.kind)).not.toContain("den_yield");
    expect(ACTIVITY_NOTIFY_KINDS).toEqual(["den_taken", "den_held", "egg_ready"]);
    expect(notifyableEntries(entries).map((entry) => entry.kind)).toEqual([
      "egg_ready",
      "den_taken",
      "den_held",
    ]);
  });

  it("skips an unknown event kind or a malformed one", () => {
    const entries = buildActivityFeed({
      now: NOW,
      events: [
        {
          id: 9,
          kind: "bogus" as ActivityEventRecord["kind"],
          tribe: null,
          data: {},
          createdAt: NOW,
        },
      ],
    });
    expect(entries).toEqual([]);
  });

  it("shows a live rumour in plain words, drops an expired one and never speaks a link", () => {
    const live = event(1, "rumour", {
      topic: "herd",
      biome: "reef",
      text: "A herd of Glowmoths is crossing into the Reef. Go and see them before they move on",
      until: NOW + 3_600_000,
    });
    const expired = event(2, "rumour", {
      biome: "swamp",
      text: "Glowmoths are gathering in the Swamp in numbers.",
      until: NOW - 1000,
    });
    const link = event(3, "rumour", {
      biome: "caverns",
      text: "Scout https://example.com/den now",
      until: NOW + 3_600_000,
    });
    const entries = buildActivityFeed({ now: NOW, events: [live, expired, link] });
    expect(entries.map((entry) => entry.text)).toEqual([
      "A herd of Glowmoths is crossing into the Reef. Go and see them before they move on.",
    ]);
    expect(entries[0]?.action).toEqual({ label: "Open the map", kind: "map" });
    expect(notifyableEntries(entries)).toEqual([]);
  });
});
