import { fileURLToPath } from "node:url";
import { composeCreature, founderGenome, randomGenome } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  creatureArt,
  creatureArtSource,
  creatureDisplayName,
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
