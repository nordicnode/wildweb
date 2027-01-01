import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};
const NOW = Date.UTC(2027, 0, 4, 1);
const CLAN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PLAYER_ID = "11111111-1111-4111-8111-111111111111";

const clanJson = {
  id: CLAN_ID,
  tribe_id: "mossborn",
  name: "Amber Wardens",
  banner_seed: "0123456789abcdef0123456789abcdef",
  created_at: "2027-01-01T00:00:00.000Z",
  member_count: 3,
  active_members: 2,
  rank: "leader",
  warband: 1,
  joined_at: "2027-01-02T00:00:00.000Z",
  week_points: 4,
  total_points: 12,
  goal: { week: 2975, kind: "tend", progress: 7, target: 30, tiers_claimed: [1] },
  warband_goal: {
    week: 2975,
    warband: 1,
    kind: "scout",
    progress: 3,
    target: 24,
    claimed: false,
  },
};

describe("Supabase repository clans adapter", () => {
  it("calls the clan RPCs and maps every result shape", async () => {
    const requests: Array<{ name: string; body: Record<string, unknown> }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const name = String(url).split("/rpc/")[1] ?? String(url);
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      requests.push({ name, body });
      let payload: unknown = {};
      switch (name) {
        case "clan_for_player":
          payload = { clan: clanJson, cooldown_until: null };
          break;
        case "create_clan":
          payload = { outcome: "created", clan: clanJson, cooldown_until: null };
          break;
        case "join_clan":
          payload = {
            outcome: "leave_cooldown",
            retry_at: "2027-01-05T00:00:00.000Z",
          };
          break;
        case "leave_clan":
          payload = {
            outcome: "left",
            disbanded: false,
            clan_id: CLAN_ID,
            successor_id: PLAYER_ID,
            cooldown_until: "2027-01-05T01:00:00.000Z",
          };
          break;
        case "clan_manage_member":
          payload = { outcome: "updated", player_id: PLAYER_ID, rank: "officer", warband: 2 };
          break;
        case "note_clan_activity":
          payload = {
            outcome: "counted",
            amount: 1,
            progress: 8,
            target: 30,
            day_points: 2,
          };
          break;
        case "clan_goal_claim":
          payload = {
            outcome: "claimed",
            tier: 3,
            shells: 100,
            material: "peat",
            material_count: 6,
            egg_species: "bognewt",
            total_shells: 130,
            progress: 30,
            threshold: 30,
          };
          break;
        case "clan_den_network":
          payload = {
            clan_id: CLAN_ID,
            clan_name: "Amber Wardens",
            banner_seed: clanJson.banner_seed,
            guards: 2,
            total_guards: 3,
            banner: true,
            nearby_dens: 3,
            stronghold: true,
          };
          break;
        case "clan_ping_add":
          payload = {
            outcome: "sent",
            id: 7,
            clan_id: CLAN_ID,
            clan_name: "Amber Wardens",
            kind: "help",
            target_kind: "den",
            target: "Swamp den",
          };
          break;
        case "clan_warband_claim":
          payload = {
            outcome: "claimed",
            warband: 1,
            shells: 25,
            material: "peat",
            material_count: 3,
            total_shells: 155,
            progress: 24,
            target: 24,
          };
          break;
        case "clan_summary":
          payload = {
            outcome: "ok",
            clan: {
              id: CLAN_ID,
              tribe_id: "mossborn",
              name: "Amber Wardens",
              banner_seed: clanJson.banner_seed,
              created_at: clanJson.created_at,
              member_count: 3,
              active_members: 2,
            },
            rank: { bracket: "small", rank: 1, rate_bp: 35_000, progress: 7 },
            goal: { week: 2975, kind: "tend", progress: 7, target: 30, tiers_claimed: [1] },
            contributors: [
              {
                player_id: PLAYER_ID,
                display_name: "Ada",
                rank: "leader",
                warband: 1,
                week_points: 4,
                is_me: true,
              },
            ],
            named_regions: [
              {
                name: "Amber Reach",
                cell: 42,
                biome: "swamp",
                heart_id: 5,
                week: 2974,
                created_at: "2027-01-03T00:00:00.000Z",
              },
            ],
            me: {
              rank: "leader",
              warband: 1,
              joined_at: "2027-01-02T00:00:00.000Z",
              week_points: 4,
            },
          };
          break;
        case "clan_roster":
          payload = {
            outcome: "ok",
            page: 1,
            page_size: 25,
            total: 1,
            members: [
              {
                player_id: PLAYER_ID,
                display_name: "Ada",
                rank: "leader",
                warband: 1,
                joined_at: "2027-01-02T00:00:00.000Z",
                week_points: 4,
                active: true,
              },
            ],
          };
          break;
        case "clan_list":
          payload = {
            outcome: "ok",
            page: 1,
            page_size: 20,
            total: 1,
            clans: [
              {
                id: CLAN_ID,
                tribe_id: "mossborn",
                name: "Amber Wardens",
                banner_seed: clanJson.banner_seed,
                created_at: clanJson.created_at,
                member_count: 3,
                active_members: 2,
                bracket: "small",
                rank: 1,
                rate_bp: 35_000,
                goal: { week: 2975, kind: "tend", progress: 7, target: 30 },
              },
            ],
          };
          break;
        case "blight_cleanse":
          payload = {
            outcome: "struck",
            cell: 42,
            points: null,
            heart: {
              id: 5,
              cell: 42,
              biome: "swamp",
              hp: 0,
              max_hp: 300,
              defeated_at: "2027-01-04T01:00:00.000Z",
            },
            damage: 10,
            rewarded: 2,
            clan_credit: [
              {
                clan_id: CLAN_ID,
                clan_name: "Amber Wardens",
                damage: 100,
                contributors: 2,
                active_members: 2,
                member_count: 3,
                bracket: "small",
                bracket_rank: 1,
                rank: 1,
                rate_bp: 500_000,
              },
            ],
            named_region: {
              name: "Amber Reach",
              cell: 42,
              biome: "swamp",
              clan_id: CLAN_ID,
              clan_name: "Amber Wardens",
              heart_id: 5,
              week: 2974,
              created_at: "2027-01-04T01:00:00.000Z",
            },
            energy: 10,
            energy_updated_at: "2027-01-04T01:00:00.000Z",
          };
          break;
        case "blight_status":
          payload = {
            week: 2974,
            hearts: [
              {
                id: 5,
                cell: 42,
                biome: "swamp",
                hp: 0,
                max_hp: 300,
                defeated_at: "2027-01-04T01:00:00.000Z",
                contributors: 2,
                my_damage: 100,
                rewarded: true,
                clans: [
                  {
                    clan_id: CLAN_ID,
                    clan_name: "Amber Wardens",
                    damage: 100,
                    contributors: 2,
                    active_members: 2,
                    member_count: 3,
                    bracket: "small",
                    bracket_rank: 1,
                    rank: 1,
                    rate_bp: 500_000,
                  },
                ],
                landmark: {
                  name: "Amber Reach",
                  cell: 42,
                  biome: "swamp",
                  clan_id: CLAN_ID,
                  clan_name: "Amber Wardens",
                  heart_id: 5,
                  week: 2974,
                },
              },
            ],
            me: { cleanses: 1, cell_points: 0, heart_damage: 100, today: 1 },
          };
          break;
        default:
          payload = {};
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const repo = createSupabaseRepository(env, fakeFetch);
    const player = await repo.clanForPlayer(PLAYER_ID, NOW);
    expect(player.clan).toMatchObject({
      id: CLAN_ID,
      name: "Amber Wardens",
      memberCount: 3,
      activeMembers: 2,
      rank: "leader",
      weekPoints: 4,
      totalPoints: 12,
      goal: { week: 2975, kind: "tend", progress: 7, target: 30, tiersClaimed: [1] },
      warbandGoal: {
        week: 2975,
        warband: 1,
        kind: "scout",
        progress: 3,
        target: 24,
        claimed: false,
      },
    });

    const created = await repo.createClan({ userId: PLAYER_ID, name: "Amber Wardens", now: NOW });
    expect(created.outcome).toBe("created");
    if (created.outcome === "created") {
      expect(created.player.clan?.id).toBe(CLAN_ID);
    }
    expect(await repo.joinClan({ userId: PLAYER_ID, clanId: CLAN_ID, now: NOW })).toEqual({
      outcome: "leave_cooldown",
      retryAt: "2027-01-05T00:00:00.000Z",
    });
    expect(await repo.leaveClan({ userId: PLAYER_ID, now: NOW })).toEqual({
      outcome: "left",
      disbanded: false,
      clanId: CLAN_ID,
      successorId: PLAYER_ID,
      cooldownUntil: "2027-01-05T01:00:00.000Z",
    });
    expect(
      await repo.manageClanMember({
        userId: PLAYER_ID,
        targetId: PLAYER_ID,
        rank: "officer",
        warband: 2,
        now: NOW,
      }),
    ).toEqual({ outcome: "updated", playerId: PLAYER_ID, rank: "officer", warband: 2 });
    expect(
      await repo.noteClanActivity({ userId: PLAYER_ID, kind: "tend", amount: 1, now: NOW }),
    ).toEqual({ outcome: "counted", amount: 1, progress: 8, target: 30, dayPoints: 2 });
    expect(await repo.claimClanGoal({ userId: PLAYER_ID, tier: 3, week: 2975, now: NOW })).toEqual({
      outcome: "claimed",
      tier: 3,
      shells: 100,
      material: "peat",
      materialCount: 6,
      eggSpecies: "bognewt",
      totalShells: 130,
    });
    expect(await repo.claimClanWarbandGoal({ userId: PLAYER_ID, week: 2975, now: NOW })).toEqual({
      outcome: "claimed",
      warband: 1,
      shells: 25,
      material: "peat",
      materialCount: 3,
      totalShells: 155,
    });

    expect(await repo.clanDenNetwork("a.com", NOW)).toEqual({
      clanId: CLAN_ID,
      clanName: "Amber Wardens",
      bannerSeed: clanJson.banner_seed,
      guards: 2,
      totalGuards: 3,
      banner: true,
      nearbyDens: 3,
      stronghold: true,
    });
    expect(
      await repo.pingClan({
        userId: PLAYER_ID,
        kind: "help",
        targetKind: "den",
        targetLabel: "Swamp den",
        now: NOW,
      }),
    ).toEqual({
      outcome: "sent",
      id: 7,
      clanName: "Amber Wardens",
      kind: "help",
      targetKind: "den",
      targetLabel: "Swamp den",
    });

    const summary = await repo.clanSummary({ userId: PLAYER_ID, clanId: CLAN_ID, now: NOW });
    expect(summary.outcome).toBe("ok");
    if (summary.outcome === "ok") {
      expect(summary.summary.clan.name).toBe("Amber Wardens");
      expect(summary.summary.rank).toEqual({
        bracket: "small",
        rank: 1,
        rateBp: 35_000,
        progress: 7,
      });
      expect(summary.summary.contributors[0]).toMatchObject({
        displayName: "Ada",
        isMe: true,
      });
      expect(summary.summary.namedRegions[0]?.name).toBe("Amber Reach");
      expect(summary.summary.me?.rank).toBe("leader");
    }

    const roster = await repo.clanRoster({
      userId: PLAYER_ID,
      clanId: CLAN_ID,
      page: 1,
      query: "",
      now: NOW,
    });
    expect(roster).toEqual({
      outcome: "ok",
      page: 1,
      pageSize: 25,
      total: 1,
      members: [
        {
          playerId: PLAYER_ID,
          displayName: "Ada",
          rank: "leader",
          warband: 1,
          joinedAt: "2027-01-02T00:00:00.000Z",
          weekPoints: 4,
          active: true,
        },
      ],
    });

    const list = await repo.clanList({ userId: PLAYER_ID, query: "", page: 1, now: NOW });
    expect(list.outcome).toBe("ok");
    if (list.outcome === "ok") {
      expect(list.clans[0]).toMatchObject({
        id: CLAN_ID,
        bracket: "small",
        rank: 1,
        rateBp: 35_000,
        goal: { week: 2975, kind: "tend", progress: 7, target: 30 },
      });
    }

    const cleansed = await repo.cleanse({
      userId: PLAYER_ID,
      cell: null,
      heartId: 5,
      cost: 2,
      now: NOW,
      intervalMs: 3000,
      dailyCap: 40,
      clearPoints: 3,
      heartDamage: 10,
      rewardSpecies: {
        swamp: "bognewt",
        bazaar: "gilded-magpie",
        caverns: "glowmoth",
        reef: "reef-puffer",
        jungle: "canopy-howler",
        highlands: "highland-ibex",
      },
    });
    expect(cleansed.outcome).toBe("struck");
    if (cleansed.outcome === "struck") {
      expect(cleansed.clanCredit?.[0]).toMatchObject({
        clanId: CLAN_ID,
        clanName: "Amber Wardens",
        rank: 1,
        rateBp: 500_000,
      });
      expect(cleansed.namedRegion?.name).toBe("Amber Reach");
    }
    const status = await repo.blightStatus(PLAYER_ID, NOW);
    expect(status.hearts[0]?.clans?.[0]?.clanName).toBe("Amber Wardens");
    expect(status.hearts[0]?.landmark?.name).toBe("Amber Reach");

    expect(requests.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        "clan_for_player",
        "create_clan",
        "join_clan",
        "leave_clan",
        "clan_manage_member",
        "note_clan_activity",
        "clan_goal_claim",
        "clan_warband_claim",
        "clan_den_network",
        "clan_ping_add",
        "clan_summary",
        "clan_roster",
        "clan_list",
        "blight_cleanse",
        "blight_status",
      ]),
    );
    expect(requests.find((r) => r.name === "clan_summary")?.body).toMatchObject({
      p_user_id: PLAYER_ID,
      p_clan_id: CLAN_ID,
      p_now: new Date(NOW).toISOString(),
    });
  });

  it("reads permanent landmarks through the table select", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify([
          {
            name: "Amber Reach",
            cell: 42,
            biome: "swamp",
            clan_id: CLAN_ID,
            clan_name: "Amber Wardens",
            heart_id: 5,
            week: 2974,
            created_at: "2027-01-04T01:00:00.000Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    const landmarks = await repo.listLandmarks();
    expect(landmarks).toEqual([
      {
        name: "Amber Reach",
        cell: 42,
        biome: "swamp",
        clanId: CLAN_ID,
        clanName: "Amber Wardens",
        heartId: 5,
        week: 2974,
        createdAt: "2027-01-04T01:00:00.000Z",
      },
    ]);
    expect(calls[0]).toContain("landmark_names?select=");
    expect(calls[0]).toContain("limit=200");
  });
});
