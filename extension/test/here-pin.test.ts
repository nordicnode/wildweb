import { hashString, LANDMARKS, WORLD_BIOMES } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { SnapshotDataSource } from "../src/hub/atlas/datasource";
import { blockedSpot, layoutDens, placementWet, placeSite } from "../src/hub/atlas/den-layout";
import { buildFeatures } from "../src/hub/atlas/features";
import { lairTierOf } from "../src/hub/atlas/lairs/kit";
import { lairSpot } from "../src/hub/atlas/places";

// The "You are here" pin marks the current site's own lair at every zoom
// (Mikey 2026-12-31: "The pin shows in the wrong place still"): the pin, the
// centre-on-me button and the search jump all use placeSite, which must
// return exactly the anchor of the lair the Close view draws for the site.

function wildKey(biome: string, i: number): string {
  let hex = "";
  for (let k = 0; k < 8; k++)
    hex += hashString(`pin:${biome}:${i}:${k}`).toString(16).padStart(8, "0");
  return `wilds:${biome}:${hex}`;
}

/** The lair layoutDens draws for `key` around (x, y), if any. */
function lairOf(
  features: ReturnType<typeof buildFeatures>,
  source: SnapshotDataSource,
  key: string,
  x: number,
  y: number,
) {
  return layoutDens(features, source, { x0: x - 12, y0: y - 12, x1: x + 12, y1: y + 12 }).find(
    (l) => l.d.key === key,
  );
}

describe("you-are-here pin placement", () => {
  const features = buildFeatures();

  it("a held den: pin anchor == its lair anchor", () => {
    let checked = 0;
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 12 && checked < 12; i++) {
        const key = wildKey(biome, i);
        const source = new SnapshotDataSource({ [key]: "emberclaw" });
        source.setVisited([{ key, name: "held.example", biome }]);
        const d = source.denPoint(key);
        expect(d).not.toBeNull();
        const lair = lairOf(features, source, key, d!.x, d!.y);
        if (!lair) continue; // a held den with no dry spot draws no lair (held-den rule)
        const at = placeSite(features, source, key, biome);
        expect(at).toMatchObject({ x: lair.x, y: lair.y, tier: lair.tier, landmark: false });
        checked++;
      }
    expect(checked).toBeGreaterThan(5);
  }, 60_000);

  it("an unclaimed place relocated onto nearby dry free ground: pin follows it", () => {
    let relocated = 0;
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 400 && relocated < 6; i++) {
        const key = wildKey(biome, i);
        const source = new SnapshotDataSource();
        source.setVisited([{ key, name: "open.example", biome }]);
        const d = source.visitedPlaces()[0]!;
        const tier = lairTierOf(d);
        const own = lairSpot(features, d.x, d.y, tier);
        // Only places whose own spot is wet or blocked are relocated.
        if (own && !blockedSpot(features, { ...own, tier })) continue;
        const lair = lairOf(features, source, key, d.x, d.y);
        if (!lair) continue;
        const at = placeSite(features, source, key, biome);
        expect(at).toMatchObject({ x: lair.x, y: lair.y, tier: lair.tier });
        expect(Math.hypot(at.x - d.x, at.y - d.y)).toBeGreaterThan(0.5);
        expect(placementWet(features, at)).toBe(false);
        relocated++;
      }
    expect(relocated).toBeGreaterThan(0);
  }, 120_000);

  it("a curated landmark site: pin anchor == the grand lair's anchor", () => {
    const source = new SnapshotDataSource();
    for (const l of LANDMARKS) {
      source.setVisited([{ key: l.domain, name: l.domain, biome: l.biome }]);
      expect(placeSite(features, source, l.domain, l.biome)).toEqual({
        x: l.x + 0.5,
        y: l.y + 0.5,
        tier: null,
        landmark: true,
      });
    }
  });

  it("never marks a site in water", () => {
    for (const biome of WORLD_BIOMES)
      for (let i = 0; i < 25; i++) {
        const key = wildKey(biome, 1000 + i);
        const source = new SnapshotDataSource();
        source.setVisited([{ key, name: `${i}.example`, biome }]);
        expect(placementWet(features, placeSite(features, source, key, biome))).toBe(false);
      }
  }, 60_000);
});
