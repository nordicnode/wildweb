// Village cluster checks (living villages M1 part 1, ADR-0556): the seeded
// layout carries all six building pieces and a plaza of folk, painting is
// deterministic, and reduced motion freezes the folk in the cluster.
import { describe, expect, it } from "vitest";
import { BUILDING_KINDS } from "../src/hub/atlas/buildings/kit";
import { PixBuf } from "../src/hub/atlas/pix";
import {
  paintVillageCluster,
  paintVillageIcon,
  VILLAGE_BIOME,
  villageLayout,
} from "../src/hub/atlas/village/cluster";

function painted(seed: string, options?: Parameters<typeof paintVillageCluster>[4]): PixBuf {
  const buf = new PixBuf(420, 320, -210, -160);
  paintVillageCluster(buf, 0, 0, seed, options);
  return buf;
}

function hashBuf(buf: PixBuf): string {
  let h = 0x811c9dc5;
  const data = buf.data;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

describe("village cluster", () => {
  it("is authored for the bazaar and lays out all six pieces plus folk", () => {
    expect(VILLAGE_BIOME).toBe("bazaar");
    const layout = villageLayout("place-1");
    expect(layout.pieces.map((p) => p.kind).sort()).toEqual([...BUILDING_KINDS].sort());
    expect(layout.folk.length).toBeGreaterThanOrEqual(8);
    expect(new Set(layout.folk.map((f) => f.role)).size).toBeGreaterThan(1);
  });

  it("is deterministic per seed and varies between villages", () => {
    expect(villageLayout("place-1")).toEqual(villageLayout("place-1"));
    expect(hashBuf(painted("place-1"))).toBe(hashBuf(painted("place-1")));
    expect(hashBuf(painted("place-1"))).not.toBe(hashBuf(painted("place-2")));
  });

  it("paints buildings and folk into the buffer", () => {
    const buf = painted("place-1");
    const data = buf.data;
    let filled = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) filled++;
    expect(filled).toBeGreaterThan(4000);
  });

  it("reduced motion freezes the folk whatever the clock says", () => {
    const frozenA = hashBuf(painted("place-1", { timeMs: 0, reducedMotion: true }));
    const frozenB = hashBuf(painted("place-1", { timeMs: 123_456, reducedMotion: true }));
    expect(frozenA).toBe(frozenB);
    const walkingA = hashBuf(painted("place-1", { timeMs: 0, reducedMotion: false }));
    const walkingB = hashBuf(painted("place-1", { timeMs: 180, reducedMotion: false }));
    expect(walkingA).not.toBe(walkingB);
  });

  it("the Region rooftop icon paints a small readable mark", () => {
    const buf = new PixBuf(32, 32, -16, -16);
    paintVillageIcon(buf, 0, 0);
    const data = buf.data;
    let filled = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) filled++;
    expect(filled).toBeGreaterThan(60);
    expect(filled).toBeLessThan(220);
  });
});
