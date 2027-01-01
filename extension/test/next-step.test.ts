import { ACTION_COSTS, BLIGHT, ENCOUNTER } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  BANNED_PLAYER_WORDS,
  formatWait,
  type NextStep,
  type NextStepState,
  nextStep,
  type SiteFacts,
} from "../src/next-step";
import {
  emptyTrailProgress,
  skipTutorial,
  TRAILS,
  type TrailFacts,
  type TrailId,
  type TrailProgress,
} from "../src/trail";

const HATCH = Date.UTC(2027, 0, 10, 12);

function facts(patch: Partial<TrailFacts> = {}): TrailFacts {
  return {
    hatched: true,
    hatchedAt: HATCH,
    catches: 1,
    eggs: 0,
    challenges: 0,
    scoutedEnemyDen: false,
    blightSeen: false,
    restingCreatures: 0,
    breedReadyCreatures: 0,
    denFlipped: false,
    inClan: false,
    guardBlockedHere: false,
    ...patch,
  };
}

function site(patch: Partial<SiteFacts> = {}): SiteFacts {
  return {
    kind: "website",
    biome: "swamp",
    visitCredited: true,
    visitProgress: 1,
    wild: null,
    den: { scouted: true, holder: "mossborn" },
    blight: false,
    ...patch,
  };
}

/** Progress with `id` running at `stepIndex` (earlier steps done, trail 1 done unless it is trail 1). */
function onTrail(id: TrailId, stepIndex = 0): TrailProgress {
  const trail = TRAILS.find((t) => t.id === id);
  if (!trail) throw new Error(id);
  const p = emptyTrailProgress();
  const firstDone = id === "first-steps" ? {} : { "first-steps": 1 };
  return {
    ...p,
    started: { ...firstDone, [id]: 2 },
    completed: firstDone,
    done: { [id]: trail.steps.slice(0, stepIndex).map((s) => s.id) },
  };
}

/** Every trail finished: nothing guides, everything is unlocked through play. */
function allDone(): TrailProgress {
  const times = Object.fromEntries(TRAILS.map((t) => [t.id, 1]));
  return { ...emptyTrailProgress(), started: times, completed: times };
}

function state(patch: Partial<NextStepState> = {}): NextStepState {
  return {
    signedIn: true,
    tribe: "mossborn",
    starterName: "Bognewt",
    energy: 12,
    trainable: null,
    progress: allDone(),
    facts: facts(),
    site: site(),
    urgent: { denLost: false, tendable: null, claimableQuest: null, eggReady: false },
    ambient: { quest: null, teamBackInMs: null, biomeHint: null },
    ...patch,
  };
}

describe("blocking steps come first, in order", () => {
  const everythingHappening = {
    site: site({ wild: { name: "Glowmoth" }, blight: true }),
    urgent: {
      denLost: true,
      tendable: { name: "Bognewt" },
      claimableQuest: { title: "Catch 3" },
      eggReady: true,
    },
  };

  it("asks a signed-out player to start, naming this site's biome", () => {
    const s = nextStep(state({ signedIn: false, tribe: null, ...everythingHappening }));
    expect(s).toMatchObject({
      id: "blocking:sign-in",
      tier: "blocking",
      text: "This site is a wild place: the Swamp.",
      action: { kind: "sign-in", label: "Start", energy: 0, affordable: true },
    });
    expect(
      nextStep(state({ signedIn: false, site: site({ kind: "none", biome: null }) })).text,
    ).toBe("Every website is a wild place.");
  });

  it("then the tribe pick, then the hatch", () => {
    expect(nextStep(state({ tribe: null, ...everythingHappening })).id).toBe("blocking:tribe");
    const unhatched = state({
      facts: facts({ hatched: false, hatchedAt: null }),
      progress: emptyTrailProgress(),
      ...everythingHappening,
    });
    expect(nextStep(unhatched)).toMatchObject({
      id: "blocking:hatch",
      action: { kind: "hatch" },
    });
  });

  it("are not skipped by Skip tutorial", () => {
    const s = state({
      facts: facts({ hatched: false, hatchedAt: null }),
      progress: skipTutorial(emptyTrailProgress(), 1),
    });
    expect(nextStep(s).id).toBe("blocking:hatch");
  });
});

describe("the First Trail", () => {
  const first = (patch: Partial<NextStepState> = {}) =>
    nextStep(state({ progress: onTrail("first-steps"), facts: facts({ catches: 0 }), ...patch }));

  it("waits for a website when the tab is not one", () => {
    expect(first({ site: site({ kind: "none", biome: null, den: null }) })).toMatchObject({
      id: "trail:first-steps:catch",
      tier: "trail",
      text: "Open any website you like. I'll wait here.",
      action: null,
      trail: { id: "first-steps", step: "catch", index: 0, count: 5, replay: false },
    });
  });

  it("shows the footprint meter during the real visit, clamped to 0-1", () => {
    const settling = first({ site: site({ visitCredited: false, visitProgress: 0.4 }) });
    expect(settling).toMatchObject({ text: "Something is rustling…", progress: 0.4, action: null });
    expect(first({ site: site({ visitCredited: false, visitProgress: 7 }) }).progress).toBe(1);
    expect(
      first({ site: site({ visitCredited: false, visitProgress: Number.NaN }) }).progress,
    ).toBe(0);
  });

  it("offers Catch for one energy pip, greyed out when the player has none", () => {
    const wild = site({ wild: { name: "Glowmoth" } });
    expect(first({ site: wild })).toMatchObject({
      text: "A wild Glowmoth is here!",
      icon: "wild",
      action: { kind: "catch", label: "Catch", energy: ENCOUNTER.catchCost, affordable: true },
    });
    expect(first({ site: wild, energy: 0 }).action?.affordable).toBe(false);
  });

  it("says what to do when a credited visit has no wild creature", () => {
    expect(first().text).toBe("No wild creature here this hour. Try another website.");
  });

  it("goes on to the dex, then scouting and guarding with the starter", () => {
    const at = (i: number, patch: Partial<NextStepState> = {}) =>
      nextStep(state({ progress: onTrail("first-steps", i), ...patch }));
    expect(at(1)).toMatchObject({ id: "trail:first-steps:dex", action: { kind: "open-dex" } });
    expect(at(2)).toMatchObject({
      id: "trail:first-steps:scout",
      action: { kind: "scout", label: "Scout this den", energy: ACTION_COSTS.scout },
    });
    expect(at(2, { site: site({ den: null }) })).toMatchObject({
      text: "This site has no den. Try another website.",
      action: null,
    });
    expect(at(3)).toMatchObject({
      id: "trail:first-steps:guard",
      text: "Guard this den with Bognewt.",
      action: { kind: "guard", label: "Guard with Bognewt", energy: ACTION_COSTS.guard },
    });
    expect(at(3, { energy: 1 }).action?.affordable).toBe(false);
    expect(at(3, { starterName: null }).text).toBe("Guard this den with your starter.");
  });

  it("skips guarding on an enemy den and explains why on the map step", () => {
    const s = nextStep(
      state({
        progress: onTrail("first-steps", 3),
        facts: facts({ guardBlockedHere: true }),
        site: site({ den: { scouted: true, holder: "emberclaw" } }),
      }),
    );
    expect(s).toMatchObject({
      id: "trail:first-steps:map",
      text: "Your tribe's dens are on the map.",
      detail: "Mossborn can't guard here. We'll take it back later.",
      action: { kind: "open-map" },
    });
  });

  it("opens the map only after the real visit is credited", () => {
    const waiting = nextStep(
      state({
        progress: onTrail("first-steps", 4),
        site: site({ visitCredited: false, visitProgress: 0.5 }),
      }),
    );
    expect(waiting).toMatchObject({ action: null, progress: 0.5 });
    expect(nextStep(state({ progress: onTrail("first-steps", 4) }))).toMatchObject({
      text: "Your den is on the map.",
      action: { kind: "open-map", label: "See map" },
    });
  });

  it("comes before urgent and here steps", () => {
    const s = nextStep(
      state({
        progress: onTrail("first-steps", 1),
        urgent: { denLost: true, tendable: { name: "X" }, claimableQuest: null, eggReady: true },
        site: site({ wild: { name: "Glowmoth" }, den: { scouted: false, holder: null } }),
      }),
    );
    expect(s.tier).toBe("trail");
  });
});

describe("later trails adapt to what is possible now", () => {
  it("offers Claim only when a quest is done", () => {
    expect(nextStep(state({ progress: onTrail("quests", 1) })).action?.kind).toBe("open-quests");
    const claim = nextStep(
      state({
        progress: onTrail("quests", 1),
        urgent: {
          denLost: false,
          tendable: null,
          claimableQuest: { title: "Scout 2 dens" },
          eggReady: false,
        },
      }),
    );
    expect(claim).toMatchObject({
      text: "Quest done: Scout 2 dens.",
      action: { kind: "claim-quest" },
    });
  });

  it("charges three pips for the first challenge and names the resting creature for Tend", () => {
    expect(nextStep(state({ progress: onTrail("rivals", 1) })).action).toMatchObject({
      kind: "challenge",
      energy: ACTION_COSTS.challenge,
    });
    const tend = nextStep(
      state({
        progress: onTrail("rivals", 2),
        facts: facts({ restingCreatures: 1 }),
        urgent: {
          denLost: false,
          tendable: { name: "Reefling" },
          claimableQuest: null,
          eggReady: false,
        },
      }),
    );
    expect(tend).toMatchObject({
      text: "Reefling is resting. Tend it to help it recover.",
      action: { kind: "tend" },
    });
  });

  it("cleanses only on a Blighted site", () => {
    const away = nextStep(state({ progress: onTrail("blight", 1) }));
    expect(away.action).toBeNull();
    const there = nextStep(state({ progress: onTrail("blight", 1), site: site({ blight: true }) }));
    expect(there.action).toMatchObject({ kind: "cleanse", energy: BLIGHT.cleanseCost });
  });

  it("offers Hatch only when the egg is ready", () => {
    expect(nextStep(state({ progress: onTrail("eggs", 1) })).action).toBeNull();
    expect(
      nextStep(
        state({
          progress: onTrail("eggs", 1),
          urgent: { denLost: false, tendable: null, claimableQuest: null, eggReady: true },
        }),
      ).action?.kind,
    ).toBe("hatch-egg");
  });

  it("names the creature with a training point", () => {
    const s = nextStep(state({ progress: onTrail("team", 1), trainable: { name: "Glowmoth" } }));
    expect(s.text).toBe("Glowmoth has a training point to spend.");
  });
});

describe("urgent, here and ambient steps after the trails", () => {
  const urgentAll = {
    denLost: true,
    tendable: { name: "Bognewt" },
    claimableQuest: { title: "Catch 3" },
    eggReady: true,
  };

  it("orders urgent: den taken, tend, claim, egg", () => {
    const ids: string[] = [];
    let u = { ...urgentAll };
    for (const clear of ["denLost", "tendable", "claimableQuest", "eggReady"] as const) {
      ids.push(nextStep(state({ urgent: u })).id);
      u = { ...u, [clear]: clear === "denLost" || clear === "eggReady" ? false : null };
    }
    expect(ids).toEqual([
      "urgent:den-lost",
      "urgent:tend",
      "urgent:claim-quest",
      "urgent:egg-ready",
    ]);
  });

  it("orders here: wild, unscouted den, Blight", () => {
    const all = site({
      wild: { name: "Glowmoth" },
      den: { scouted: false, holder: null },
      blight: true,
    });
    expect(nextStep(state({ site: all })).id).toBe("here:wild");
    expect(nextStep(state({ site: { ...all, wild: null } })).id).toBe("here:scout");
    expect(
      nextStep(state({ site: { ...all, wild: null, den: { scouted: true, holder: null } } })).id,
    ).toBe("here:blight");
    expect(nextStep(state({ site: site({ kind: "none", wild: { name: "Glowmoth" } }) })).tier).toBe(
      "ambient",
    );
  });

  it("puts urgent before here", () => {
    const s = nextStep(
      state({
        urgent: { ...urgentAll, denLost: false },
        site: site({ wild: { name: "Glowmoth" } }),
      }),
    );
    expect(s.id).toBe("urgent:tend");
  });

  it("orders ambient: team resting, nearest quest, biome hint, browse", () => {
    const ambient = {
      teamBackInMs: 2 * 3_600_000 + 10 * 60_000,
      quest: { title: "Guard 2 dens", progress: 5, goal: 2 },
      biomeHint: { biome: "reef" as const, typeName: "Tide" },
    };
    expect(nextStep(state({ ambient })).text).toBe("Your team is resting: back in 2h 10m.");
    const quest = nextStep(state({ ambient: { ...ambient, teamBackInMs: null } }));
    expect(quest).toMatchObject({
      text: "Next quest: Guard 2 dens (2/2).",
      action: { kind: "open-quests" },
    });
    expect(nextStep(state({ ambient: { ...ambient, teamBackInMs: null, quest: null } })).text).toBe(
      "Visit a Reef site to find Tide creatures.",
    );
    expect(
      nextStep(state({ ambient: { teamBackInMs: null, quest: null, biomeHint: null } })).id,
    ).toBe("ambient:browse");
  });
});

describe("suggestions only name unlocked systems", () => {
  // Trail 1 and Quests done; nothing else has started.
  const early: TrailProgress = {
    ...emptyTrailProgress(),
    started: { "first-steps": 1, quests: 2 },
    completed: { "first-steps": 1, quests: 3 },
  };

  it("hides Tend, eggs and the Blight until their trails start", () => {
    const s = state({
      progress: early,
      urgent: {
        denLost: false,
        tendable: { name: "Bognewt" },
        claimableQuest: null,
        eggReady: true,
      },
      site: site({ blight: true }),
      ambient: { quest: null, teamBackInMs: null, biomeHint: null },
    });
    expect(nextStep(s).id).toBe("ambient:browse");
    expect(nextStep({ ...s, showEverything: true }).id).toBe("urgent:tend");
  });

  it("shows quests once Daily quests has started", () => {
    const s = state({
      progress: early,
      urgent: {
        denLost: false,
        tendable: null,
        claimableQuest: { title: "Catch 1" },
        eggReady: false,
      },
    });
    expect(nextStep(s).id).toBe("urgent:claim-quest");
  });

  it("shows nothing but the trail to a player mid First Trail", () => {
    expect(nextStep(state({ progress: onTrail("first-steps", 4) })).tier).toBe("trail");
  });

  it("gives skipped players and veterans everything with no trail", () => {
    const veteran = { ...emptyTrailProgress(), veteranAt: 1 };
    const u = { denLost: false, tendable: null, claimableQuest: null, eggReady: true };
    expect(nextStep(state({ progress: veteran, urgent: u })).id).toBe("urgent:egg-ready");
    const skipped = skipTutorial(onTrail("first-steps"), 5);
    expect(nextStep(state({ progress: skipped, site: site({ blight: true }) })).id).toBe(
      "here:blight",
    );
  });
});

describe("copy rules (design doc §9)", () => {
  function wordCount(text: string): number {
    return text.split(/\s+/).filter(Boolean).length;
  }

  function everyStep(): NextStep[] {
    const sites: SiteFacts[] = [
      site({ kind: "none", biome: null, den: null }),
      site({ visitCredited: false, visitProgress: 0.3 }),
      site({ wild: { name: "Glowmoth" } }),
      site({ den: null }),
      site({ den: { scouted: false, holder: null }, blight: true }),
      site(),
    ];
    const urgents = [
      { denLost: false, tendable: null, claimableQuest: null, eggReady: false },
      {
        denLost: false,
        tendable: { name: "Bognewt" },
        claimableQuest: { title: "Catch 3 wild creatures" },
        eggReady: true,
      },
      { denLost: true, tendable: null, claimableQuest: null, eggReady: false },
    ];
    const progresses: TrailProgress[] = [allDone(), emptyTrailProgress()];
    for (const trail of TRAILS) {
      trail.steps.forEach((_s, i) => {
        progresses.push(onTrail(trail.id, i));
      });
    }
    const out: NextStep[] = [];
    for (const progress of progresses) {
      for (const s of sites) {
        for (const urgent of urgents) {
          for (const guardBlockedHere of [false, true]) {
            out.push(
              nextStep(
                state({
                  progress,
                  site: s,
                  urgent,
                  facts: facts({ guardBlockedHere, restingCreatures: 1 }),
                  ambient: {
                    quest: { title: "Scout 2 dens", progress: 1, goal: 2 },
                    teamBackInMs: null,
                    biomeHint: null,
                  },
                }),
              ),
            );
          }
        }
      }
    }
    for (const signedIn of [false, true]) {
      out.push(nextStep(state({ signedIn, tribe: null })));
    }
    out.push(nextStep(state({ ambient: { quest: null, teamBackInMs: 90_000, biomeHint: null } })));
    out.push(
      nextStep(
        state({
          ambient: {
            quest: null,
            teamBackInMs: null,
            biomeHint: { biome: "caverns", typeName: "Stone" },
          },
        }),
      ),
    );
    return out;
  }

  const steps = everyStep();

  it("has copy written for every trail step", () => {
    const trailIds = new Set(steps.filter((s) => s.tier === "trail").map((s) => s.id));
    for (const trail of TRAILS) {
      for (const st of trail.steps) {
        expect(trailIds, `${trail.id}:${st.id}`).toContain(`trail:${trail.id}:${st.id}`);
      }
    }
    expect(steps.some((s) => s.text.startsWith("Next:"))).toBe(false);
  });

  it("keeps each line short, in plain words, with verb buttons and pips instead of cost text", () => {
    expect(steps.length).toBeGreaterThan(300);
    for (const s of steps) {
      expect(s.text.length, s.id).toBeGreaterThan(0);
      expect(wordCount(s.text), `${s.id}: ${s.text}`).toBeLessThanOrEqual(20);
      if (s.detail !== null) {
        expect(wordCount(s.detail), `${s.id}: ${s.detail}`).toBeLessThanOrEqual(20);
      }
      for (const line of [s.text, s.detail ?? "", s.action?.label ?? ""]) {
        for (const banned of BANNED_PLAYER_WORDS) {
          expect(line, `${s.id}: ${banned}`).not.toMatch(banned);
        }
      }
      if (s.action) {
        expect(wordCount(s.action.label), s.id).toBeLessThanOrEqual(3);
        expect(s.action.label, s.id).not.toMatch(/energy|\(|\d/);
        expect(s.action.label[0], s.id).toMatch(/[A-Z]/);
        expect(Number.isInteger(s.action.energy) && s.action.energy >= 0, s.id).toBe(true);
      }
    }
  });

  it("flags the banned words it is meant to catch", () => {
    for (const bad of [
      "A spawn appeared",
      "World Pulse",
      "Open the Hub",
      "Spar scouted den (free, local)",
      "Guard (2 energy)",
      "resets at 00:00 UTC",
      "KO for 8h",
    ]) {
      expect(
        BANNED_PLAYER_WORDS.some((re) => re.test(bad)),
        bad,
      ).toBe(true);
    }
  });
});

describe("purity", () => {
  it("does not change its input and gives the same answer twice", () => {
    const s = state({
      progress: onTrail("first-steps", 2),
      site: site({ wild: { name: "Glowmoth" } }),
    });
    const before = JSON.stringify(s);
    const a = nextStep(s);
    expect(nextStep(s)).toEqual(a);
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("formatWait", () => {
  it("rounds up to whole minutes and never says a time in the past", () => {
    expect(formatWait(0)).toBe("any moment");
    expect(formatWait(-5)).toBe("any moment");
    expect(formatWait(Number.NaN)).toBe("any moment");
    expect(formatWait(1)).toBe("1m");
    expect(formatWait(59 * 60_000)).toBe("59m");
    expect(formatWait(60 * 60_000)).toBe("1h");
    expect(formatWait(60 * 60_000 + 1)).toBe("1h 1m");
    expect(formatWait(8 * 3_600_000)).toBe("8h");
  });
});
