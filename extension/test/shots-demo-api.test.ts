import {
  cellInCloseTile,
  MAP_CLOSE_COLS,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapVillagePage,
  parseMapWorldFile,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  DEMO_API_URL,
  demoControl,
  demoMe,
  demoResponse,
  resetDemoFirstRun,
} from "../shots/demo-api";

// The veteran demo API's map files (#247): the Hub reads /map/v1/* through the
// same shared parsers as the real Worker files, so the fixtures must parse,
// hold the seeded 900 dens, and agree with the Tribe tab's 43/36/21 control
// shares instead of leaving the legend at 0% / "No dens claimed yet".

const NOW = Date.UTC(2027, 0, 1, 12);

function get(path: string) {
  return demoResponse("GET", `${DEMO_API_URL}${path}`, NOW);
}

describe("shots demo API map files (#247)", () => {
  it("serves a world file whose tribe shares match the Tribe tab", () => {
    const res = get("/map/v1/world");
    expect(res.status).toBe(200);
    const world = parseMapWorldFile(res.body);
    expect(world).not.toBeNull();
    if (!world) return;
    const totals = [0, 0, 0];
    let held = 0;
    for (const row of world.c) {
      held += row[1];
      totals[0] = (totals[0] ?? 0) + row[2];
      totals[1] = (totals[1] ?? 0) + row[3];
      totals[2] = (totals[2] ?? 0) + row[4];
      expect(row[1]).toBe(row[2] + row[3] + row[4]);
    }
    expect(held).toBe(900);
    expect(totals).toEqual([387, 324, 189]);
    const shares = totals.map((n) => Math.round((n / held) * 100));
    expect(shares).toEqual([43, 36, 21]);
    const control = demoControl() as { tribes: Array<{ shareBp: number }> };
    expect(control.tribes.map((t) => t.shareBp / 100)).toEqual(shares);
    expect(world.tv.some((ver) => ver > 0)).toBe(true);
  });

  it("serves curated owners on fake hosts only", () => {
    const res = get("/map/v1/owners");
    expect(res.status).toBe(200);
    const owners = parseMapCuratedOwners(res.body);
    expect(owners).not.toBeNull();
    if (!owners) return;
    expect(owners.d.length).toBeGreaterThan(0);
    for (const [domain] of owners.d) {
      expect(domain.endsWith(".invalid"), domain).toBe(true);
    }
  });

  it("serves close tiles and village pages that agree with the world file", () => {
    const world = parseMapWorldFile(get("/map/v1/world").body);
    expect(world).not.toBeNull();
    if (!world) return;
    const index = world.tv.findIndex((ver) => ver > 0);
    const tx = index % MAP_CLOSE_COLS;
    const ty = Math.floor(index / MAP_CLOSE_COLS);
    const ver = world.tv[index] as number;
    const tileRes = get(`/map/v1/close/${tx}/${ty}/${ver}`);
    expect(tileRes.status).toBe(200);
    const tile = parseMapCloseTile(tileRes.body);
    expect(tile).not.toBeNull();
    if (!tile) return;
    expect(tile.tx).toBe(tx);
    expect(tile.ty).toBe(ty);
    expect(tile.ver).toBe(ver);
    expect(tile.c.length).toBeGreaterThan(0);
    const worldByCell = new Map(world.c.map((row) => [row[0], row]));
    for (const row of tile.c) {
      expect(cellInCloseTile(row[0], tx, ty)).toBe(true);
      const worldRow = worldByCell.get(row[0]);
      expect(worldRow?.slice(1, 5)).toEqual(row.slice(1, 5));
      expect(row[10].length).toBeGreaterThan(0);
      expect(row[10].length).toBeLessThanOrEqual(9);
      for (const [key] of row[10]) {
        expect(key.startsWith("wilds:") || key.endsWith(".invalid"), key).toBe(true);
      }
    }
    // A stale version and an out-of-range tile 404, like the Worker.
    expect(get(`/map/v1/close/${tx}/${ty}/${ver + 1}`).status).toBe(404);
    expect(get("/map/v1/close/99/0/1").status).toBe(404);

    const cell = tile.c[0]?.[0] as number;
    const cellVer = tile.c[0]?.[9] as number;
    const villageRes = get(`/map/v1/village/${cell}/0/${cellVer}`);
    expect(villageRes.status).toBe(200);
    const village = parseMapVillagePage(villageRes.body);
    expect(village).not.toBeNull();
    if (!village) return;
    expect(village.cell).toBe(cell);
    expect(village.total).toBe(tile.c[0]?.[1]);
    expect(village.d.length).toBeGreaterThan(0);
    expect(get(`/map/v1/village/${cell}/1/${cellVer}`).status).toBe(404);
  });

  it("is deterministic and still 404s what it does not fake", () => {
    expect(get("/map/v1/world")).toEqual(get("/map/v1/world"));
    expect(get("/map/v1/nope").status).toBe(404);
  });
});

describe("shots demo creatures (Hark blocker, PR #304)", () => {
  it("pairs every demo species with a genome of that species", () => {
    const me = demoMe(NOW) as {
      creatures: Array<{ id: string; speciesId: string; genome: { body: string } }>;
    };
    expect(me.creatures.length).toBeGreaterThan(0);
    for (const creature of me.creatures) {
      expect(creature.genome.body, creature.id).toBe(creature.speciesId);
    }
  });
});

describe("shots demo first run (O8 welcome flow)", () => {
  it("walks signup -> tribe (nudge first) -> hatch -> home", () => {
    resetDemoFirstRun();
    const call = (method: string, path: string, body?: unknown) =>
      demoResponse(method, `${DEMO_API_URL}${path}`, NOW, { firstRun: true, body });
    type Me = {
      profile: { tribeId: string | null; hatchedAt: string | null } | null;
      creatures: unknown[];
      tribeNudge?: { smallestTribe: string };
    };
    let me = call("GET", "/me").body as Me;
    expect(me.profile).toBeNull();
    expect(call("POST", "/auth/complete-signup", {}).status).toBe(400);
    expect(call("POST", "/auth/complete-signup", { turnstileToken: "demo" }).status).toBe(200);
    me = call("GET", "/me").body as Me;
    expect(me.profile?.tribeId).toBeNull();
    expect(me.tribeNudge?.smallestTribe).toBe("tidewalkers");
    const pick = call("POST", "/me/tribe", { tribeId: "tidewalkers" });
    expect(pick.status).toBe(200);
    me = call("GET", "/me").body as Me;
    expect(me.profile?.tribeId).toBe("tidewalkers");
    expect(me.profile?.hatchedAt).toBeNull();
    expect(me.tribeNudge).toBeUndefined();
    expect(call("POST", "/me/hatch").status).toBe(201);
    me = call("GET", "/me").body as Me;
    expect(me.profile?.hatchedAt).not.toBeNull();
    expect(me.creatures).toHaveLength(1);
    resetDemoFirstRun();
  });
});

describe("shots demo moves save (task #125)", () => {
  it("saves only moves the demo creature knows, like the real route", () => {
    const save = (loadout: string[]) =>
      demoResponse("POST", `${DEMO_API_URL}/creatures/loadout`, NOW, {
        actions: true,
        body: { creatureId: "c-starter", loadout },
      });
    const ok = save(["tackle", "sludge-spit"]);
    expect(ok.status).toBe(200);
    expect((ok.body as { creature: { loadout: string[] } }).creature.loadout).toEqual([
      "tackle",
      "sludge-spit",
    ]);
    expect(save(["zap"]).status).toBe(400);
    expect(save([]).status).toBe(400);
  });
});
