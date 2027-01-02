// Here tab: this site's card, wild creature, den actions, Blight and battles.

import {
  ACTION_COSTS,
  BIOMES,
  battleFieldFromWorld,
  biomeForageMaterials,
  buildDenMatchup,
  DEN_BIOME_MATERIAL,
  DEN_YIELD,
  denTierAt,
  ENCOUNTER,
  formatKoRemaining,
  isBiomeId,
  levelForXp,
  materialName,
  phaseAt,
  resolveFormation,
  type SiteInfo,
  siteKeyFor,
  speciesName,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import {
  ApiError,
  type ChallengeResult,
  type Creature,
  isDefiniteRefusal,
  type ScoutResult,
} from "../api";
import { BIOME_ART, materialArt, pixelArt, TRIBE_ART } from "../art";
import {
  availabilityOf,
  buildReplayAny,
  canChallengeDen,
  challengeChoices,
  createReplayPlayer,
  cycleFormation,
  hpPercent,
  isBattleLogV2,
  isValidAnyBattleLog,
  logFighters,
  newRequestId,
  outcomeText,
  REPLAY_ACTION_MS,
  REPLAY_ROUND_MS,
  stayedHomeLine,
  togglePick,
} from "../battle-replay";
import { renderBattleSummary } from "../battle-summary-view";
import { cleanseMessage, siteBlightView } from "../blight";
import { bustleForSite, bustleText } from "../bustle";
import { withCost } from "../cost-pips";
import { creatureArt, creatureDisplayName } from "../creature-art";
import { denStoryLine, guardNamesLine } from "../den-story";
import { denUpgradeRows } from "../den-upgrades";
import {
  applyCatchToDex,
  attemptKey,
  catchErrorMessage,
  catchMessage,
  encounterState,
  encounterView,
  firstCatchLine,
} from "../encounter";
import { guardChoices, scoutAfterGuard } from "../flow";
import { recordDenVisit } from "../fog";
import { renderHerdLine } from "../herd-line";
import { matchupLineWithAlso } from "../matchup-line";
import { rememberDen } from "../notify";
import {
  allKnockedOut,
  formatWait,
  noSpawnText,
  pulseWaitingText,
  quietWildsText,
  restingCreatures,
  settlingText,
  WHILE_THEY_REST,
} from "../panel-state";
import { iconCanvas, SHELL_ICON } from "../pixel-icons";
import { featuredHereLine } from "../site-of-the-day";
import { sparAgainstGuards } from "../spar";
import { siteControlLine } from "../tribe-control";
import { renderTypeChips, typeChipViews } from "../type-chips";
import { rememberDenKey } from "../wild-keys";
import { skyView } from "../world";
import {
  actionButton,
  api,
  applyEnergy,
  el,
  loadQuests,
  localStore,
  refreshMe,
  render,
  state,
  updateBadge,
  withBusy,
} from "./core";
export let skipReplay: (() => void) | null = null;

export function catchSpawn(slot: number): void {
  const site = state.site;
  const siteKey = state.siteKey;
  if (!site || !siteKey) {
    return;
  }
  const key = attemptKey(siteKey, slot);
  state.catchAnim = "throw";
  void withBusy(async () => {
    try {
      const result = await api.catchEncounter(site.domain, slot, wildHint(site));
      await learnDenKey(site, result.denKey, result.biome);
      state.attempts.set(key, result.outcome);
      applyEnergy(result.energy, result.energyUpdatedAt);
      state.dex = applyCatchToDex(state.dex, result);
      if (result.creature && state.me) {
        state.me = { ...state.me, creatures: [...state.me.creatures, result.creature] };
      }
      state.notice = catchMessage(result);
      state.catchAnim = result.outcome;
      if (result.firstWild === true) {
        if (result.outcome === "caught" && result.creature) {
          state.firstCatch = result.creature;
          // The celebration replaces the routine "Caught! ..." notice;
          // showing both would say the same thing twice. catchAnim stays.
          state.notice = null;
        }
        void refreshMe().catch(() => undefined);
      }
      void loadQuests();
    } catch (error) {
      state.catchAnim = null;
      const explained = error instanceof ApiError ? catchErrorMessage(error.code) : null;
      if (!explained || !(error instanceof ApiError)) {
        throw error;
      }
      if (error.code === "already_attempted" || error.code === "no_spawn") {
        state.attempts.set(key, "tried");
      }
      if (error.code === "first_wild_claimed") {
        void refreshMe().catch(() => undefined);
      }
      state.message = explained;
    }
  });
}

/** The biome hint a wild site sends on its first action (ADR-0135); curated sites send none. */
export function wildHint(site: SiteInfo): SiteInfo["biome"] | undefined {
  return site.tier === "wilds" ? site.biome : undefined;
}

/**
 * Keeps the den key the server returned for this site (ADR-0043, ADR-0135):
 * cached on this device only with its fixed biome, shown on the map, and used
 * for the badge from now on. Adopts the server's biome when it differs.
 */
export async function learnDenKey(
  site: SiteInfo,
  denKey: string | undefined,
  biome?: SiteInfo["biome"] | null,
): Promise<void> {
  if (typeof denKey !== "string" || state.site !== site) {
    return;
  }
  let current = site;
  if (site.tier === "wilds" && isBiomeId(biome) && biome !== site.biome) {
    current = { ...site, biome };
    state.site = current;
    state.siteKey = await siteKeyFor(current);
  }
  const known = state.denKey;
  state.denKey = denKey;
  if (current.tier === "wilds") {
    await rememberDenKey(localStore, current, denKey, Date.now(), biome ?? current.biome).catch(
      () => false,
    );
  }
  if (known !== denKey || current !== site) {
    await recordDenVisit(localStore, denKey, current.biome).catch(() => false);
    await updateBadge().catch(() => undefined);
  }
}

export function scoutSite(): void {
  const site = state.site;
  if (!site) {
    return;
  }
  void withBusy(async () => {
    const result = await api.scout(site.domain, wildHint(site));
    await learnDenKey(site, result.denKey ?? result.domain, result.biome);
    state.scout = result;
    state.spar = null;
    applyEnergy(result.energy, result.energyUpdatedAt);
    if (result.egg) {
      state.notice = `You found a ${speciesName(result.egg.speciesId)} egg!`;
    }
    void loadQuests();
  });
}

export function guardSite(creature: Creature): void {
  const site = state.site;
  if (!site) {
    return;
  }
  void withBusy(async () => {
    const result = await api.guard(site.domain, creature.id, wildHint(site));
    state.guardPick = false;
    const denKey = result.denKey ?? result.domain;
    await learnDenKey(site, denKey, result.biome);
    applyEnergy(result.energy, result.energyUpdatedAt);
    state.notice = result.refreshed
      ? `${creatureDisplayName(creature)}'s post here is refreshed.`
      : `${creatureDisplayName(creature)} is now guarding ${site.domain}.`;
    const tribe = result.ownerTribe ?? state.me?.profile?.tribeId ?? null;
    if (tribe) {
      // Kept on this device only, so a later flip can be announced (ADR-0036).
      void rememberDen(localStore, {
        key: denKey,
        label: site.domain,
        tribe,
        since: Date.now(),
      }).catch(() => undefined);
    }
    await refreshMe();
    // No re-scout: that charged scout energy on top of guard (ADR-0713).
    state.scout = scoutAfterGuard(state.scout, result);
    state.snapshotOwner = result.ownerTribe;
    await updateBadge(true).catch(() => undefined);
    void loadQuests();
  });
}

/** Who holds this site's den, from the last scout or the cached snapshot. */
export function currentDenOwner(): TribeId | null {
  if (state.denKey !== null && state.scout?.domain === state.denKey) {
    return state.scout.ownerTribe;
  }
  return state.snapshotOwner;
}

export function openPicker(): void {
  state.picker = { selected: [], active: null, requestId: null };
  state.message = null;
  render();
}

export function closePicker(): void {
  state.picker = null;
  render();
}

export function togglePickerCreature(id: string): void {
  if (!state.picker) {
    return;
  }
  // A changed pick is a new attempt, so it gets a new request id.
  state.picker = {
    selected: togglePick(state.picker.selected, id),
    active: null,
    requestId: null,
  };
  render();
}

export function cyclePickerFormation(): void {
  const picker = state.picker;
  if (!picker) {
    return;
  }
  state.picker = {
    selected: picker.selected,
    active: cycleFormation(picker.selected, picker.active),
    requestId: null,
  };
  render();
}

export function startChallenge(): void {
  const picker = state.picker;
  const site = state.site;
  if (!picker || picker.selected.length === 0 || !site) {
    return;
  }
  const requestId = picker.requestId ?? newRequestId();
  picker.requestId = requestId;
  const creatureIds = [...picker.selected];
  const formation = resolveFormation(creatureIds, picker.active ?? undefined);
  const active = picker.active !== null ? formation?.active : undefined;
  void withBusy(async () => {
    let result: ChallengeResult;
    try {
      result = await api.challenge(site.domain, creatureIds, requestId, active, wildHint(site));
    } catch (error) {
      // A definite refusal ends this attempt; an ambiguous failure (network,
      // timeout, 5xx) keeps the id so a retry cannot fight twice (ADR-0712).
      if (isDefiniteRefusal(error) && state.picker) {
        state.picker.requestId = null;
      }
      throw error;
    }
    state.picker = null;
    await learnDenKey(site, result.denKey, result.biome);
    if (result.energy !== null && result.energyUpdatedAt !== null) {
      applyEnergy(result.energy, result.energyUpdatedAt);
    }
    const validLog = isValidAnyBattleLog(result.log);
    patchScoutAfterBattle(result, validLog);
    if (validLog) {
      playBattle(result);
    } else {
      state.notice = result.winner === "attacker" ? "Victory!" : "Defeat";
    }
    await refreshMe().catch(() => undefined);
    await updateBadge(true).catch(() => undefined);
  });
}

/** Updates the scouted den line from the battle result without spending energy on a re-scout. */
export function patchScoutAfterBattle(result: ChallengeResult, validLog: boolean): void {
  const scout = state.scout;
  if (!scout || scout.domain !== result.denKey) {
    state.snapshotOwner = result.ownerTribe;
    return;
  }
  const knocked = new Set(result.knockedOut);
  const guards = result.flipped
    ? (validLog ? logFighters(result.log) : [])
        .filter((f) => f.side === "attacker" && !knocked.has(f.id))
        .map((f) => ({
          creatureId: f.id,
          playerId: state.me?.userId ?? "",
          speciesId: f.speciesId,
          postedAt: result.createdAt,
        }))
    : scout.guards.filter((g) => !knocked.has(g.creatureId));
  state.scout = {
    ...scout,
    ownerTribe: result.ownerTribe,
    strength: result.strength ?? scout.strength,
    guards,
  };
  state.snapshotOwner = result.ownerTribe;
}

export function playBattle(result: ChallengeResult): void {
  const replay = buildReplayAny(result.log);
  state.battle = { result, replay, frame: 0, done: false };
  const player = createReplayPlayer({
    frames: replay.frames.length,
    roundMs: isBattleLogV2(result.log) ? REPLAY_ACTION_MS : REPLAY_ROUND_MS,
    onFrame: (index) => {
      if (state.battle) {
        state.battle.frame = index;
        render();
      }
    },
    onDone: () => {
      if (state.battle) {
        state.battle.done = true;
        render();
      }
      skipReplay = null;
    },
  });
  skipReplay = () => player.skip();
  player.start();
}

export function sparDen(scout: ScoutResult): void {
  const site = state.site;
  if (!site) {
    return;
  }
  const now = Date.now();
  const attackers = (state.me?.creatures ?? [])
    .filter((creature) => availabilityOf(creature, now).available)
    .slice(0, 3);
  const field = state.pulse
    ? battleFieldFromWorld(state.pulse, site.biome, now)
    : {
        biome: site.biome,
        weather: "clear",
        phase: phaseAt(site.biome, now).phase,
        homeground: site.biome,
      };
  const seed = `spar:v2:${state.siteKey ?? site.domain}:${attackers.map((c) => c.id).join(",")}:${scout.guards.map((g) => g.creatureId).join(",")}`;
  const result = sparAgainstGuards(attackers, scout.guards, { seed, field });
  state.spar = { siteKey: state.siteKey, text: result.text };
  render();
}

export function renderEncounter(energy: number): HTMLElement | null {
  const now = Date.now();
  const encounter = encounterState({
    playerId: state.me?.userId,
    site: state.site,
    siteKey: state.siteKey,
    nowMs: now,
    pulse: state.pulse,
    visit: state.visit,
    firstWild: state.me?.firstWildReady === true,
  });
  const emptyCard = (kind: string, text: string) => {
    const box = el("div", { className: "encounter-card is-empty", data: { empty: kind } });
    box.append(el("p", { text }));
    return box;
  };
  switch (encounter.kind) {
    case "none":
      return null;
    case "settling":
      // Real visits only (ADR-0043): a page must load and stay in view ~20 s.
      return emptyCard("settling", settlingText());
    case "pulse":
      // Spawns come from this hour's World Pulse (ADR-0034); until it arrives, say so.
      return emptyCard("pulse", pulseWaitingText());
    case "empty":
      return emptyCard("no-spawn", noSpawnText(now));
    case "quiet":
      return emptyCard("quiet", quietWildsText(now));
  }
  const spawn = encounter.spawn;
  const siteKey = state.siteKey as string;
  const rosterFull = (state.me?.creatures.length ?? 0) >= ENCOUNTER.rosterCap;
  const view = encounterView({
    spawn,
    energy,
    outcome: state.attempts.get(attemptKey(siteKey, spawn.slot)) ?? null,
    busy: state.busy,
  });
  const card = el("div", {
    className: view.blighted ? "encounter-card is-blighted" : "encounter-card",
    data: { encounter: view.speciesId, rarity: view.rarity, anim: state.catchAnim ?? "idle" },
  });
  card.append(creatureArt(view.look, 2));
  card.append(el("h2", { text: view.title }));
  card.append(el("p", { text: view.speciesLine, className: "species-line" }));
  if (view.types.length > 0) {
    card.append(renderTypeChips(view.types));
  }
  card.append(
    el("p", {
      text: `${view.rarityLabel} · ${view.oddsHint}`,
      className: `rarity rarity-${view.rarity}`,
    }),
  );
  if (view.outcome === null) {
    card.append(
      withCost(
        actionButton(
          view.catchLabel,
          { action: "catch" },
          () => catchSpawn(view.slot),
          !view.canCatch || rosterFull,
        ),
        view.catchCost,
      ),
    );
    if (rosterFull) {
      card.append(
        el("p", {
          text: `Your team is full (${ENCOUNTER.rosterCap} creatures). No room for another catch.`,
          data: { empty: "roster-full" },
        }),
      );
    }
  }
  if (view.note) {
    card.append(el("p", { text: view.note, data: { encounterNote: view.outcome ?? "info" } }));
  }
  return card;
}

export function renderSiteCard(energy: number): HTMLElement {
  const card = el("div", { className: "site-card", data: { siteCard: "" } });
  const site = state.site;
  if (!site) {
    card.classList.add("is-empty");
    card.append(el("h2", { text: state.hostname ? "Not part of the wilds" : "No website open" }));
    card.append(
      el("p", {
        text: state.hostname
          ? "This page sits outside the game. Switch to any other website to find its den and wild creatures."
          : "Open any website in this tab. Its den and wild creatures show up here.",
        data: { untamed: "" },
      }),
    );
    return card;
  }
  const biome = BIOMES[site.biome];
  card.append(pixelArt(BIOME_ART[site.biome], "biome", 2));
  // The domain shown here is local; the server only ever sees the den key.
  if (site.tier === "wilds") {
    card.append(
      el("h2", {
        text: `${site.domain} · the wilds (${biome.name})`,
        data: { wilds: site.biome },
      }),
    );
  } else {
    card.append(el("h2", { text: `${site.domain} · ${biome.name}` }));
  }
  card.append(renderSky(site.biome));
  const featured = featuredHereLine(state.pulse, site);
  if (featured) {
    card.append(el("p", { text: featured, className: "tend-note", data: { featuredSite: "" } }));
  }
  const herd = renderHerdLine(state.pulse?.state.migrations, site.biome, Date.now());
  if (herd) {
    card.append(herd);
  }
  const controlLine = siteControlLine(
    state.control,
    site.biome,
    state.me?.profile?.tribeId ?? null,
  );
  if (controlLine) {
    card.append(
      el("p", {
        text: controlLine,
        className: "tend-note",
        data: { tribeControl: site.biome },
      }),
    );
  }
  const blight = renderBlight(energy);
  if (blight) {
    card.append(blight);
  }
  const scout = state.denKey !== null && state.scout?.domain === state.denKey ? state.scout : null;
  if (scout) {
    const owner = scout.ownerTribe ? TRIBES[scout.ownerTribe].name : "Unclaimed";
    const denLine = el("p", {
      text: `${owner} den · strength ${scout.strength} · ${scout.guards.length} guard${scout.guards.length === 1 ? "" : "s"}`,
      className: "with-art",
      data: { denOwner: scout.ownerTribe ?? "none" },
    });
    if (scout.ownerTribe) {
      denLine.prepend(pixelArt(TRIBE_ART[scout.ownerTribe], "tribe"));
    }
    card.append(denLine);
    const story = denStoryLine(scout, Date.now());
    if (story) {
      card.append(el("p", { text: story, className: "tend-note", data: { denStory: "" } }));
    }
    const guardNames = guardNamesLine(scout.guards);
    if (guardNames) {
      card.append(el("p", { text: guardNames, className: "tend-note", data: { guardNames: "" } }));
    }
    if (scout.guards.length > 0) {
      card.append(renderMatchup(scout));
      card.append(actionButton("Practice fight (free)", { action: "spar" }, () => sparDen(scout)));
      if (state.spar && state.spar.siteKey === state.siteKey) {
        card.append(
          el("p", {
            text: state.spar.text,
            className: "tend-note",
            data: { spar: "result" },
          }),
        );
      }
    }
  }
  if (scout) {
    card.append(denYieldLine(site.biome, scout.strength, scout.ownerTribe));
    const upgrades = renderDenUpgrades(scout.ownerTribe);
    if (upgrades) card.append(upgrades);
  } else {
    card.append(
      el("p", {
        text: "Scout to see who holds this den and what it pays its guards each day.",
        className: "tend-note",
        data: { denYield: "unknown" },
      }),
    );
  }
  const actions = el("div", { className: "den-actions" });
  card.append(actions);
  actions.append(
    withCost(
      actionButton("Scout this den", { action: "scout" }, scoutSite, energy < ACTION_COSTS.scout),
      ACTION_COSTS.scout,
    ),
  );
  const now = Date.now();
  const myTribe = state.me?.profile?.tribeId ?? null;
  const holder = currentDenOwner();
  const enemyHeld = holder !== null && myTribe !== null && holder !== myTribe;
  if (enemyHeld) {
    card.append(
      el("p", {
        text: `${TRIBES[holder].name} holds this den. Challenge it to take it over; you can't guard here.`,
        data: { enemyDen: holder },
      }),
    );
  }
  // The den's buttons follow who holds it, so the reason reads first.
  card.append(actions);
  // O7: one Guard button opens a creature picker, instead of a button per
  // creature burying the site card (onboarding-v2 §8.1).
  const guardable = enemyHeld ? [] : guardChoices(state.me?.creatures ?? []);
  if (guardable.length > 0 && !state.guardPick) {
    actions.append(
      withCost(
        actionButton(
          "Guard this den",
          { action: "guard-open" },
          () => {
            state.guardPick = true;
            render();
          },
          energy < ACTION_COSTS.guard,
        ),
        ACTION_COSTS.guard,
      ),
    );
  }
  if (guardable.length > 0 && state.guardPick) {
    card.append(renderGuardPicker(guardable, energy, now));
  }
  const owner = currentDenOwner();
  if (canChallengeDen(state.me?.profile?.tribeId ?? null, owner)) {
    if (state.picker) {
      card.append(renderPicker(energy));
    } else {
      actions.append(
        withCost(
          actionButton(
            "Challenge this den",
            { action: "challenge" },
            openPicker,
            energy < ACTION_COSTS.challenge,
          ),
          ACTION_COSTS.challenge,
        ),
      );
    }
  }
  return card;
}

/**
 * O7 Guard picker: pick who guards this den. Posted creatures first (a post
 * can be refreshed), then healthy by Guard, resting last with their timer and
 * no button until they are back. The server still decides the outcome.
 */
export function renderGuardPicker(
  choices: readonly Creature[],
  energy: number,
  now: number,
): HTMLElement {
  const box = el("div", { className: "challenge-picker guard-picker", data: { guardPicker: "" } });
  box.append(el("p", { text: "Who guards this den? They earn Shells and materials each day." }));
  for (const creature of choices) {
    const availability = availabilityOf(creature, now);
    const resting = !availability.available && availability.reason === "ko";
    const row = el("div", {
      className: `pick-row guard-row${resting ? " is-ko" : ""}`,
      data: { guardCreature: creature.id },
    });
    const label = el("span", { className: "guard-label" });
    label.append(el("strong", { text: creatureDisplayName(creature) }));
    const status = resting
      ? `Resting · back in ${formatKoRemaining(availability.koRemainingMs)}`
      : availability.available
        ? "Home"
        : "Guarding";
    label.append(
      el("span", {
        text: `Lv ${levelForXp(creature.xp ?? 0)} · ${status}`,
        className: "tend-note",
        data: resting ? { koCountdown: creature.id } : {},
      }),
    );
    row.append(creatureArt(creature, 1), label);
    row.append(
      withCost(
        actionButton(
          resting ? "Resting" : availability.available ? "Guard" : "Refresh post",
          { action: "guard", creatureId: creature.id },
          () => guardSite(creature),
          resting || energy < ACTION_COSTS.guard,
        ),
        ACTION_COSTS.guard,
      ),
    );
    box.append(row);
  }
  box.append(
    actionButton("Cancel", { action: "guard-cancel" }, () => {
      state.guardPick = false;
      render();
    }),
  );
  return box;
}

// The Blight on this site (ADR-0037): shown from the cached pulse, no request.
export function renderBlight(energy: number): HTMLElement | null {
  const view = siteBlightView({
    pulse: state.pulse,
    // The spot the device places this site at, the same one its spawns use.
    denKey: state.siteKey,
    biome: state.site?.biome ?? null,
    energy,
    nowMs: Date.now(),
    busy: state.busy,
  });
  if (!view) {
    return null;
  }
  const box = el("div", {
    className: view.blighted ? "blight-row is-blighted" : "blight-row",
    data: { blight: view.heart ? "heart" : view.blighted ? "blighted" : "clear" },
  });
  box.append(el("p", { text: view.title, className: "blight-title" }));
  if (view.blighted) {
    box.append(el("p", { text: view.note, className: "sky-next" }));
    const heart = view.heart;
    box.append(
      withCost(
        actionButton(
          view.cleanseLabel,
          { action: heart ? "strike" : "cleanse" },
          () => cleanseSite(view.cell, heart?.id ?? null),
          !view.canCleanse,
        ),
        view.cleanseCost,
      ),
    );
  }
  return box;
}

export function cleanseSite(cell: number, heartId: number | null): void {
  const site = state.site;
  if (!site) {
    return;
  }
  void withBusy(async () => {
    const hint = wildHint(site);
    const result = await api.cleanse(
      heartId === null
        ? hint
          ? { cell, site: site.domain, biome: hint }
          : { cell, site: site.domain }
        : { heart: heartId },
    );
    applyEnergy(result.energy, result.energyUpdatedAt);
    state.notice = cleanseMessage(result);
    void loadQuests();
  });
}

export function renderPicker(energy: number): HTMLElement {
  const picker = state.picker;
  const box = el("div", { className: "challenge-picker", data: { picker: "" } });
  box.append(el("p", { text: "Pick up to 3 healthy creatures to attack with." }));
  const now = Date.now();
  const selected = picker?.selected ?? [];
  for (const creature of challengeChoices(state.me?.creatures ?? [], now)) {
    const availability = availabilityOf(creature, now);
    const chosen = selected.includes(creature.id);
    const row = el("label", {
      className: `pick-row${availability.available ? "" : " is-ko"}${chosen ? " is-picked" : ""}`,
      data: { pick: creature.id },
    });
    const box2 = document.createElement("input");
    box2.type = "checkbox";
    box2.checked = chosen;
    box2.disabled = state.busy || !availability.available || (!chosen && selected.length >= 3);
    box2.addEventListener("change", () => togglePickerCreature(creature.id));
    const shownName = creatureDisplayName(creature);
    const label = availability.available
      ? shownName
      : availability.reason === "ko"
        ? `${shownName} · KO ${formatKoRemaining(availability.koRemainingMs)}`
        : `${shownName} · guarding`;
    row.append(box2, creatureArt(creature, 1), el("span", { text: label }));
    box.append(row);
  }
  if (selected.length === 3) {
    const formation = resolveFormation(selected, picker?.active ?? undefined) ?? {
      active: selected.slice(0, 2),
      reserve: selected.slice(2),
    };
    const nameOf = (id: string) => {
      const creature = state.me?.creatures.find((c) => c.id === id);
      return creature ? creatureDisplayName(creature) : id;
    };
    box.append(
      el("p", {
        text: `Field: ${formation.active.map(nameOf).join(", ")} · Reserve: ${formation.reserve.map(nameOf).join(", ")}`,
        data: { formation: "" },
      }),
      actionButton(
        "Swap reserve in",
        { action: "challenge-swap" },
        cyclePickerFormation,
        state.busy,
      ),
    );
  }
  box.append(
    withCost(
      actionButton(
        `Attack with ${selected.length}`,
        { action: "challenge-start" },
        startChallenge,
        selected.length === 0 || energy < ACTION_COSTS.challenge,
      ),
      ACTION_COSTS.challenge,
    ),
    actionButton("Cancel", { action: "challenge-cancel" }, closePicker),
  );
  return box;
}

export function renderBattle(root: HTMLElement): void {
  const battle = state.battle;
  if (!battle) {
    return;
  }
  const { replay, result } = battle;
  const frame = replay.frames[Math.min(battle.frame, replay.frames.length - 1)];
  if (!frame) {
    return;
  }
  const flipDone = battle.done && result.flipped;
  const section = el("section", {
    className: flipDone ? "battle den-flip" : "battle",
    data: { state: "battle" },
  });
  section.append(
    el("h2", {
      text: frame.round === 0 ? "Line-up" : (frame.label ?? `Round ${frame.round}`),
      data: { battleRound: String(frame.round) },
    }),
  );
  const damageTo = new Map<number, number>();
  for (const hit of frame.hits) {
    damageTo.set(hit.target, (damageTo.get(hit.target) ?? 0) + hit.damage);
  }
  for (const side of ["attacker", "defender"] as const) {
    const row = el("div", { className: `battle-side side-${side}`, data: { side } });
    replay.fighters.forEach((fighter, index) => {
      if (fighter.side !== side) {
        return;
      }
      const hp = frame.hp[index] ?? fighter.maxHp;
      const cell = el("div", {
        className: hp <= 0 ? "fighter is-ko" : "fighter",
        data: { fighter: fighter.id },
      });
      cell.append(creatureArt({ speciesId: fighter.speciesId }, 1));
      const bar = el("div", { className: "hp-bar" });
      const fill = el("div", { className: "hp-fill" });
      fill.style.width = `${hpPercent(hp, fighter.maxHp)}%`;
      bar.append(fill);
      cell.append(bar, el("span", { className: "hp-text", text: `${hp}/${fighter.maxHp}` }));
      const damage = damageTo.get(index);
      if (damage !== undefined) {
        cell.append(el("span", { className: "hit-number", text: `-${damage}` }));
      }
      row.append(cell);
    });
    section.append(row);
    if (side === "attacker") {
      section.append(el("p", { className: "battle-vs", text: "vs" }));
    }
  }
  if (battle.done) {
    const outcome = outcomeText(result.log, result.flipped, TRIBES[result.ownerTribe].name);
    section.append(el("h2", { text: outcome.title, data: { outcome: result.winner } }));
    section.append(el("p", { text: outcome.detail }));
    // Why you won or lost (ADR-0172, ADR-0560): up to three plain lines
    // under the result; null (v1/older server) renders nothing.
    const summary = renderBattleSummary(result.summary);
    if (summary) section.append(summary);
    // Fair knockouts (ADR-0142): who stayed home on a first loss.
    const stayed = (result.stayedHome ?? []).map((id) => {
      const found = state.me?.creatures.find((creature) => creature.id === id);
      return found ? creatureDisplayName(found) : "One of your creatures";
    });
    const stayedLine = stayedHomeLine(stayed);
    if (stayedLine) {
      section.append(el("p", { text: stayedLine, className: "notice", data: { stayedHome: "" } }));
    }
    section.append(
      actionButton("Continue", { action: "battle-done" }, () => {
        state.battle = null;
        render();
      }),
    );
  } else {
    section.append(
      actionButton("Skip", { action: "battle-skip" }, () => {
        skipReplay?.();
      }),
    );
  }
  root.append(section);
}

// Time of day and weather in the site's biome (ADR-0034).
export function renderSky(biomeId: SiteInfo["biome"]): HTMLElement {
  const sky = skyView(biomeId, Date.now(), state.pulse);
  const row = el("div", { className: "sky", data: { sky: sky.phase } });
  const phase = el("p", { className: "with-art", data: { phase: sky.phase } });
  phase.append(pixelArt(sky.phaseIcon, "icon", 2), el("span", { text: sky.title }));
  row.append(phase);
  row.append(el("p", { text: sky.nextNote, className: "sky-next" }));
  if (sky.weather) {
    const weather = el("p", {
      className: sky.weather.signature ? "with-art weather signature" : "with-art weather",
      data: { weather: sky.weather.id },
    });
    weather.append(pixelArt(sky.weather.icon, "icon", 2), el("span", { text: sky.weather.name }));
    row.append(weather);
    if (sky.weather.description) {
      row.append(el("p", { text: sky.weather.description, className: "sky-next" }));
    }
  }
  if (state.site && state.bustleSites) {
    const view = bustleForSite({
      domain: state.site.domain,
      biome: biomeId,
      regions: state.bustleRegions,
      sites: state.bustleSites,
      nowMs: Date.now(),
    });
    row.append(
      el("p", {
        text: bustleText(view),
        className: "sky-next",
        data: { bustle: String(Math.round(view.value * 100)) },
      }),
    );
  }
  return row;
}

/** Build a crafted ward on this den (ADR-0577). The server decides. */
function buildDenUpgrade(recipeId: string, name: string, level: number): void {
  const site = state.site;
  if (!site) return;
  void withBusy(async () => {
    const result = await api.craft(recipeId, site.domain, wildHint(site));
    if (state.me?.profile) {
      state.me.profile.materials = Object.fromEntries(
        result.inventory.map((item) => [item.material, item.count]),
      );
    }
    state.notice = `${name} built — level ${level} den upgrade standing for three days.`;
    void refreshMe().catch(() => undefined);
  });
}

/** Den upgrade levels for a den your tribe holds (ADR-0577). */
function renderDenUpgrades(owner: TribeId | null): HTMLElement | null {
  const myTribe = state.me?.profile?.tribeId ?? null;
  if (!owner || !myTribe || owner !== myTribe) return null;
  const box = el("div", { className: "den-upgrades", data: { denUpgrades: "" } });
  box.append(el("h3", { text: "Den upgrades" }));
  box.append(
    el("p", {
      text: "Craft a ward to raise this den's guard strength for three days. Stronger dens pay their guards more each day. One ward stands at a time.",
      className: "tend-note",
    }),
  );
  for (const row of denUpgradeRows(state.me?.profile?.materials)) {
    const line = el("div", {
      className: "den-upgrade-row",
      data: { denUpgrade: String(row.level) },
    });
    const text = el("div", { className: "den-upgrade-body" });
    text.append(
      el("p", {
        text: `Level ${row.level} · ${row.name} · +${row.strength} guard strength`,
        className: "forage-title",
      }),
    );
    text.append(
      el("p", {
        text: row.missingText ?? `Costs ${row.costText}.`,
        className: "tend-note",
        data: { denUpgradeCost: String(row.level) },
      }),
    );
    line.append(text);
    line.append(
      actionButton(
        `Build level ${row.level}`,
        { action: "den-upgrade", recipe: row.recipeId },
        () => buildDenUpgrade(row.recipeId, row.name, row.level),
        !row.canCraft,
      ),
    );
    box.append(line);
  }
  return box;
}

/** What this den pays each of its guards' owners a day (ADR-0155). */
function denYieldLine(
  biome: SiteInfo["biome"],
  strength: number,
  owner: TribeId | null,
): HTMLElement {
  const tier = denTierAt(strength);
  const pay = DEN_YIELD[tier];
  const material = DEN_BIOME_MATERIAL[biome];
  const line = el("div", { className: "yield-row", data: { denYield: String(tier) } });
  const shells = el("span", { className: "with-art" });
  shells.append(iconCanvas(SHELL_ICON, 1, "shell"), `${pay.shells}`);
  const mat = el("span", { className: "with-art" });
  const art = materialArt(material);
  if (art) mat.append(pixelArt(art, "icon", 1));
  mat.append(`${pay.material} ${materialName(material)}`);
  const mine = owner !== null && owner === (state.me?.profile?.tribeId ?? null);
  line.append(
    el("span", { text: mine || owner === null ? "Guards earn a day:" : "Pays its guards a day:" }),
    shells,
    mat,
  );
  return line;
}

/** Free daily forage on this site (ADR-0145): one material, once per site a day. */
function forage(): void {
  const site = state.site;
  if (!site) return;
  void withBusy(async () => {
    try {
      const result = await api.forage(site.domain, wildHint(site));
      await learnDenKey(site, result.denKey, result.biome);
      state.forage = {
        siteKey: state.siteKey,
        text: `You found ${result.name}! You have ${result.count} now. ${result.foragesToday}/${result.dailyCap} forages today.`,
        material: result.material,
      };
      if (state.me?.profile) {
        state.me.profile.materials = {
          ...(state.me.profile.materials ?? {}),
          [result.material]: result.count,
        };
      }
      void loadQuests();
    } catch (error) {
      if (error instanceof ApiError && error.code === "already_foraged") {
        state.forage = {
          siteKey: state.siteKey,
          text: "You already foraged here today. Come back tomorrow, or forage another site.",
          material: null,
        };
        return;
      }
      if (error instanceof ApiError && error.code === "forage_cap") {
        state.forage = {
          siteKey: state.siteKey,
          text: "Your bag is full for today. Forage again tomorrow.",
          material: null,
        };
        return;
      }
      throw error;
    }
  });
}

function renderForage(): HTMLElement | null {
  const site = state.site;
  if (!site) return null;
  const box = el("div", { className: "forage-row", data: { forage: site.biome } });
  const done = state.forage && state.forage.siteKey === state.siteKey ? state.forage : null;
  const options = biomeForageMaterials(site.biome);
  const icons = el("span", { className: "forage-icons" });
  for (const material of options) {
    const art = materialArt(material.id);
    if (art) icons.append(pixelArt(art, "icon", done?.material === material.id ? 2 : 1));
  }
  const text = el("div", { className: "forage-body" });
  text.append(el("p", { text: "Forage", className: "forage-title" }));
  text.append(
    el("p", {
      text: done
        ? done.text
        : `Free, once a day here. You might find ${options.map((m) => m.name).join(" or ")}.`,
      className: done?.material ? "notice forage-burst" : "tend-note",
      data: { forageText: done ? "done" : "ready" },
    }),
  );
  box.append(icons, text);
  if (!done) {
    box.append(actionButton("Forage", { action: "forage" }, forage));
  }
  return box;
}

/** The all-KO resting card, shown on Here (moved from the Team tab, ADR-0566). */
export function renderResting(creatures: Creature[], now: number): HTMLElement {
  const card = el("div", { className: "resting-card", data: { empty: "all-ko" } });
  card.append(el("h2", { text: "Your team is resting" }));
  const rows = restingCreatures(creatures, now, creatureDisplayName);
  const soonest = rows[0];
  card.append(
    el("p", {
      text: soonest
        ? `${soonest.name} is back in ${formatWait(soonest.koRemainingMs)}. Knocked-out creatures always recover.`
        : "Knocked-out creatures always recover.",
    }),
  );
  card.append(el("h3", { text: "While they rest" }));
  const list = el("ul", { className: "rest-list", data: { whileTheyRest: "" } });
  for (const item of WHILE_THEY_REST) {
    list.append(el("li", { text: item.text, data: { restItem: item.id } }));
  }
  card.append(list);
  const team = el("ul", { className: "rest-team" });
  for (const row of rows) {
    team.append(
      el("li", {
        text: `${row.name} · back in ${formatWait(row.koRemainingMs)}${row.tend.canTend ? " · can be tended now" : ""}`,
        data: { koCountdown: row.id },
      }),
    );
  }
  card.append(team);
  return card;
}

/** The Here tab: this site's card, its wild creature and its forage. */
export function renderHereTab(section: HTMLElement, energy: number): void {
  const creatures = state.me?.creatures ?? [];
  if (state.firstCatch) {
    const celebration = el("p", {
      className: "notice with-art first-catch",
      data: { firstCatch: "" },
    });
    celebration.append(
      creatureArt(state.firstCatch, 2),
      el("span", {
        text: firstCatchLine(creatureDisplayName(state.firstCatch)),
      }),
    );
    section.append(celebration);
  }
  const now = Date.now();
  if (allKnockedOut(creatures, now)) {
    section.append(renderResting(creatures, now));
  }
  const card = renderSiteCard(energy);
  const forageRow = renderForage();
  if (forageRow) card.append(forageRow);
  section.append(card);
  const encounter = renderEncounter(energy);
  if (encounter) section.append(encounter);
}

/** Den matchup hints (ADR-0171): the guards' types and what to bring. */
function renderMatchup(scout: ScoutResult): HTMLElement {
  const matchup = buildDenMatchup(scout.guards.map((guard) => ({ speciesId: guard.speciesId })));
  const box = el("div", {
    className: "matchup-row",
    data: { matchup: matchup.bring?.id ?? "none" },
  });
  // The per-guard rows below carry each guard's chips, so the aggregate
  // chip row only shows when no guards are listed (it would repeat them).
  if (matchup.defenderTypes.length > 0 && matchup.defenders.length === 0) {
    box.append(renderTypeChips(typeChipViews(matchup.defenderTypes.map((type) => type.id))));
  }
  if (matchup.defenders.length > 0) {
    const defenders = el("ul", { className: "matchup-defenders", data: { matchupDefenders: "" } });
    for (const defender of matchup.defenders) {
      const row = el("li", { className: "matchup-defender" });
      row.append(el("span", { text: defender.name, className: "matchup-defender-name" }));
      // Always a chips cell (empty when typeless) so the shared grid
      // keeps every name and chip column lined up.
      row.append(
        defender.types.length > 0
          ? renderTypeChips(typeChipViews(defender.types.map((type) => type.id)))
          : el("span"),
      );
      defenders.append(row);
    }
    box.append(defenders);
  }
  const also = matchup.alsoGood.map((type) => type.name);
  box.append(
    el("p", {
      text: matchupLineWithAlso(matchup.line, also),
      data: { matchupLine: "" },
    }),
  );
  if (matchup.note) {
    box.append(el("p", { text: matchup.note, className: "tend-note", data: { matchupNote: "" } }));
  }
  return box;
}
