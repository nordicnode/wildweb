// Team tab: your creatures, their training, items, orders, tending and breeding.
import { formatKoRemaining, type Stat7Key, TEND } from "@wildweb/shared";
import { ApiError, type BreedResult, type Creature } from "../api";
import { availabilityOf, newRequestId } from "../battle-replay";
import {
  BREED_PICK_SIZE,
  breedNotice,
  breedPickText,
  breedReady,
  canBreedCreature,
  toggleBreedPick,
} from "../breeding";
import { creatureArt, creatureDisplayName } from "../creature-art";
import { eggPalette } from "../eggs";
import { dexRows, dexSummary } from "../encounter";
import { parseItemText, parseLoadoutText } from "../loadout";
import { creatureOrderSlots, parseOrdersText } from "../orders";
import { formatWait, restingCreatures, WHILE_THEY_REST } from "../panel-state";
import { EGG_ICON, iconCanvas } from "../pixel-icons";
import { writeRoster } from "../roster";
import { renderTypeChips } from "../type-chips";
import {
  actionButton,
  api,
  el,
  loadQuests,
  localStore,
  refreshMe,
  render,
  state,
  syncKoWatch,
  withBusy,
} from "./core";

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
      // A definite refusal ends this attempt; a network error keeps the id so a
      // retry cannot lay a second egg.
      if (error instanceof ApiError && state.breedPick) {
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
    state.ordersEdit = null;
    state.notice = `Orders saved for ${creatureDisplayName(creature)}.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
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
        `Tend ${name} (−${TEND.cutMs / 60_000} min, free)`,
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
  const details = document.createElement("details");
  details.className = "dex";
  details.dataset.dex = "";
  details.append(el("summary", { text: dexSummary(state.dex) }));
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
