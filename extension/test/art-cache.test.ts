import { fileURLToPath } from "node:url";
import { composeCreature, founderGenome, randomGenome } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bakeKey,
  CREATURE_BAKE_PREFIX,
  cachedGenomeSprite,
  genomeArt,
  genomeSprite,
  PARTS_ATLAS,
  type SpriteStore,
  setAtlasLoader,
  setSpriteStore,
} from "../src/creature-art";
import { keysToPrune } from "../src/hub/atlas/cache";
import { decodePng } from "./png";

const atlas = decodePng(fileURLToPath(new URL(`../public/${PARTS_ATLAS}`, import.meta.url)));

/** An in-memory SpriteStore that round-trips values through structured clone, like IndexedDB. */
class CloneStore implements SpriteStore {
  rows = new Map<string, unknown>();
  gets = 0;
  puts = 0;
  prunes = 0;
  async get(key: string) {
    this.gets++;
    return this.rows.has(key) ? structuredClone(this.rows.get(key)) : null;
  }
  async put(key: string, value: Uint8ClampedArray) {
    this.puts++;
    this.rows.set(key, structuredClone(value));
  }
  async prune() {
    this.prunes++;
  }
}

let composes = 0;
beforeEach(() => {
  composes = 0;
  setAtlasLoader(async () => {
    composes++; // the atlas only loads when something is composed
    return atlas;
  });
});
afterEach(() => setSpriteStore(null));

describe("on-device creature bakes (ADR-0080)", () => {
  it("keys rows by a hash of the genome, never the genome itself", async () => {
    const genome = randomGenome("bake-key");
    const key = await bakeKey(genome);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(await bakeKey(structuredClone(genome))).toBe(key);
    expect(await bakeKey(randomGenome("bake-key-2"))).not.toBe(key);
    expect(CREATURE_BAKE_PREFIX).toMatch(/^creature:b\d+:/);
  });

  it("a stored bake is pixel-identical to a fresh compose and skips the atlas", async () => {
    const genomes = [randomGenome("px-1"), randomGenome("px-2"), founderGenome("fennec")];
    const store = new CloneStore();
    setSpriteStore(store);
    const fresh = [];
    for (const g of genomes) fresh.push(Buffer.from(await genomeSprite(g)));
    expect(store.puts).toBe(3);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.prunes).toBe(1); // pruned once per page, not per sprite
    // A new page: memory is empty, the device cache is warm.
    setSpriteStore(store);
    setAtlasLoader(async () => {
      composes++;
      return atlas;
    });
    composes = 0;
    for (const [i, g] of genomes.entries()) {
      const cached = await genomeSprite(g);
      expect(Buffer.from(cached)).toEqual(fresh[i]);
      expect(Buffer.from(cached)).toEqual(Buffer.from(composeCreature(g, atlas)));
    }
    expect(composes).toBe(0);
  });

  it("recomposes a corrupt or wrong-sized row instead of drawing it", async () => {
    const genome = randomGenome("corrupt");
    const store = new CloneStore();
    store.rows.set(await bakeKey(genome), new Uint8ClampedArray(10));
    setSpriteStore(store);
    const pixels = await genomeSprite(genome);
    expect(Buffer.from(pixels)).toEqual(Buffer.from(composeCreature(genome, atlas)));
    expect((store.rows.get(await bakeKey(genome)) as Uint8ClampedArray).length).toBe(48 * 48 * 4);
  });

  it("composes once however many canvases ask at the same time", async () => {
    const store = new CloneStore();
    setSpriteStore(store);
    const genome = randomGenome("same-time");
    const all = await Promise.all([
      genomeSprite(genome),
      genomeSprite(genome),
      genomeSprite(genome),
    ]);
    expect(all[1]).toBe(all[0]);
    expect(all[2]).toBe(all[0]);
    expect(store.puts).toBe(1);
  });

  it("paints a cached sprite in the same task (no empty frame on redraw)", async () => {
    const previous = (globalThis as { document?: unknown }).document;
    let painted: Uint8ClampedArray | null = null;
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({
        dataset: {} as Record<string, string>,
        style: {},
        setAttribute() {},
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (img: { data: Uint8ClampedArray }) => {
            painted = img.data;
          },
        }),
      }),
    };
    try {
      setSpriteStore(null);
      const genome = randomGenome("sync-paint");
      expect(cachedGenomeSprite(genome)).toBeNull();
      await genomeSprite(genome);
      const canvas = genomeArt(genome, 2) as unknown as { dataset: Record<string, string> };
      expect(canvas.dataset.painted).toBe("true");
      expect(Buffer.from(painted as unknown as Uint8ClampedArray)).toEqual(
        Buffer.from(composeCreature(genome, atlas)),
      );
    } finally {
      (globalThis as { document?: unknown }).document = previous;
    }
  });
});

describe("cache pruning", () => {
  it("drops other versions first, then the oldest past the cap", () => {
    const keys = ["old:a", "v2:b", "v2:c", "old:d", "v2:e", "v2:f"];
    expect(keysToPrune(keys, "v2", 10)).toEqual(["old:a", "old:d"]);
    expect(keysToPrune(keys, "v2", 3)).toEqual(["old:a", "v2:b", "old:d"]);
    expect(keysToPrune(keys, "v2", 2)).toEqual(["old:a", "v2:b", "v2:c", "old:d"]);
    expect(keysToPrune(keys, "v2", 0)).toEqual(keys);
    expect(keysToPrune([], "v2", 2)).toEqual([]);
    // A prefix must match up to the separator: "v2x:" is another version.
    expect(keysToPrune(["v2x:a", "v2:a"], "v2", 5)).toEqual(["v2x:a"]);
  });
});
