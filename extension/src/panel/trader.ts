// The Trader: spend Shells on held items, training, egg warmth, a new name or a title.
import { speciesName } from "@wildweb/shared";
import type { TradeRequest, TraderGoodView } from "../api";
import { newRequestId } from "../battle-replay";
import { creatureDisplayName } from "../creature-art";
import {
  canAfford,
  tradeNotice,
  traderIntro,
  traderPriceText,
  traderPurseLine,
  traderSections,
} from "../trader";
import {
  actionButton,
  api,
  el,
  loadInventory,
  loadTrader,
  refreshMe,
  state,
  withBusy,
} from "./core";

/** The Trader's plain-text card (ADR-0151): the Shells sink for items, training, eggs, rename and titles. */
export function renderTrader(): HTMLElement | null {
  const trader = state.trader;
  if (!trader) {
    return null;
  }
  const card = el("div", { className: "site-card", data: { trader: "" } });
  card.append(el("h2", { text: "Trader" }));
  card.append(el("p", { text: traderPurseLine(trader.shells), data: { traderPurse: "" } }));
  card.append(
    el("p", { text: traderIntro(trader), className: "tend-note", data: { traderIntro: "" } }),
  );
  const creatures = state.me?.creatures ?? [];
  const eggs = state.me?.eggs ?? [];
  for (const section of traderSections(trader)) {
    card.append(el("h3", { text: section.label, data: { traderGroup: section.group } }));
    const list = el("ul", { className: "rest-list" });
    for (const good of section.rows) {
      const row = el("li", { data: { tradeGood: good.sku } });
      row.append(el("span", { text: `${good.name} — ${traderPriceText(good, trader.atBazaar)}` }));
      row.append(el("p", { text: good.description, className: "tend-note" }));
      let hasTarget = true;
      if (good.kind === "tonic") {
        if (creatures.length === 0) {
          hasTarget = false;
          row.append(
            el("p", {
              text: "No creatures yet. Hatch your starter first.",
              className: "tend-note",
            }),
          );
        } else {
          const select = document.createElement("select");
          select.setAttribute("aria-label", `Creature for ${good.name}`);
          for (const creature of creatures) {
            const option = document.createElement("option");
            option.value = creature.id;
            option.textContent = `${creatureDisplayName(creature)} (${creature.tpUnspent ?? 0} points waiting)`;
            select.append(option);
          }
          row.append(select);
        }
      } else if (good.kind === "warmth") {
        if (eggs.length === 0) {
          hasTarget = false;
          row.append(
            el("p", {
              text: "No eggs waiting. Find eggs by scouting dens, quests, Blight Hearts, clan goals or breeding.",
              className: "tend-note",
            }),
          );
        } else {
          const select = document.createElement("select");
          select.setAttribute("aria-label", `Egg for ${good.name}`);
          for (const egg of eggs) {
            const option = document.createElement("option");
            option.value = egg.id;
            option.textContent = `${speciesName(egg.speciesId)} egg (hatches ${new Date(egg.hatchAt).toLocaleString()})`;
            select.append(option);
          }
          row.append(select);
        }
      } else if (good.kind === "rename") {
        const input = document.createElement("input");
        input.type = "text";
        input.value = state.me?.profile?.displayName ?? "";
        input.maxLength = trader.renameMaxLength;
        input.setAttribute("aria-label", "New trainer name");
        input.dataset.traderName = "";
        input.disabled = state.busy;
        row.append(input);
      }
      if (good.kind === "title" && state.me?.profile?.title === good.title) {
        row.append(el("span", { text: "Current title", className: "tend-note" }));
      } else if (hasTarget) {
        row.append(
          actionButton("Buy", { action: "trade-buy", sku: good.sku }, () =>
            buyFromTrader(good, row),
          ),
        );
      }
      if (!canAfford(trader.shells, good.price)) {
        row.append(
          el("p", {
            text: "Earn Shells by completing quests.",
            className: "tend-note",
            data: { traderShort: "" },
          }),
        );
      }
      list.append(row);
    }
    card.append(list);
  }
  return card;
}

export function buyFromTrader(good: TraderGoodView, row: HTMLElement): void {
  const trader = state.trader;
  const request: TradeRequest = { sku: good.sku, requestId: newRequestId() };
  if (state.denKey) {
    request.at = state.denKey;
  }
  if (good.kind === "tonic") {
    const select = row.querySelector("select");
    if (!select?.value) {
      return;
    }
    request.creatureId = select.value;
  } else if (good.kind === "warmth") {
    const select = row.querySelector("select");
    if (!select?.value) {
      return;
    }
    request.eggId = select.value;
  } else if (good.kind === "rename") {
    request.name = row.querySelector("input")?.value ?? "";
  }
  void withBusy(async () => {
    const result = await api.trade(request);
    state.notice = tradeNotice(result, good, trader?.warmthHours ?? 6);
    if (state.me?.profile) {
      state.me.profile.shells = result.shells;
      if (result.displayName) {
        state.me.profile.displayName = result.displayName;
      }
      if (result.title) {
        state.me.profile.title = result.title;
      }
    }
    await refreshMe();
    await loadTrader();
    if (good.kind === "item") {
      await loadInventory();
    }
  });
}
