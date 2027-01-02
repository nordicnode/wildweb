import { fileURLToPath } from "node:url";
import { composeCreature, founderGenome, randomGenome } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  creatureArt,
  creatureArtSource,
  creatureDisplayName,
  evolutionLook,
  evolvedSpritePixels,
  genomeArt,
  genomeSprite,
  loadPartsAtlas,
  PARTS_ATLAS,
  setAtlasLoader,
  spriteCacheSize,
} from "../src/creature-art";
import { ROSTER_KEY, readRoster, writeRoster } from "../src/roster";
import { MemoryKeyValueStore } from "./fakes";
import { decodePng } from "./png";

const atlas = decodePng(fileURLToPath(new URL(`../public/${PARTS_ATLAS}`, import.meta.url)));

type FakeNode = {
  tag: string;
  attributes: Record<string, string>;
  dataset: Record<string, string>;
  style: Record<string, string>;
  painted?: Uint8ClampedArray;
  setAttribute(name: string, value: string): void;
  getContext(): unknown;
  [key: string]: unknown;
};

function fakeDocument() {
  return {
    createElement(tag: string): FakeNode {
      const node: FakeNode = {
        tag,
        attributes: {},
        dataset: {},
        style: {},
        setAttribute(name, value) {
          node.attributes[name] = value;
        },
        getContext() {
          return {
            createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: (image: { data: Uint8ClampedArray }) => {
              node.painted = image.data;
            },
          };
        },
      };
      return node;
    },
  };
}

let loads = 0;
const previous = (globalThis as { document?: unknown }).document;

beforeEach(() => {
  loads = 0;
  setAtlasLoader(async () => {
    loads++;
    return atlas;
  });
  (globalThis as { document?: unknown }).document = fakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previous;
});

describe("procedural creature art", () => {
  it("decodes the atlas once and caches each genome's sprite", async () => {
    const genome = randomGenome("panel-1");
    const first = await genomeSprite(genome);
    const second = await genomeSprite(structuredClone(genome));
    expect(second).toBe(first);
    expect(Buffer.from(first)).toEqual(Buffer.from(composeCreature(genome, atlas)));
    await loadPartsAtlas();
    expect(loads).toBe(1);
    expect(spriteCacheSize()).toBe(1);
  });

  it("paints a pixelated, decorative canvas at an integer scale", async () => {
    const canvas = genomeArt(randomGenome("panel-2"), 2.4) as unknown as FakeNode;
    expect(canvas.tag).toBe("canvas");
    expect([canvas.width, canvas.height]).toEqual([48, 48]);
    expect(canvas.style.width).toBe("96px");
    expect(canvas.className).toBe("pixel-art art-creature");
    expect(canvas.attributes["aria-hidden"]).toBe("true");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(canvas.dataset.painted).toBe("true");
    expect(canvas.painted?.some((v) => v > 0)).toBe(true);
  });

  it("keeps the founder sprite for creatures without a (valid) genome", () => {
    const plain = creatureArt({ speciesId: "glowmoth" }, 2) as unknown as FakeNode;
    expect(plain.tag).toBe("img");
    expect(plain.src).toBe("art/creatures/glowmoth.png");
    const broken = creatureArt({
      speciesId: "glowmoth",
      genome: { v: 1, body: "nope" },
    }) as unknown as FakeNode;
    expect(broken.tag).toBe("img");
    const genome = creatureArt({
      speciesId: "glowmoth",
      genome: founderGenome("fennec"),
    }) as unknown as FakeNode;
    expect(genome.tag).toBe("canvas");
    expect(creatureDisplayName({ speciesId: "glowmoth" })).toBe("Glowmoth");
    expect(creatureDisplayName({ speciesId: "glowmoth", genome: founderGenome("fennec") })).toBe(
      "Fennec",
    );
  });

  it("draws any of the 50 species without a genome from its base (ADR-0038)", () => {
    expect(creatureArtSource({ speciesId: "glowmoth" })).toEqual({
      kind: "founder",
      src: "art/creatures/glowmoth.png",
    });
    expect(creatureArtSource({ speciesId: "echo-bat" })).toEqual({
      kind: "genome",
      genome: founderGenome("echo-bat"),
    });
    const wild = founderGenome("crag-eagle");
    expect(creatureArtSource({ speciesId: "crag-eagle", genome: wild })).toEqual({
      kind: "genome",
      genome: wild,
    });
    expect(creatureArtSource({ speciesId: "from-the-future" })).toEqual({ kind: "none" });
    const bat = creatureArt({ speciesId: "echo-bat" }) as unknown as FakeNode;
    expect(bat.tag).toBe("canvas");
    expect(creatureDisplayName({ speciesId: "echo-bat" })).toBe("Echo Bat");
    expect(creatureDisplayName({ speciesId: "from-the-future" })).toBe("from-the-future");
  });
});

describe("roster cache", () => {
  it("stores only creature fields and drops malformed entries", async () => {
    const store = new MemoryKeyValueStore();
    const genome = founderGenome("seal-pup");
    await writeRoster(store, [
      {
        id: "c1",
        ownerId: "p1",
        speciesId: "reef-puffer",
        stats: { vigor: 5, bite: 3, guard: 6, wits: 4 },
        care: 2,
        careDay: null,
        status: "home",
        koUntil: null,
        createdAt: "2026-12-30T00:00:00Z",
        genome,
      },
    ]);
    const stored = (await store.get(ROSTER_KEY)) as Array<Record<string, unknown>>;
    expect(Object.keys(stored[0] ?? {}).sort()).toEqual([
      "care",
      "genome",
      "id",
      "speciesId",
      "stats",
      "status",
    ]);
    await store.set(ROSTER_KEY, [...stored, { id: 3 }, { id: "x", speciesId: "dragon" }]);
    const roster = await readRoster(store);
    expect(roster).toHaveLength(1);
    expect(roster[0]?.genome).toEqual(genome);
    await store.set(ROSTER_KEY, "garbage");
    expect(await readRoster(store)).toEqual([]);
  });
});

describe("stage-1 evolution look (Hark blocker, PR #304)", () => {
  function blockSprite(): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(48 * 48 * 4);
    for (let y = 18; y <= 45; y++) {
      for (let x = 14; x <= 33; x++) {
        pixels.set([120, 80, 40, 255], (y * 48 + x) * 4);
      }
    }
    return pixels;
  }
  function bbox(pixels: Uint8ClampedArray): { w: number; h: number } {
    let minX = 48,
      maxX = -1,
      minY = 48,
      maxY = -1;
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 48; x++) {
        if ((pixels[(y * 48 + x) * 4 + 3] ?? 0) > 0) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      }
    return { w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  function hasColour(pixels: Uint8ClampedArray, rgb: [number, number, number], maxY = 47): boolean {
    for (let y = 0; y <= maxY; y++)
      for (let x = 0; x < 48; x++) {
        const i = (y * 48 + x) * 4;
        if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2])
          return true;
      }
    return false;
  }

  it("only stage 1 gets a look, keyed on the branch kind", () => {
    expect(evolutionLook({ stage: 0, evolution: "item:berry-pouch" })).toBeNull();
    expect(evolutionLook({})).toBeNull();
    expect(evolutionLook({ stage: 1, evolution: "weather:snow" })?.kind).toBe("weather");
    expect(evolutionLook({ stage: 1, evolution: "phase:night" })?.kind).toBe("phase");
    expect(evolutionLook({ stage: 1, evolution: "biome:swamp" })?.kind).toBe("biome");
    expect(evolutionLook({ stage: 1, evolution: "item:berry-pouch" })?.kind).toBe("item");
    // An evolved row from an older server still looks evolved.
    expect(evolutionLook({ stage: 1, evolution: null })).not.toBeNull();
  });

  it("draws bigger with a branch rim and mark; the four kinds differ", () => {
    const base = blockSprite();
    const looks = ["weather:snow", "phase:night", "biome:swamp", "item:berry-pouch"].map(
      (evolution) => {
        const look = evolutionLook({ stage: 1, evolution });
        if (!look) throw new Error(`no look for ${evolution}`);
        return evolvedSpritePixels(base, look);
      },
    );
    const [weatherLook, , , itemLook] = looks as [
      Uint8ClampedArray,
      Uint8ClampedArray,
      Uint8ClampedArray,
      Uint8ClampedArray,
    ];
    for (const evolved of looks) {
      expect(bbox(evolved).w).toBeGreaterThan(bbox(base).w);
      expect(bbox(evolved).h).toBeGreaterThan(bbox(base).h);
      expect(Buffer.from(evolved)).not.toEqual(Buffer.from(base));
    }
    // Item branch: gilded rim, and its mark sits in the top rows.
    expect(hasColour(itemLook, [246, 212, 136])).toBe(true);
    expect(hasColour(itemLook, [246, 212, 136], 8)).toBe(true);
    // Weather branch: snow rim, not gold.
    expect(hasColour(weatherLook, [223, 244, 255])).toBe(true);
    const unique = new Set(looks.map((pixels) => Buffer.from(pixels).toString("base64")));
    expect(unique.size).toBe(4);
    // The stored genome pixels are never mutated (rule 1).
    expect(Buffer.from(base)).toEqual(Buffer.from(blockSprite()));
  });

  it("creatureArt paints the evolved look and tags the canvas", async () => {
    const genome = founderGenome("highland-ibex");
    const plain = creatureArt({ speciesId: "highland-ibex", genome }, 2) as unknown as FakeNode;
    const evolved = creatureArt(
      { speciesId: "highland-ibex", genome, stage: 1, evolution: "item:berry-pouch" },
      2,
    ) as unknown as FakeNode;
    expect(evolved.tag).toBe("canvas");
    expect(evolved.dataset.evolution).toBe("item:berry-pouch");
    expect(String(evolved.className)).toContain("is-evolved");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(evolved.dataset.painted).toBe("true");
    expect(Buffer.from(evolved.painted ?? [])).not.toEqual(Buffer.from(plain.painted ?? []));
  });
});
