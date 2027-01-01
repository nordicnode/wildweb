import { MAP_CLOSE_TILE_COUNT } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { TileDataSource } from "../src/hub/tile-source";
import { MemoryTileCache } from "../src/map-tile-cache";

const NOW = Date.UTC(2027, 0, 1, 12);

function emptyTv(): number[] {
  return Array.from({ length: MAP_CLOSE_TILE_COUNT }, () => 0);
}

function ownersFile(entries: Array<[string, number | null, number]>) {
  return { v: 1, d: entries };
}

function source(routes: Record<string, unknown>): TileDataSource {
  const impl: typeof fetch = async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    if (!(path in routes)) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(routes[path]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return new TileDataSource({
    apiUrl: "https://api.example",
    cache: new MemoryTileCache(),
    fetchImpl: impl,
    now: () => NOW,
  });
}

describe("visited places on the tile source (ADR-0077)", () => {
  it("shows a visited site as an unclaimed place until its owner loads, then drops it", async () => {
    // No owned cells in the world file: this run only loads the owner file.
    const routes = {
      "/map/v1/world": { v: 1, clans: [], c: [], tv: emptyTv() },
      "/map/v1/owners": ownersFile([["example.com", 0, 1]]),
    };
    const s = source(routes);
    s.setVisited([{ key: "example.com", name: "example.com", biome: "caverns" }]);
    const all = { x0: 0, y0: 0, x1: 256, y1: 160 };
    const before = s.getRegion(all, 1).places;
    expect(before.map((p) => p.key)).toContain("example.com");
    expect(s.visitedPlaces().map((p) => p.key)).toContain("example.com");

    // The owner file arrives later, after setVisited: the place is held now.
    expect(await s.ensureWorld(true)).toBe(true);
    expect(s.ownerOf("example.com")).toBe("mossborn");
    expect(s.getRegion(all, 1).places.map((p) => p.key)).not.toContain("example.com");
    expect(s.getRegion(all, 2).dens.map((p) => p.key)).not.toContain("example.com");
    expect(s.visitedPlaces().map((p) => p.key)).not.toContain("example.com");
  });
});
