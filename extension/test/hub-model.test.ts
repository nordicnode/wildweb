import {
  generateWorld,
  isDenGround,
  landmarkFor,
  mapPositionFor,
  TRIBES,
  wildSiteKey,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { StoredDenSnapshot } from "../src/dens";
import { emptyFog, FOG_CELL_TILES, revealAround } from "../src/fog";
import {
  clampCamera,
  detailFor,
  fitCamera,
  MAX_SCALE,
  minScale,
  panBy,
  screenToWorld,
  zoomAt,
} from "../src/hub/camera";
import {
  type DenMarker,
  denMarkers,
  exploredPercent,
  FOG_ALPHA,
  fogPixels,
  TERRITORY_BLOCK_TILES,
  territoryGrid,
  territoryPixels,
  tribeAt,
} from "../src/hub/model";
import { bakeWorld, TILE_PX } from "../src/hub/tileart";

const world = generateWorld();

function checksum(bytes: Uint8ClampedArray): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash = Math.imul(hash ^ (bytes[i] ?? 0), 0x01000193);
  }
  return hash >>> 0;
}

function snapshot(owners: StoredDenSnapshot["owners"]): StoredDenSnapshot {
  return { fetchedAt: 0, owners };
}

describe("den markers", () => {
  it("places owned curated dens at their map spot with their tribe", () => {
    const markers = denMarkers(
      snapshot({ "github.com": "mossborn", "bbc.co.uk": "emberclaw", "etsy.com": "tidewalkers" }),
    );
    expect(markers.map((marker) => marker.key)).toEqual(["bbc.co.uk", "etsy.com", "github.com"]);
    const github = markers.find((marker) => marker.key === "github.com") as DenMarker;
    expect(github.tribe).toBe("mossborn");
    expect(github.biome).toBe("caverns");
    expect(github.landmark).toEqual(landmarkFor("github.com"));
    expect({ x: github.x, y: github.y }).toEqual(mapPositionFor("github.com", "caverns"));
    for (const marker of markers) {
      expect(isDenGround(marker.x, marker.y, marker.biome), marker.key).toBe(true);
    }
  });

  it("shows wild dens at the spot their key places them, in the key's biome", async () => {
    const key = await wildSiteKey("tiny-blog.example", "reef");
    const [marker] = denMarkers(snapshot({ [key]: "tidewalkers" }));
    expect(marker?.biome).toBe("reef");
    expect(marker?.landmark).toBeNull();
    expect({ x: marker?.x, y: marker?.y }).toEqual(mapPositionFor(key, "reef"));
  });

  it("skips keys whose biome is unknown and bad tribes, and handles no snapshot", () => {
    expect(denMarkers(null)).toEqual([]);
    expect(
      denMarkers(snapshot({ "unknown.example": "mossborn", "github.com": "nobody" as never })),
    ).toEqual([]);
  });
});

describe("territory", () => {
  const github = denMarkers(snapshot({ "github.com": "mossborn" }));

  it("gives a den's block and its neighbours to its tribe, and leaves far blocks neutral", () => {
    const grid = territoryGrid(github, world);
    const marker = github[0] as DenMarker;
    expect(tribeAt(grid, marker.x, marker.y)).toBe("mossborn");
    expect(tribeAt(grid, marker.x + TERRITORY_BLOCK_TILES * 2, marker.y)).toBe("mossborn");
    expect(tribeAt(grid, 46, 116)).toBeNull(); // reef, far away
  });

  it("lets the stronger local presence win a contested block, and ties stay neutral", () => {
    const base = { biome: "caverns" as const, landmark: null };
    const mossDen: DenMarker = { ...base, key: "a", tribe: "mossborn", x: 200, y: 40 };
    const emberNear: DenMarker = { ...base, key: "b", tribe: "emberclaw", x: 204, y: 40 };
    const emberNear2: DenMarker = { ...base, key: "c", tribe: "emberclaw", x: 204, y: 44 };
    const grid = territoryGrid([mossDen, emberNear, emberNear2], world);
    expect(tribeAt(grid, 204, 40)).toBe("emberclaw");

    const tieA: DenMarker = { ...base, key: "d", tribe: "mossborn", x: 200, y: 40 };
    const tieB: DenMarker = { ...base, key: "e", tribe: "tidewalkers", x: 200, y: 40 };
    expect(tribeAt(territoryGrid([tieA, tieB], world), 200, 40)).toBeNull();
  });

  it("tints only land in the tribe's colour", () => {
    const pixels = territoryPixels(territoryGrid(github, world), world);
    const marker = github[0] as DenMarker;
    const index = (Math.floor(marker.y) * world.width + Math.floor(marker.x)) * 4;
    const colour = Number.parseInt(TRIBES.mossborn.colour.slice(1), 16);
    expect([pixels[index], pixels[index + 1], pixels[index + 2]]).toEqual([
      (colour >> 16) & 0xff,
      (colour >> 8) & 0xff,
      colour & 0xff,
    ]);
    expect(pixels[index + 3]).toBeGreaterThan(0);
    // Open sea at the world's corner is never tinted.
    expect(pixels[3]).toBe(0);
  });
});

describe("fog overlay", () => {
  it("is dark where unexplored, clear where revealed, dithered at the edge", () => {
    const fog = emptyFog();
    revealAround(fog, 100, 60, 0);
    const pixels = fogPixels(fog, world.width, world.height);
    const alphaAt = (x: number, y: number) => pixels[(y * world.width + x) * 4 + 3];
    expect(alphaAt(100, 60)).toBe(0);
    expect(alphaAt(10, 10)).toBe(FOG_ALPHA);
    const cellLeft = Math.floor(100 / FOG_CELL_TILES) * FOG_CELL_TILES - 1;
    const edge = [alphaAt(cellLeft, 60), alphaAt(cellLeft, 61)];
    expect(edge).toContain(90);
    revealAround(fog, 200, 100, 3);
    expect(exploredPercent(fog)).toBeGreaterThan(0);
    expect(exploredPercent(emptyFog())).toBe(0);
  });
});

describe("camera", () => {
  const view = { width: 800, height: 600 };
  const size = { width: world.width * TILE_PX, height: world.height * TILE_PX };

  it("fits the whole world at the minimum scale, centred", () => {
    const camera = fitCamera(view, size);
    expect(camera.scale).toBeCloseTo(minScale(view, size));
    expect(camera.offsetX).toBeCloseTo(0);
    expect(camera.offsetY).toBeCloseTo((view.height - size.height * camera.scale) / 2);
  });

  it("zooms around the cursor and clamps the zoom range", () => {
    const camera = fitCamera(view, size);
    const before = screenToWorld(camera, 400, 300);
    const zoomed = zoomAt(camera, 4, 400, 300, view, size);
    expect(zoomed.scale).toBeCloseTo(camera.scale * 4);
    const after = screenToWorld(zoomed, 400, 300);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomAt(camera, 1000, 0, 0, view, size).scale).toBe(MAX_SCALE);
    expect(zoomAt(camera, 0.001, 0, 0, view, size).scale).toBeCloseTo(minScale(view, size));
  });

  it("never pans the world off screen", () => {
    const zoomed = zoomAt(fitCamera(view, size), 4, 400, 300, view, size);
    const farLeft = panBy(zoomed, 1e6, 0, view, size);
    expect(farLeft.offsetX).toBe(0);
    const farRight = panBy(zoomed, -1e6, -1e6, view, size);
    expect(farRight.offsetX).toBeCloseTo(view.width - size.width * zoomed.scale);
    expect(farRight.offsetY).toBeCloseTo(view.height - size.height * zoomed.scale);
    expect(clampCamera(farRight, view, size)).toEqual(farRight);
  });

  it("switches to the close view when tiles get big on screen", () => {
    expect(detailFor(minScale(view, size), TILE_PX)).toBe("world");
    expect(detailFor(2, TILE_PX)).toBe("close");
  });
});

describe("tile art", () => {
  it("bakes the world deterministically, 8 px per tile, sea darker than land", () => {
    const first = bakeWorld(world);
    expect(first.width).toBe(world.width * TILE_PX);
    expect(first.height).toBe(world.height * TILE_PX);
    const second = bakeWorld(world);
    expect(checksum(second.data)).toBe(checksum(first.data));
    const brightness = (x: number, y: number) => {
      const i = (y * first.width + x) * 4;
      return (first.data[i] ?? 0) + (first.data[i + 1] ?? 0) + (first.data[i + 2] ?? 0);
    };
    // Corner (deep sea) vs the bazaar's sandy centre.
    expect(brightness(1, 1)).toBeLessThan(brightness(128 * TILE_PX + 3, 44 * TILE_PX + 3));
    expect(first.data[3]).toBe(255);
  });
});
