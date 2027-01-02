// Team tab: your creatures, their training, items, orders, tending and breeding.
import {
  BLIGHT,
  DEN_YIELD,
  ENCOUNTER,
  formatKoRemaining,
  isMaterialId,
  materialName,
  parseNickname,
  type Stat7Key,
  TEND,
} from "@wildweb/shared";
import { type BreedResult, type Creature, isDefiniteRefusal } from "../api";
import { materialArt, pixelArt } from "../art";
import { availabilityOf, newRequestId } from "../battle-replay";
import { nicknameRowState, renderBondRow } from "../bond-view";
import {
  BREED_PICK_SIZE,
  breedNotice,
  breedPickText,
  breedReady,
  canBreedCreature,
  toggleBreedPick,
} from "../breeding";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "../creature-art";
import { eggPalette } from "../eggs";
import { dexRows, dexSummary } from "../encounter";
import {
  evolutionCardModel,
  evolutionErrorLine,
  evolutionSignatureName,
  evolutionTitle,
  renderEvolutionCard,
} from "../evolution-view";
import { GIFT_HINT, giftCount, giftNotice } from "../gifting";
import { inventorySummary, ownedItemLines } from "../inventory";
import { itemIcon } from "../item-icons";
import {
  creatureItem,
  creatureLoadout,
  formatItemInput,
  formatItemText,
  formatLoadoutInput,
  formatLoadoutText,
  itemCatalogueLines,
  parseItemText,
  parseLoadoutText,
  techniqueCatalogueLines,
} from "../loadout";
import {
  creatureOrderSlots,
  creatureOrders,
  formatOrdersInput,
  formatOrdersText,
  matchingOrderPreset,
  orderPresets,
  ordersCatalogueLines,
  parseOrdersText,
  presetOrdersForCreature,
  suggestedOrdersForCreature,
} from "../orders";
import { blightTraitText, formatWait, restingCreatures } from "../panel-state";
import {
  BLIGHT_ICON,
  barSegments,
  CLEANSED_ICON,
  carePips,
  EGG_ICON,
  iconCanvas,
  SHELL_ICON,
} from "../pixel-icons";
import { writeRoster } from "../roster";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { trainSpotModel } from "../train-spot";
import { creatureTypeChips, renderTypeChips } from "../type-chips";
import {
  actionButton,
  api,
  el,
  loadQuests,
  localStore,
  openTrader,
  refreshMe,
  render,
  state,
  syncKoWatch,
  withBusy,
} from "./core";
import { BAG_ICON } from "./icons";
export function openBreedPicker(): void {
  state.breedPick = { selected: [], requestId: null };
  state.message = null;
  render();
}

export function closeBreedPicker(): void {
  state.breedPick = null;
  render();
}

export function toggleBreedCreature(id: string): void {
  if (!state.breedPick) {
    return;
  }
  // A changed pick is a new attempt, so it gets a new request id.
  state.breedPick = { selected: toggleBreedPick(state.breedPick.selected, id), requestId: null };
  render();
}

export function startBreed(): void {
  const pick = state.breedPick;
  if (!pick || !breedReady(pick.selected)) {
    return;
  }
  const [parentA, parentB] = pick.selected as [string, string];
  const requestId = pick.requestId ?? newRequestId();
  pick.requestId = requestId;
  void withBusy(async () => {
    let result: BreedResult;
    try {
      result = await api.breed(parentA, parentB, requestId);
    } catch (error) {
      // A definite refusal ends this attempt; an ambiguous failure (network,
      // timeout, 5xx) keeps the id so a retry cannot lay a second egg (ADR-0712).
      if (isDefiniteRefusal(error) && state.breedPick) {
        state.breedPick.requestId = null;
      }
      throw error;
    }
    state.breedPick = null;
    state.notice = breedNotice(result);
    await refreshMe().catch(() => undefined);
  });
}

/** Free, once an hour per KO'd creature: 30 minutes off its rest (ADR-0036). */
export function tendCreature(creature: Creature): void {
  void withBusy(async () => {
    const { creature: updated, tendsLeft } = await api.tend(creature.id);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) => (c.id === updated.id ? updated : c)),
      };
    }
    const name = creatureDisplayName(creature);
    const rested = updated.status !== "ko" || !updated.koUntil;
    state.notice = rested
      ? `You tended ${name}. It's rested and ready again!`
      : `You tended ${name}. ${TEND.cutMs / 60_000} minutes off its rest${tendsLeft > 0 ? "" : " (that's the most this rest)"}.`;
    state.tended = creature.id;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
    await syncKoWatch(state.me?.creatures ?? [], Date.now()).catch(() => undefined);
    void loadQuests();
  });
}

export function trainCreature(creature: Creature, stat: Stat7Key): void {
  void withBusy(async () => {
    const { creature: updated } = await api.train(creature.id, stat, 1);
    if (state.me) {
      state.me = {
        ...state.me,
        // Keep read-time fields (KO countdown) the train response does not carry.
        creatures: state.me.creatures.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
      };
    }
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

export function saveLoadout(creature: Creature, text: string): void {
  const parsed = parseLoadoutText(text);
  if (!parsed.ok) {
    state.message = parsed.error;
    render();
    return;
  }
  void withBusy(async () => {
    const { creature: updated } = await api.setLoadout(creature.id, parsed.loadout);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) =>
          c.id === updated.id
            ? { ...c, ...updated, loadout: updated.loadout ?? parsed.loadout }
            : c,
        ),
      };
    }
    state.loadoutEdit = null;
    state.notice = `Loadout saved for ${creatureDisplayName(creature)}.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

export function saveItem(creature: Creature, text: string): void {
  const parsed = parseItemText(text);
  if (!parsed.ok) {
    state.message = parsed.error;
    render();
    return;
  }
  void withBusy(async () => {
    const { creature: updated } = await api.setItem(creature.id, parsed.item);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) =>
          c.id === updated.id
            ? {
                ...c,
                ...updated,
                heldItem: updated.heldItem !== undefined ? updated.heldItem : parsed.item,
              }
            : c,
        ),
      };
    }
    state.itemEdit = null;
    state.notice = `Held item saved for ${creatureDisplayName(creature)}.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

export function saveOrders(creature: Creature, text: string): void {
  const parsed = parseOrdersText(text, creatureOrderSlots(creature));
  if (!parsed.ok) {
    state.message = parsed.error;
    render();
    return;
  }
  void withBusy(async () => {
    const { creature: updated } = await api.setOrders(creature.id, parsed.orders);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) =>
          c.id === updated.id ? { ...c, ...updated, orders: updated.orders ?? parsed.orders } : c,
        ),
      };
    }
    state.notice = `Orders saved for ${creatureDisplayName(creature)}.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

/** Name or rename a Trusted creature; the server decides (ADR-0175, ADR-0560). */
export function saveNickname(creature: Creature, text: string): void {
  const parsed = parseNickname(text);
  if (!parsed.ok) {
    state.message =
      parsed.reason === "too_long"
        ? "That name is too long: 16 characters at most."
        : "That name has characters a name can't carry.";
    render();
    return;
  }
  void withBusy(async () => {
    const { creature: updated } = await api.setNickname(creature.id, parsed.nickname);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
      };
    }
    state.nicknameEdit = null;
    state.notice = parsed.nickname
      ? `Named ${parsed.nickname}.`
      : `${creatureDisplayName(creature)}'s name is cleared.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

/**
 * Evolve down the picked branch (task #33). No biome is sent: the server
 * derives weather/phase from the species' home biome and a biome branch
 * from recent den actions, and may refuse with 409 evolution_unmet whose
 * plain-words line is shown as-is.
 */
export function evolveCreature(creature: Creature, branch: string): void {
  void withBusy(async () => {
    let result: Awaited<ReturnType<typeof api.evolve>>;
    try {
      result = await api.evolve(creature.id, branch);
    } catch (error) {
      const line = evolutionErrorLine(error);
      if (!line) throw error;
      state.evolvePick = null;
      state.message = line;
      await refreshMe().catch(() => undefined);
      return;
    }
    const fromName = evolutionTitle(creature, creatureDisplayName(creature));
    state.evolvePick = null;
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) =>
          c.id === result.creature.id ? { ...c, ...result.creature } : c,
        ),
      };
    }
    state.openCreatures.add(creature.id);
    state.evolveReveal = {
      creature: result.creature,
      fromName,
      branchName: result.branch.name,
      signatureName: evolutionSignatureName(result.branch),
    };
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
    await refreshMe().catch(() => undefined);
  });
}

/** Tend button (or why it is unavailable) for a resting creature. */
export function tendControl(
  creature: Creature,
  tend: ReturnType<typeof restingCreatures>[number]["tend"],
  now: number,
): HTMLElement {
  const box = el("div", { className: "tend-row" });
  const name = creatureDisplayName(creature);
  if (tend.canTend) {
    box.append(
      actionButton(
        `Tend ${name} · −${TEND.cutMs / 60_000} min`,
        { action: "tend", creatureId: creature.id },
        () => tendCreature(creature),
      ),
    );
  } else if (tend.reason === "tend_cooldown") {
    box.append(
      el("span", {
        text: `Tended. Tend again in ${formatWait(tend.nextTendAt - now)}.`,
        className: "tend-note",
        data: { tendState: "cooldown" },
      }),
    );
  } else if (tend.reason === "tend_cap") {
    box.append(
      el("span", {
        text: "Tended as much as it can be this rest. It just needs time now.",
        className: "tend-note",
        data: { tendState: "cap" },
      }),
    );
  }
  return box;
}

/** The whole team is resting: what to do meanwhile (ADR-0036). */
export const BREED_EGG_PALETTE = eggPalette("breed-mystery", true);

/** Parent slots and a mystery egg, so the pick reads as a pairing (ADR-0056). */
export function renderBreedPreview(
  selected: readonly string[],
  creatures: readonly Creature[],
): HTMLElement {
  const strip = el("div", { className: "breed-preview", data: { breedPreview: "" } });
  const slot = (id: string | undefined): HTMLElement => {
    const found = id ? creatures.find((creature) => creature.id === id) : undefined;
    const cell = el("div", {
      className: `breed-slot${found ? " is-filled" : ""}`,
      data: { breedSlot: found ? found.id : "empty" },
    });
    if (found) {
      cell.append(creatureArt(found, 2));
    }
    return cell;
  };
  const egg = el("div", {
    className: `breed-slot breed-egg${breedReady(selected) ? " is-ready" : ""}`,
    data: { breedChild: "" },
  });
  egg.append(iconCanvas({ ...EGG_ICON, palette: BREED_EGG_PALETTE }, 3, "egg"));
  strip.append(
    slot(selected[0]),
    el("span", { className: "breed-sign", text: "×" }),
    slot(selected[1]),
    el("span", { className: "breed-sign", text: "→" }),
    egg,
  );
  return strip;
}

/** Breeding picker as text with a Breed button (ADR-0103). */
export function renderBreeding(): HTMLElement | null {
  const creatures = state.me?.creatures ?? [];
  const pick = state.breedPick;
  if (!pick && creatures.length < 2) {
    return null;
  }
  const card = el("div", { className: "site-card", data: { breeding: "" } });
  card.append(el("h2", { text: "Breeding" }));
  if (!pick) {
    card.append(
      el("p", {
        text: "Two healthy creatures can lay an egg (72 h cooldown each, 2 eggs a day).",
      }),
    );
    card.append(actionButton("Breed…", { action: "breed-open" }, openBreedPicker));
    return card;
  }
  const now = Date.now();
  const names = pick.selected.map((id) => {
    const found = creatures.find((creature) => creature.id === id);
    return found ? creatureDisplayName(found) : id;
  });
  card.append(el("p", { text: breedPickText(names), data: { breedPick: "" } }));
  card.append(renderBreedPreview(pick.selected, creatures));
  const list = el("ul", { className: "rest-list", data: { breedList: "" } });
  for (const creature of creatures) {
    const chosen = pick.selected.includes(creature.id);
    const availability = availabilityOf(creature, now);
    const canBreed = canBreedCreature(creature, now);
    const label = el("label", {
      className: `pick-row${canBreed ? "" : " is-ko"}${chosen ? " is-picked" : ""}`,
      data: { breedCreature: creature.id },
    });
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = chosen;
    box.disabled = state.busy || !canBreed || (!chosen && pick.selected.length >= BREED_PICK_SIZE);
    box.addEventListener("change", () => toggleBreedCreature(creature.id));
    const shownName = creatureDisplayName(creature);
    const text =
      !availability.available && availability.reason === "ko"
        ? `${shownName} · KO ${formatKoRemaining(availability.koRemainingMs)}`
        : shownName;
    label.append(box, el("span", { text }));
    const item = el("li");
    item.append(label);
    list.append(item);
  }
  card.append(list);
  card.append(
    actionButton("Breed", { action: "breed-start" }, startBreed, !breedReady(pick.selected)),
    actionButton("Cancel", { action: "breed-cancel" }, closeBreedPicker),
  );
  return card;
}

export function renderDex(): HTMLElement {
  const details = foldDetails("dex", dexSummary(state.dex), "dex-fold");
  details.dataset.dex = "";
  const rows = dexRows(state.dex);
  if (rows.length === 0) {
    details.append(el("p", { text: "Catch creatures on your travels to fill the dex." }));
    return details;
  }
  const grid = el("ul", { className: "dex-grid" });
  for (const row of rows) {
    const item = el("li", {
      className: `dex-${row.state}`,
      data: { dexEntry: row.speciesId, state: row.state },
    });
    const sprite = creatureArt(row.look, 1);
    if (row.silhouette) {
      sprite.classList.add("silhouette");
    }
    item.append(sprite, el("span", { text: row.label }));
    if (row.types.length > 0) {
      item.append(renderTypeChips(row.types));
    }
    grid.append(item);
  }
  details.append(grid);
  return details;
}

/** Status chip text for a roster row: home, guarding or resting with its time left. */
function statusChip(creature: Creature, now: number): { text: string; kind: string } {
  const availability = availabilityOf(creature, now);
  if (availability.available) return { text: "Home", kind: "home" };
  if (availability.reason === "ko") {
    return { text: `Resting ${formatKoRemaining(availability.koRemainingMs)}`, kind: "resting" };
  }
  return { text: "Guarding", kind: "guarding" };
}

/** The Train spot drawn as a small frame: points waiting, a bar per trained stat, the next step. */
function trainSpotCard(creature: Creature): HTMLElement {
  const model = trainSpotModel(creature);
  const box = el("div", { className: "train-spot", data: { trainSpot: String(model.spent) } });
  const head = el("div", { className: "train-head" });
  head.append(el("span", { text: "Train spot", className: "train-title" }));
  head.append(
    el("span", {
      text: model.unspent > 0 ? `${model.unspent} to spend` : `${model.spent} spent`,
      className: model.unspent > 0 ? "tp-pip is-ready" : "tp-pip",
      data: { tpUnspent: String(model.unspent) },
    }),
  );
  box.append(head);
  const trained = model.rows.filter((row) => row.points > 0);
  if (trained.length > 0) {
    const most = Math.max(...trained.map((row) => row.points));
    const list = el("ul", { className: "train-rows" });
    for (const row of trained) {
      const item = el("li", { data: { trainStat: row.key } });
      item.append(el("span", { text: row.name, className: "train-name" }));
      const bar = el("span", { className: "pixel-bar" });
      const lit = barSegments(row.points, most, 8);
      for (let i = 0; i < 8; i++) bar.append(el("span", { className: i < lit ? "seg on" : "seg" }));
      item.append(bar, el("span", { text: `+${row.points}`, className: "train-points" }));
      list.append(item);
    }
    box.append(list);
  }
  box.append(el("p", { text: model.line, className: "tend-note", data: { trainLine: "" } }));
  box.append(el("p", { text: model.hint, className: "tend-note", data: { trainHint: "" } }));
  return box;
}

/** The full creature detail under an open roster row (was the Home creature card). */
function creatureDetail(
  card: HTMLElement,
  creature: Creature,
  now: number,
  sprite: HTMLElement,
): void {
  const availability = availabilityOf(creature, now);
  const isKo = !availability.available && availability.reason === "ko";
  card.append(renderTypeChips(creatureTypeChips(creature)));
  const statusText = availability.available
    ? "At home, ready for anything"
    : availability.reason === "ko"
      ? `Resting · back in ${formatKoRemaining(availability.koRemainingMs)}`
      : "Guarding a den";
  const restingRow = isKo ? restingCreatures([creature], now, creatureDisplayName)[0] : undefined;
  card.append(
    el("p", {
      text: statusText,
      className: "tend-note",
      data: isKo ? { koCountdown: creature.id } : {},
    }),
  );
  // Bond (ADR-0175, ADR-0560): the bond line and tier pips replace the old
  // Care number, and a Name/Rename row unlocks at Trusted.
  card.append(renderBondRow(creature));
  const nameState = nicknameRowState(creature);
  const nameRow = el("div", {
    className: "pick-row nickname-row",
    data: { nickname: creature.id },
  });
  if (!nameState.allowed) {
    nameRow.append(el("p", { text: nameState.lockedText ?? "", className: "tend-note" }));
  } else if (state.nicknameEdit === creature.id) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = creature.nickname ?? "";
    input.maxLength = 16;
    input.placeholder = "Nickname (blank clears)";
    input.setAttribute("aria-label", "Nickname (blank clears)");
    input.dataset.nicknameInput = creature.id;
    input.disabled = state.busy;
    nameRow.append(
      input,
      actionButton("Save name", { action: "nickname-save", creature: creature.id }, () =>
        saveNickname(creature, input.value),
      ),
      actionButton("Cancel", { action: "nickname-cancel" }, () => {
        state.nicknameEdit = null;
        render();
      }),
    );
  } else {
    nameRow.append(
      actionButton(
        nameState.actionLabel,
        { action: "nickname-edit", creature: creature.id },
        () => {
          state.nicknameEdit = creature.id;
          render();
        },
      ),
    );
  }
  card.append(nameRow);
  // Evolution (task #33): prompt when a path is open, the four branch rows
  // with plain-words conditions, and a one-way confirm for the pick. The
  // preview weather/phase come from the species' home biome; the site biome
  // is advisory only and is never sent to the server.
  card.append(
    renderEvolutionCard(
      evolutionCardModel(creature, {
        pulse: state.pulse,
        advisoryBiome: state.site?.biome ?? null,
        now,
      }),
      {
        creatureName: evolutionTitle(creature, creatureDisplayName(creature)),
        busy: state.busy,
        pickedKey: state.evolvePick?.creatureId === creature.id ? state.evolvePick.branch : null,
        onPick: (branch) => {
          state.evolvePick = { creatureId: creature.id, branch };
          render();
        },
        onConfirm: (branch) => evolveCreature(creature, branch),
        onCancelPick: () => {
          state.evolvePick = null;
          render();
        },
      },
    ),
  );
  const trait = blightTraitText(creature);
  if (trait) {
    const kind = creature.cleansed ? "cleansed" : "blighted";
    sprite.classList.add(kind === "cleansed" ? "is-cleansed" : "is-blight-sick");
    card.classList.add(kind === "cleansed" ? "has-cleansed" : "has-blight");
    const row = el("div", { className: `blight-trait is-${kind}`, data: { blightTrait: kind } });
    row.append(iconCanvas(kind === "cleansed" ? CLEANSED_ICON : BLIGHT_ICON, 2, `trait-${kind}`));
    const body = el("div", { className: "blight-trait-body" });
    body.append(el("p", { text: trait, className: "blight-trait-text" }));
    if (kind === "blighted") {
      const total = BLIGHT.careDays;
      const done = carePips(creature.blightCareDays ?? 0, total);
      const pips = el("div", { className: "care-pips", data: { carePips: String(done) } });
      pips.setAttribute("role", "img");
      pips.setAttribute("aria-label", `${done} of ${total} days of care`);
      for (let i = 0; i < total; i++) {
        pips.append(el("span", { className: i < done ? "pip on" : "pip" }));
      }
      body.append(pips);
    }
    row.append(body);
    card.append(row);
  }
  // Seven stats, genes, temperament and level (ADR-0040), from the shared formula.
  const model = statPanelModel(creature);
  if (model) {
    card.append(
      renderStatPanel(model, {
        onTrain: (stat) => trainCreature(creature, stat),
        busy: state.busy,
      }),
    );
    card.append(trainSpotCard(creature));
  }
  // Battle prep fold (O7, onboarding-v2 §8.1): loadout, held item and orders
  // sit behind one fold so the everyday detail stays short.
  const prep = foldDetails(
    `prep:${creature.id}`,
    "Battle prep: moves, item and orders",
    "battle-prep",
  );
  prep.dataset.battlePrep = creature.id;
  // Plain-text loadout editor (ADR-0113): 1-4 techniques from the launch set.
  const loadoutIds = creatureLoadout(creature);
  const loadoutRow = el("div", { className: "pick-row", data: { loadout: creature.id } });
  loadoutRow.append(
    el("p", { text: `Loadout: ${formatLoadoutText(loadoutIds)}`, className: "tend-note" }),
  );
  if (state.loadoutEdit === creature.id) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = formatLoadoutInput(loadoutIds);
    input.placeholder = "sludge-spit, mudslap, ...";
    input.setAttribute("aria-label", "Loadout techniques (ids or names)");
    input.dataset.loadoutInput = creature.id;
    input.disabled = state.busy;
    loadoutRow.append(
      input,
      actionButton("Save loadout", { action: "loadout-save", creature: creature.id }, () =>
        saveLoadout(creature, input.value),
      ),
      actionButton("Cancel", { action: "loadout-cancel" }, () => {
        state.loadoutEdit = null;
        render();
      }),
    );
    const catalogue = document.createElement("details");
    catalogue.className = "dex";
    const lines = techniqueCatalogueLines();
    catalogue.append(el("summary", { text: `Techniques (${lines.length})` }));
    const list = el("ul", { className: "rest-list" });
    for (const line of lines) {
      list.append(el("li", { text: line }));
    }
    catalogue.append(list);
    loadoutRow.append(catalogue);
  } else {
    loadoutRow.append(
      actionButton("Edit loadout", { action: "loadout-edit", creature: creature.id }, () => {
        state.loadoutEdit = creature.id;
        render();
      }),
    );
  }
  prep.append(loadoutRow);
  // Plain-text held item picker (ADR-0116): one item from data/items.json, blank clears.
  const heldItem = creatureItem(creature);
  const itemRow = el("div", { className: "pick-row", data: { item: creature.id } });
  const heldLine = el("p", {
    text: `Held item: ${formatItemText(heldItem)}`,
    className: "tend-note with-art",
  });
  const heldArt = heldItem ? itemIcon(heldItem) : undefined;
  if (heldArt) heldLine.prepend(iconCanvas(heldArt, 2, "item"));
  itemRow.append(heldLine);
  if (state.itemEdit === creature.id) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = formatItemInput(heldItem);
    input.placeholder = "storm-totem (blank for none)";
    input.setAttribute("aria-label", "Held item (id or name, blank for none)");
    input.dataset.itemInput = creature.id;
    input.disabled = state.busy;
    itemRow.append(
      input,
      actionButton("Save item", { action: "item-save", creature: creature.id }, () =>
        saveItem(creature, input.value),
      ),
      actionButton("Cancel", { action: "item-cancel" }, () => {
        state.itemEdit = null;
        render();
      }),
    );
    const catalogue = document.createElement("details");
    catalogue.className = "dex";
    const lines = state.inventory !== null ? ownedItemLines(state.inventory) : itemCatalogueLines();
    catalogue.append(
      el("summary", {
        text: state.inventory !== null ? `Your items (${lines.length})` : `Items (${lines.length})`,
      }),
    );
    const list = el("ul", { className: "rest-list" });
    for (const line of lines) {
      list.append(el("li", { text: line }));
    }
    catalogue.append(list);
    itemRow.append(catalogue);
    if (state.inventory !== null) {
      itemRow.append(
        el("p", {
          text: inventorySummary(state.inventory),
          className: "tend-note",
          data: { inventory: "" },
        }),
      );
    }
  } else {
    itemRow.append(
      actionButton("Edit item", { action: "item-edit", creature: creature.id }, () => {
        state.itemEdit = creature.id;
        render();
      }),
    );
  }
  prep.append(itemRow);
  // Orders (ADR-0117), presets first (O7): one tap picks a named plan and
  // saves it through the same route; writing rules by hand sits under
  // Advanced, so a new player never meets the text format first.
  const orders = creatureOrders(creature);
  const currentPresetId = matchingOrderPreset(creature);
  const currentPreset = orderPresets().find((preset) => preset.id === currentPresetId);
  const ordersRow = el("div", {
    className: "orders-row",
    data: { orders: creature.id, ordersPreset: currentPresetId ?? "custom" },
  });
  ordersRow.append(
    el("p", {
      text: currentPreset
        ? `Orders: ${currentPreset.name} plan · ${formatOrdersText(orders)}`
        : `Orders: custom plan · ${formatOrdersText(orders)}`,
      className: "tend-note",
    }),
  );
  const presetRow = el("div", { className: "preset-row" });
  for (const preset of orderPresets()) {
    const button = actionButton(
      preset.name,
      { action: "orders-preset", preset: preset.id, creature: creature.id },
      () => saveOrders(creature, formatOrdersInput(presetOrdersForCreature(creature, preset.id))),
    );
    if (preset.id === currentPresetId) {
      button.classList.add("is-current");
      button.setAttribute("aria-pressed", "true");
    }
    presetRow.append(button);
  }
  presetRow.append(
    actionButton("Suggest orders", { action: "orders-suggest", creature: creature.id }, () =>
      saveOrders(creature, formatOrdersInput(suggestedOrdersForCreature(creature))),
    ),
  );
  ordersRow.append(presetRow);
  ordersRow.append(
    el("p", {
      text: currentPreset
        ? currentPreset.description
        : "Pick a plan above, or write your own rules under Advanced.",
      className: "tend-note",
      data: { ordersPlan: currentPresetId ?? "custom" },
    }),
  );
  const advanced = foldDetails(
    `orders-advanced:${creature.id}`,
    "Advanced: write your own rules",
    "orders-advanced",
  );
  advanced.dataset.ordersAdvanced = creature.id;
  const input = document.createElement("textarea");
  input.value = formatOrdersInput(orders);
  input.rows = 8;
  input.setAttribute("aria-label", "Battle orders, written by hand");
  input.dataset.ordersInput = creature.id;
  input.disabled = state.busy;
  advanced.append(input);
  advanced.append(
    actionButton("Save orders", { action: "orders-save", creature: creature.id }, () =>
      saveOrders(creature, input.value),
    ),
  );
  const catalogue = document.createElement("details");
  catalogue.className = "dex";
  const lines = ordersCatalogueLines();
  catalogue.append(el("summary", { text: `Order conditions and targets (${lines.length})` }));
  const list = el("ul", { className: "rest-list" });
  for (const line of lines) {
    list.append(el("li", { text: line }));
  }
  catalogue.append(list);
  advanced.append(catalogue);
  ordersRow.append(advanced);
  prep.append(ordersRow);
  card.append(prep);
  if (restingRow) {
    card.append(tendControl(creature, restingRow.tend, now));
  }
}

function toggleCreature(id: string): void {
  if (state.openCreatures.has(id)) state.openCreatures.delete(id);
  else state.openCreatures.add(id);
  render();
}

/** One roster row: sprite, name, level, status, held item and points; tap for the detail. */
export function renderCreatureRow(creature: Creature, now: number): HTMLElement {
  const availability = availabilityOf(creature, now);
  const isKo = !availability.available && availability.reason === "ko";
  const open = state.openCreatures.has(creature.id);
  const card = el("div", {
    className: `creature-card roster-row${isKo ? " is-resting" : ""}${open ? " is-open" : ""}`,
    data: { creature: creature.id },
  });
  const head = document.createElement("button");
  head.type = "button";
  head.className = "roster-head";
  head.dataset.creatureToggle = creature.id;
  head.setAttribute("aria-expanded", String(open));
  const sprite = creatureArt(creature, 1);
  if (isKo) sprite.classList.add("is-ko");
  if (blightTraitText(creature)) {
    const cleansed = Boolean(creature.cleansed);
    sprite.classList.add(cleansed ? "is-cleansed" : "is-blight-sick");
    card.classList.add(cleansed ? "has-cleansed" : "has-blight");
  }
  if (state.tended === creature.id) sprite.classList.add("tend-pulse");
  const name = el("span", { className: "roster-name" });
  name.append(el("strong", { text: evolutionTitle(creature, creatureDisplayName(creature)) }));
  const badges = variantBadgeElement(creature);
  if (badges) name.append(" ", badges);
  const meta = el("span", { className: "roster-meta" });
  const level = statPanelModel(creature)?.level;
  if (level !== undefined)
    meta.append(el("span", { text: `Lv ${level}`, className: "roster-level" }));
  const chip = statusChip(creature, now);
  meta.append(
    el("span", {
      text: chip.text,
      className: `status-chip is-${chip.kind}`,
      data: isKo ? { koCountdown: creature.id } : {},
    }),
  );
  const held = creatureItem(creature);
  const heldArt = held ? itemIcon(held) : undefined;
  if (heldArt) {
    const icon = iconCanvas(heldArt, 1, "item");
    icon.title = formatItemText(held);
    meta.append(icon);
  }
  if ((creature.tpUnspent ?? 0) > 0) {
    const points = creature.tpUnspent ?? 0;
    meta.append(
      el("span", {
        text: `+${points} pt${points === 1 ? "" : "s"}`,
        className: "tp-pip is-ready",
        data: { tpUnspent: String(points) },
      }),
    );
  }
  name.append(meta);
  head.append(sprite, name, el("span", { text: open ? "−" : "+", className: "roster-caret" }));
  head.addEventListener("click", () => toggleCreature(creature.id));
  card.append(head);
  if (open) {
    const detail = el("div", { className: "roster-detail" });
    creatureDetail(detail, creature, now, sprite);
    card.append(detail);
  } else if (isKo) {
    const row = restingCreatures([creature], now, creatureDisplayName)[0];
    if (row?.tend.canTend) card.append(tendControl(creature, row.tend, now));
  }
  return card;
}

/** Clan roster cache for the gift picker, keyed by clan id (ADR-0575). */
let giftRoster: { clanId: string; members: { playerId: string; displayName: string }[] } | null =
  null;

/** Send materials to a clanmate from the bag: one gift a day, up to five. */
function renderGiftForm(allMaterials: [string, number][]): HTMLElement {
  const materials = allMaterials.filter(([id]) => isMaterialId(id));
  const wrap = el("div", { className: "gift-form", data: { giftForm: "" } });
  wrap.append(el("h3", { text: "Gift materials" }));
  const clan = state.me?.clan;
  if (!clan) {
    wrap.append(
      el("p", {
        text: "Join a clan to gift materials to clanmates.",
        className: "tend-note",
        data: { giftNoClan: "" },
      }),
    );
    return wrap;
  }
  if (materials.length === 0) {
    wrap.append(el("p", { text: GIFT_HINT, className: "tend-note" }));
    return wrap;
  }
  wrap.append(el("p", { text: GIFT_HINT, className: "tend-note" }));
  const mateSelect = document.createElement("select");
  mateSelect.setAttribute("aria-label", "Clanmate to gift");
  mateSelect.dataset.giftMate = "";
  const loading = document.createElement("option");
  loading.textContent = "Loading clanmates…";
  mateSelect.append(loading);
  const materialSelect = document.createElement("select");
  materialSelect.setAttribute("aria-label", "Material to gift");
  materialSelect.dataset.giftMaterial = "";
  for (const [id, count] of materials) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = `${materialName(id)} ×${count}`;
    materialSelect.append(option);
  }
  const countInput = document.createElement("input");
  countInput.type = "number";
  countInput.min = "1";
  countInput.max = "5";
  countInput.value = "1";
  countInput.setAttribute("aria-label", "How many to gift");
  countInput.dataset.giftCount = "";
  const fillMates = (members: { playerId: string; displayName: string }[]) => {
    mateSelect.replaceChildren();
    const mates = members.filter((m) => m.playerId !== state.me?.userId);
    if (mates.length === 0) {
      const option = document.createElement("option");
      option.textContent = "No clanmates yet";
      mateSelect.append(option);
      mateSelect.disabled = true;
      return;
    }
    for (const mate of mates) {
      const option = document.createElement("option");
      option.value = mate.playerId;
      option.textContent = mate.displayName;
      mateSelect.append(option);
    }
  };
  if (giftRoster?.clanId === clan.id) {
    fillMates(giftRoster.members);
  } else {
    void api
      .getClanRoster(clan.id)
      .then((roster) => {
        giftRoster = { clanId: clan.id, members: roster.members };
        if (mateSelect.isConnected) fillMates(roster.members);
      })
      .catch(() => {
        if (mateSelect.isConnected) {
          mateSelect.replaceChildren();
          const option = document.createElement("option");
          option.textContent = "Clanmates did not load";
          mateSelect.append(option);
          mateSelect.disabled = true;
        }
      });
  }
  const send = actionButton("Send gift", { action: "send-gift" }, () => {
    const recipientId = mateSelect.value;
    const material = materialSelect.value;
    const held = materials.find(([id]) => id === material)?.[1] ?? 0;
    const count = giftCount(Number(countInput.value), held);
    const mateName = mateSelect.selectedOptions[0]?.textContent ?? "your clanmate";
    if (!recipientId || held < 1) return;
    void withBusy(async () => {
      const result = await api.giftMaterial(recipientId, material, count);
      state.notice = giftNotice(mateName, result.name, result.count);
      await refreshMe().catch(() => undefined);
    });
  });
  const labelled = (text: string, field: HTMLElement): HTMLElement => {
    const label = el("label", { className: "gift-field" });
    label.append(el("span", { text, className: "gift-field-label" }), field);
    return label;
  };
  wrap.append(
    labelled("Clanmate", mateSelect),
    labelled("Material", materialSelect),
    labelled("How many", countInput),
    send,
  );
  return wrap;
}

/** Materials, owned items and Shells in one bag, with the Trader one tap away. */
export function renderBag(): HTMLElement {
  const profile = state.me?.profile;
  const card = el("div", { className: "site-card bag-card", data: { bag: "" } });
  const head = el("h2", { className: "with-art" });
  head.append(iconCanvas(BAG_ICON, 2, "bag"), "Bag");
  card.append(head);
  const purse = el("div", { className: "purse-row" });
  const shells = el("span", {
    className: "with-art purse",
    data: { bagShells: String(profile?.shells ?? 0) },
  });
  shells.append(iconCanvas(SHELL_ICON, 2, "shell"), `${profile?.shells ?? 0} Shells`);
  purse.append(shells, actionButton("Trader", { action: "open-trader" }, openTrader));
  card.append(purse);
  const materials = Object.entries(profile?.materials ?? {})
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => materialName(a).localeCompare(materialName(b)));
  card.append(el("h3", { text: "Materials" }));
  if (materials.length === 0) {
    card.append(
      el("p", {
        text: "No materials yet. Forage on any site from the Here tab, or guard a den: dens pay their biome's material every day.",
        className: "tend-note",
        data: { bagEmpty: "materials" },
      }),
    );
  } else {
    const grid = el("ul", {
      className: "bag-grid",
      data: { bagMaterials: String(materials.length) },
    });
    for (const [id, count] of materials) {
      const item = el("li", { className: "bag-slot", data: { material: id } });
      const art = materialArt(id);
      if (art) item.append(pixelArt(art, "icon", 2));
      else item.append(iconCanvas(BLIGHT_ICON, 2, "material"));
      item.append(el("span", { text: materialName(id), className: "bag-name" }));
      item.append(el("span", { text: `×${count}`, className: "bag-count" }));
      grid.append(item);
    }
    card.append(grid);
  }
  card.append(renderGiftForm(materials));
  const dens = state.me?.guardedDens ?? [];
  if (dens.length > 0) {
    let shellsADay = 0;
    for (const den of dens) shellsADay += DEN_YIELD[den.tier]?.shells ?? 0;
    card.append(
      el("p", {
        text: `Your ${dens.length} guarded den${dens.length === 1 ? "" : "s"} pay about ${shellsADay} Shells and materials each day.`,
        className: "tend-note",
        data: { denIncome: String(shellsADay) },
      }),
    );
  }
  card.append(el("h3", { text: "Held items" }));
  const items = (state.inventory ?? []).filter((item) => item.quantity > 0);
  if (state.inventory === null) {
    card.append(el("p", { text: "Loading your items…", className: "tend-note" }));
  } else if (items.length === 0) {
    card.append(
      el("p", {
        text: "No held items yet. Buy one at the Trader, then give it to a creature from its detail.",
        className: "tend-note",
        data: { bagEmpty: "items" },
      }),
    );
  } else {
    const grid = el("ul", { className: "bag-grid", data: { bagItems: String(items.length) } });
    for (const item of items) {
      const slot = el("li", { className: "bag-slot", data: { ownedItem: item.id } });
      const art = itemIcon(item.id);
      if (art) slot.append(iconCanvas(art, 2, "item"));
      slot.append(el("span", { text: item.name, className: "bag-name" }));
      slot.append(el("span", { text: `×${item.quantity}`, className: "bag-count" }));
      grid.append(slot);
    }
    card.append(grid);
  }
  return card;
}

/** The Team tab: roster, bag, breeding and the dex. */
export function renderTeamTab(section: HTMLElement): void {
  const creatures = state.me?.creatures ?? [];
  const now = Date.now();
  const roster = el("div", {
    className: "site-card roster-card",
    data: { roster: String(creatures.length) },
  });
  const head = el("div", { className: "card-head" });
  head.append(el("h2", { text: "Your team" }));
  head.append(
    el("span", { text: `${creatures.length}/${ENCOUNTER.rosterCap}`, className: "tend-note" }),
  );
  roster.append(head);
  const partner = creatures[0];
  if (partner && !state.openFolds.has("team-opened")) {
    // The partner starts open so a new player sees what a creature can do.
    state.openFolds.add("team-opened");
    state.openCreatures.add(partner.id);
  }
  if (creatures.length === 0) {
    roster.append(
      el("p", { text: "No creatures yet. Hatch your starter to begin.", data: { empty: "team" } }),
    );
  } else {
    roster.append(
      el("p", {
        text: "Tap a creature to train it or set its battle prep.",
        className: "tend-note",
      }),
    );
    for (const creature of creatures) roster.append(renderCreatureRow(creature, now));
  }
  section.append(roster);
  section.append(renderBag());
  const breeding = renderBreeding();
  if (breeding) section.append(breeding);
  section.append(renderDex());
}

/** A fold whose open state survives the panel's redraws. */
export function foldDetails(key: string, summary: string, className = ""): HTMLDetailsElement {
  const fold = document.createElement("details");
  fold.className = `dex fold ${className}`.trim();
  fold.dataset.fold = key;
  fold.open = state.openFolds.has(key);
  fold.append(el("summary", { text: summary }));
  fold.addEventListener("toggle", () => {
    if (fold.open) state.openFolds.add(key);
    else state.openFolds.delete(key);
  });
  return fold;
}
