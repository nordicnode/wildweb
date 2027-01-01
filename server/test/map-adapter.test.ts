import { denCell, MAP_CLOSE_TILE_COUNT, mapBits, mapKeyPrefix } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};
const NOW = Date.UTC(2027, 0, 1);
const CELL = denCell("github.com", "caverns") as number;
const TX = Math.floor((CELL % 64) / 4);
const TY = Math.floor(Math.floor(CELL / 64) / 4);

function fakeRpc(payloads: Record<string, unknown>) {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const name = String(url).split("/rpc/")[1] ?? "";
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    calls.push({ name, body });
    return new Response(JSON.stringify(payloads[name] ?? null), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { repo: createSupabaseRepository(env, fakeFetch), calls };
}

describe("Supabase map repository (ADR-0132)", () => {
  it("passes cell and map_bits with scout and guard, and parses the map files", async () => {
    const world = {
      v: 1,
      clans: ["11111111-1111-4111-8111-111111111111"],
      c: [[CELL, 1, 1, 0, 0, 0, 1, 0, 0]],
      tv: Array.from({ length: MAP_CLOSE_TILE_COUNT }, () => 0),
    };
    const close = {
      v: 1,
      tx: TX,
      ty: TY,
      ver: 2,
      clans: ["11111111-1111-4111-8111-111111111111"],
      c: [
        [
          CELL,
          1,
          1,
          0,
          0,
          0,
          1,
          0,
          0,
          2,
          [["github.com", 0, 1, 0, 0]],
          [[mapKeyPrefix("github.com"), 0, 1]],
        ],
      ],
    };
    const village = {
      v: 1,
      cell: CELL,
      ward: 0,
      ver: 2,
      total: 1,
      clans: ["11111111-1111-4111-8111-111111111111"],
      d: [["github.com", 0, 1, 0, 0]],
    };
    const { repo, calls } = fakeRpc({
      scout_den: {
        outcome: "scouted",
        den: {
          domain: "youtube.com",
          biome: "jungle",
          owner_tribe: null,
          strength: 0,
          updated_at: new Date(NOW).toISOString(),
        },
        guards: [],
        egg: null,
        energy: 11,
        energy_updated_at: new Date(NOW).toISOString(),
      },
      guard_den: {
        outcome: "guarded",
        den: {
          domain: "github.com",
          biome: "caverns",
          owner_tribe: "mossborn",
          strength: 4,
          updated_at: new Date(NOW).toISOString(),
        },
        guard: {
          creature_id: "11111111-1111-4111-8111-111111111111",
          player_id: "user-1",
          den_domain: "github.com",
          species_id: "bognewt",
          guard_stat: 4,
          posted_at: new Date(NOW).toISOString(),
        },
        energy: 10,
        energy_updated_at: new Date(NOW).toISOString(),
      },
      map_world: world,
      map_close_tile: close,
      map_village: village,
      map_curated_owners: { v: 1, d: [["github.com", 0, 1]] },
      map_unpositioned_dens: [["youtube.com", "jungle"]],
      map_backfill_dens: { updated: 1, cells: 1 },
      map_reconcile: { cells: 4 },
      player_guarded_dens: [
        { domain: "github.com", biome: "caverns", owner_tribe: "mossborn", tier: 1 },
      ],
    });

    const scouted = await repo.scoutDen({
      userId: "user-1",
      domain: "youtube.com",
      biome: "jungle",
      cost: 1,
      now: NOW,
      eggSpeciesId: null,
    });
    expect(scouted.outcome).toBe("scouted");
    const guarded = await repo.guardDen({
      userId: "user-1",
      creatureId: "11111111-1111-4111-8111-111111111111",
      domain: "github.com",
      biome: "caverns",
      cost: 2,
      now: NOW,
    });
    expect(guarded.outcome).toBe("guarded");
    expect(calls[0]?.body).toMatchObject({
      p_cell: denCell("youtube.com", "jungle"),
      p_map_bits: mapBits("youtube.com"),
    });
    expect(calls[1]?.body).toMatchObject({ p_cell: CELL, p_map_bits: mapBits("github.com") });

    expect(await repo.mapWorld()).toEqual(world);
    expect(await repo.mapCloseTile(TX, TY)).toEqual(close);
    expect(await repo.mapVillage(CELL, 0)).toEqual(village);
    expect(await repo.mapCuratedOwners(NOW)).toEqual({ v: 1, d: [["github.com", 0, 1]] });
    expect(await repo.listUnpositionedDens(1000)).toEqual([
      { domain: "youtube.com", biome: "jungle" },
    ]);
    expect(
      await repo.mapBackfill(
        [{ domain: "github.com", cell: CELL, mapBits: mapBits("github.com") }],
        NOW,
      ),
    ).toEqual({ updated: 1, cells: 1 });
    expect(await repo.mapReconcile(NOW)).toEqual({ cells: 4 });
    expect(await repo.listGuardedDens("user-1", NOW)).toEqual([
      { domain: "github.com", biome: "caverns", ownerTribe: "mossborn", tier: 1 },
    ]);
    expect(calls.map((c) => c.name)).toEqual([
      "scout_den",
      "guard_den",
      "map_world",
      "map_close_tile",
      "map_village",
      "map_curated_owners",
      "map_unpositioned_dens",
      "map_backfill_dens",
      "map_reconcile",
      "player_guarded_dens",
    ]);
    expect(calls.find((c) => c.name === "map_backfill_dens")?.body).toMatchObject({
      p_rows: [{ domain: "github.com", cell: CELL, map_bits: mapBits("github.com") }],
      p_now: new Date(NOW).toISOString(),
    });
    expect(calls.find((c) => c.name === "map_close_tile")?.body).toEqual({
      p_tx: TX,
      p_ty: TY,
    });
    expect(await repo.mapCloseTile(TX, TY)).toEqual(close);
  });

  it("returns null for missing tiles and rejects malformed map JSON", async () => {
    const { repo } = fakeRpc({
      map_close_tile: null,
      map_village: null,
      map_world: { v: 1, clans: [], c: "bad", tv: [] },
    });
    expect(await repo.mapCloseTile(0, 0)).toBeNull();
    expect(await repo.mapVillage(0, 0)).toBeNull();
    await expect(repo.mapWorld()).rejects.toThrow("invalid");
  });
});
