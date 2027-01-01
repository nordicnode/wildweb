import {
  classifySite,
  denKeyPosition,
  mapPositionFor,
  type SiteInfo,
  wildSiteKey,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  createVisitRecorder,
  decodeFog,
  emptyFog,
  encodeFog,
  FOG_CELL_TILES,
  FOG_COLS,
  FOG_HERE_RADIUS,
  FOG_KEY,
  FOG_MAX_STORED_CHARS,
  FOG_ROWS,
  isRevealed,
  readFog,
  recordDenVisit,
  recordVisit,
  revealAround,
  revealedCount,
  withHerePatch,
} from "../src/fog";
import { rememberDenKey } from "../src/wild-keys";
import { MemoryKeyValueStore } from "./fakes";

function cellOf(x: number, y: number): [number, number] {
  return [Math.floor(x / FOG_CELL_TILES), Math.floor(y / FOG_CELL_TILES)];
}

describe("fog bitset", () => {
  it("starts fully dark", () => {
    expect(revealedCount(emptyFog())).toBe(0);
  });

  it("reveals a round patch around a point and reports changes", () => {
    const fog = emptyFog();
    expect(revealAround(fog, 100, 60, 2)).toBe(true);
    const [col, row] = cellOf(100, 60);
    expect(isRevealed(fog, col, row)).toBe(true);
    expect(isRevealed(fog, col + 2, row)).toBe(true);
    expect(isRevealed(fog, col + 2, row + 2)).toBe(false); // corner outside the round patch
    expect(isRevealed(fog, col + 3, row)).toBe(false);
    const count = revealedCount(fog);
    expect(count).toBeGreaterThan(9);
    expect(count).toBeLessThan(25);
    // Revealing the same patch again changes nothing.
    expect(revealAround(fog, 100, 60, 2)).toBe(false);
  });

  it("clips patches at the world edge", () => {
    const fog = emptyFog();
    expect(revealAround(fog, 0, 0, 3)).toBe(true);
    expect(isRevealed(fog, 0, 0)).toBe(true);
    expect(isRevealed(fog, -1, 0)).toBe(false);
    revealAround(fog, FOG_COLS * FOG_CELL_TILES - 1, FOG_ROWS * FOG_CELL_TILES - 1, 3);
    expect(isRevealed(fog, FOG_COLS - 1, FOG_ROWS - 1)).toBe(true);
  });

  it("round-trips through its stored form", () => {
    const fog = emptyFog();
    revealAround(fog, 40, 40, 2);
    revealAround(fog, 200, 120, 3);
    const decoded = decodeFog(JSON.parse(JSON.stringify(encodeFog(fog))));
    expect(Array.from(decoded.bits)).toEqual(Array.from(fog.bits));
  });

  it("stays under the storage cap even with the whole map revealed", () => {
    const fog = emptyFog();
    for (let row = 0; row < FOG_ROWS; row++) {
      for (let col = 0; col < FOG_COLS; col++) {
        revealAround(fog, col * FOG_CELL_TILES, row * FOG_CELL_TILES, 0);
      }
    }
    expect(revealedCount(fog)).toBe(FOG_COLS * FOG_ROWS);
    const stored = JSON.stringify(encodeFog(fog));
    expect(stored.length).toBeLessThan(FOG_MAX_STORED_CHARS);
  });

  it("resets malformed, oversized or other-version records to dark", () => {
    const good = encodeFog(emptyFog());
    expect(revealedCount(decodeFog(null))).toBe(0);
    expect(revealedCount(decodeFog("nope"))).toBe(0);
    expect(revealedCount(decodeFog({ ...good, v: 1, cells: btoa("\xff".repeat(320)) }))).toBe(0);
    expect(revealedCount(decodeFog({ ...good, cols: 1 }))).toBe(0);
    expect(revealedCount(decodeFog({ ...good, cells: "x".repeat(FOG_MAX_STORED_CHARS + 1) }))).toBe(
      0,
    );
    expect(revealedCount(decodeFog({ ...good, cells: btoa("\xff") }))).toBe(0);
    expect(revealedCount(decodeFog({ ...good, cells: "%%%not base64" }))).toBe(0);
  });
});

describe("recordVisit", () => {
  it("reveals the patch around the site's den spot and stores no site data", async () => {
    const store = new MemoryKeyValueStore();
    const site = classifySite("https://github.com/nordicnode") as SiteInfo;
    expect(await recordVisit(store, site)).toBe(true);

    const stored = store.data.get(FOG_KEY);
    const json = JSON.stringify(stored);
    expect(json).not.toContain("github");
    expect(Object.keys(stored as object).sort()).toEqual(["cells", "cols", "rows", "v"]);

    const fog = await readFog(store);
    const point = mapPositionFor("github.com", "caverns");
    const [col, row] = cellOf(point.x, point.y);
    expect(isRevealed(fog, col, row)).toBe(true);
    expect(isRevealed(fog, col + 3, row)).toBe(true); // curated sites reveal radius 3
  });

  it("reveals a wild site at its den key's spot and stores neither domain nor hash", async () => {
    const store = new MemoryKeyValueStore();
    const site: SiteInfo = { domain: "tiny-blog.example", biome: "highlands", tier: "wilds" };
    expect(await recordVisit(store, site)).toBe(true);
    const key = await wildSiteKey(site.domain, site.biome);
    const point = denKeyPosition(key);
    expect(point).not.toBeNull();
    const fog = await readFog(store);
    const [col, row] = cellOf(point?.x ?? 0, point?.y ?? 0);
    expect(isRevealed(fog, col, row)).toBe(true);
    expect(isRevealed(fog, col + 2, row)).toBe(true);
    expect(isRevealed(fog, col + 3, row)).toBe(false); // wild dens reveal radius 2
    const json = JSON.stringify(store.data.get(FOG_KEY));
    expect(json).not.toContain("tiny-blog");
    expect(json).not.toContain(key.slice(-64));
  });

  it("reveals around the den key the server returned once the device has cached it (ADR-0043)", async () => {
    const store = new MemoryKeyValueStore();
    const site: SiteInfo = { domain: "tiny-blog.example", biome: "highlands", tier: "wilds" };
    const serverKey = `wilds:highlands:${"7c".repeat(32)}`;
    await rememberDenKey(store, site, serverKey, 1);
    expect(await recordVisit(store, site)).toBe(true);
    const point = denKeyPosition(serverKey);
    const fog = await readFog(store);
    const [col, row] = cellOf(point?.x ?? 0, point?.y ?? 0);
    expect(isRevealed(fog, col, row)).toBe(true);
    expect(JSON.stringify(store.data.get(FOG_KEY))).not.toContain("7c7c");
  });

  it("places a stable wild den key using its cached biome (ADR-0135)", async () => {
    const store = new MemoryKeyValueStore();
    const site: SiteInfo = { domain: "tiny-blog.example", biome: "highlands", tier: "wilds" };
    const stable = `wilds:${"9d".repeat(32)}`;
    await rememberDenKey(store, site, stable, 1, "jungle");
    expect(await recordVisit(store, site)).toBe(true);
    const point = mapPositionFor(stable, "jungle");
    const fog = await readFog(store);
    const [col, row] = cellOf(point.x, point.y);
    expect(isRevealed(fog, col, row)).toBe(true);
    expect(JSON.stringify(store.data.get(FOG_KEY))).not.toContain("9d9d");
  });

  it("ignores keys that are not den keys", async () => {
    const store = new MemoryKeyValueStore();
    expect(await recordDenVisit(store, "not-curated.example")).toBe(false);
    expect(await recordDenVisit(store, "wilds:moon:abc")).toBe(false);
    expect(store.data.has(FOG_KEY)).toBe(false);
  });

  it("does not write again when the patch is already revealed", async () => {
    const store = new MemoryKeyValueStore();
    const site: SiteInfo = { domain: "tiny-blog.example", biome: "highlands", tier: "wilds" };
    expect(await recordVisit(store, site)).toBe(true);
    let writes = 0;
    const originalSet = store.set.bind(store);
    store.set = async (key, value) => {
      writes++;
      await originalSet(key, value);
    };
    expect(await recordVisit(store, site)).toBe(false);
    expect(writes).toBe(0);
  });

  it("serialises concurrent visits so none is lost", async () => {
    const store = new MemoryKeyValueStore();
    const record = createVisitRecorder(store);
    const sites: SiteInfo[] = [
      { domain: "cnn.com", biome: "swamp", tier: "curated" },
      { domain: "youtube.com", biome: "jungle", tier: "curated" },
      { domain: "wikipedia.org", biome: "highlands", tier: "curated" },
    ];
    await Promise.all(sites.map((site) => record(site)));
    const fog = await readFog(store);
    for (const site of sites) {
      const point = mapPositionFor(site.domain, site.biome);
      const [col, row] = cellOf(point.x, point.y);
      expect(isRevealed(fog, col, row), site.domain).toBe(true);
    }
  });
});

describe("the pin's patch (ADR-0074)", () => {
  it("always shows the cells around the pin, without touching the stored fog", () => {
    const stored = emptyFog();
    const here = { x: 209.5, y: 41.5 };
    const shown = withHerePatch(stored, here);
    const [c, r] = cellOf(here.x, here.y);
    expect(isRevealed(shown, c, r)).toBe(true);
    expect(isRevealed(shown, c + FOG_HERE_RADIUS, r)).toBe(true);
    expect(isRevealed(shown, c + FOG_HERE_RADIUS + 1, r)).toBe(false);
    expect(revealedCount(stored)).toBe(0);
    expect(revealedCount(withHerePatch(stored, null))).toBe(0);
  });

  it("a first real visit to google.com clears the fog under the pin's own spot", async () => {
    // The pin and the fog use the same on-device key, so they agree on the cell.
    const store = new MemoryKeyValueStore();
    const site = classifySite("https://www.google.com/search?q=x") as SiteInfo;
    expect(site).not.toBeNull();
    expect(await recordVisit(store, site)).toBe(true);
    const point = denKeyPosition(site.domain)!;
    const [c, r] = cellOf(point.x, point.y);
    expect(isRevealed(await readFog(store), c, r)).toBe(true);
  });
});
