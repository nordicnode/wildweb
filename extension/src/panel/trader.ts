// The Trader: spend Shells on held items, training, egg warmth, a new name or a title.
import { speciesName } from "@wildweb/shared";
import { isDefiniteRefusal, type TradeRequest, type TraderGoodView } from "../api";
import { newRequestId } from "../battle-replay";
import { creatureDisplayName } from "../creature-art";
import { eggHatchText } from "../eggs";
import { itemIcon } from "../item-icons";
import { iconCanvas, SHELL_ICON } from "../pixel-icons";
import {
  canAfford,
  nextTradeAttempt,
  type TradeAttempt,
  tradeAttemptKey,
  tradeNotice,
  traderIntro,
  traderPriceText,
  traderPurseLine,
  traderRowState,
  traderSections,
  traderShortLine,
  traderVisibleRows,
  warmthEggs,
} from "../trader";
import {
  actionButton,
  api,
  el,
  loadInventory,
  loadTrader,
  refreshMe,
  render,
  state,
  withBusy,
} from "./core";

/** Groups the player opened with "Show all"; kept across redraws. */
const expandedGroups = new Set<string>();

/**
 * The last Trader purchase whose answer may have been lost (ADR-0712). Kept
 * across redraws so pressing Buy again after a network/5xx failure retries
 * with the same requestId and the server replays it instead of charging
 * Shells twice; cleared on success or a definite refusal.
 */
let pendingTrade: TradeAttempt | null = null;

/** The Trader's plain-text card (ADR-0151): the Shells sink for items, training, eggs, rename and titles. */
export function renderTrader(): HTMLElement | null {
  const trader = state.trader;
  if (!trader) {
    return null;
  }
  const card = el("div", { className: "site-card trader-card", data: { trader: "" } });
  card.append(el("h2", { text: "Trader" }));
  const purse = el("p", { className: "with-art purse", data: { traderPurse: "" } });
  purse.append(iconCanvas(SHELL_ICON, 2, "shell"), traderPurseLine(trader.shells));
  card.append(purse);
  card.append(
    el("p", { text: traderIntro(trader), className: "tend-note", data: { traderIntro: "" } }),
  );
  // The earn-more hint once at the top, not repeated on every short item.
  if (trader.goods.some((good) => !canAfford(trader.shells, good.price))) {
    card.append(
      el("p", {
        text: "Earn Shells by completing quests.",
        className: "tend-note",
        data: { traderShortHint: "" },
      }),
    );
  }
  const creatures = state.me?.creatures ?? [];
  const eggs = state.me?.eggs ?? [];
  for (const section of traderSections(trader)) {
    card.append(el("h3", { text: section.label, data: { traderGroup: section.group } }));
    const list = el("ul", { className: "rest-list" });
    const expanded = expandedGroups.has(section.group);
    for (const good of traderVisibleRows(section.rows, expanded)) {
      const row = el("li", { className: "trade-row", data: { tradeGood: good.sku } });
      const head = el("div", { className: "trade-head" });
      const art = good.itemId ? itemIcon(good.itemId) : undefined;
      if (art) head.append(iconCanvas(art, 2, "item"));
      head.append(el("span", { text: good.name, className: "trade-name" }));
      const owned = good.itemId
        ? ((state.inventory ?? []).find((item) => item.id === good.itemId)?.quantity ?? 0)
        : 0;
      if (owned > 0) {
        head.append(
          el("span", {
            text: `own ×${owned}`,
            className: "tp-pip",
            data: { owned: String(owned) },
          }),
        );
      }
      const price = el("span", {
        className: `price-chip${canAfford(trader.shells, good.price) ? "" : " is-short"}`,
        data: { tradePrice: String(good.price) },
      });
      price.title = traderPriceText(good, trader.atBazaar);
      price.setAttribute("aria-label", price.title);
      price.append(iconCanvas(SHELL_ICON, 1, "shell"), String(good.price));
      if (good.basePrice > good.price) {
        // "36 was 40": the label says which number is the old one even where
        // the pixel font's strike line is hard to see.
        const was = el("span", { text: "was ", className: "price-was" });
        was.append(el("s", { text: String(good.basePrice) }));
        price.append(was);
      }
      head.append(price);
      row.append(head);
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
            const waiting = creature.tpUnspent ?? 0;
            option.textContent = `${creatureDisplayName(creature)} (${waiting} ${waiting === 1 ? "point" : "points"} waiting)`;
            select.append(option);
          }
          row.append(select);
        }
      } else if (good.kind === "warmth") {
        // Only eggs still incubating (#244): a ready egg would be refused.
        const incubating = warmthEggs(eggs, Date.now());
        if (incubating.length === 0) {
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
          for (const egg of incubating) {
            const option = document.createElement("option");
            option.value = egg.id;
            option.textContent = `${speciesName(egg.speciesId)} egg (${eggHatchText(egg, Date.now(), { lowercase: true })})`;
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
      const rowState = traderRowState(good, state.me?.profile?.title ?? null);
      if (rowState === "current") {
        row.append(el("span", { text: "Current title", className: "tend-note" }));
      } else if (rowState === "owned") {
        // Paid for already (ADR-0541): never offered for sale again.
        row.append(
          el("span", { text: "Owned", className: "tend-note", data: { traderOwned: "" } }),
        );
      } else if (!hasTarget && good.kind === "warmth") {
        // No egg incubating: Buy stays visible but disabled (#244).
        row.append(
          actionButton("Buy", { action: "trade-buy", sku: good.sku }, () => undefined, true),
        );
      } else if (hasTarget) {
        const short = traderShortLine(trader.shells, good.price);
        row.append(
          actionButton(
            "Buy",
            { action: "trade-buy", sku: good.sku },
            () => buyFromTrader(good, row),
            short !== null,
          ),
        );
        if (short) {
          row.append(el("p", { text: short, className: "tend-note", data: { traderShort: "" } }));
        }
      }
      list.append(row);
    }
    card.append(list);
    if (section.rows.length > traderVisibleRows(section.rows, false).length) {
      const toggle = actionButton(
        expanded ? "Show fewer" : `Show all ${section.rows.length}`,
        { action: "trader-toggle", traderToggle: section.group },
        () => {
          if (expanded) expandedGroups.delete(section.group);
          else expandedGroups.add(section.group);
          render();
        },
      );
      toggle.setAttribute("aria-expanded", String(expanded));
      card.append(toggle);
    }
  }
  return card;
}

export function buyFromTrader(good: TraderGoodView, row: HTMLElement): void {
  const trader = state.trader;
  const request: TradeRequest = { sku: good.sku, requestId: "" };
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
  const attempt = nextTradeAttempt(pendingTrade, tradeAttemptKey(request), newRequestId);
  pendingTrade = attempt;
  request.requestId = attempt.requestId;
  void withBusy(async () => {
    let result: Awaited<ReturnType<typeof api.trade>>;
    try {
      result = await api.trade(request);
    } catch (error) {
      if (isDefiniteRefusal(error) && pendingTrade === attempt) {
        pendingTrade = null;
      }
      throw error;
    }
    if (pendingTrade === attempt) {
      pendingTrade = null;
    }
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

/** The Trader as its own page over the tabs, with a way back. */
export function renderTraderView(root: HTMLElement): void {
  const section = el("section", { className: "trader-view", data: { state: "trader" } });
  section.append(
    actionButton("Back", { action: "trader-back" }, () => {
      state.view = "game";
      render();
    }),
  );
  const card = renderTrader();
  if (card) {
    section.append(card);
  } else {
    const empty = el("div", { className: "site-card", data: { trader: "", empty: "trader" } });
    empty.append(el("h2", { text: "Trader" }));
    empty.append(
      el("p", {
        text: state.me
          ? "The Trader is setting out the stall. Give it a moment, or try again shortly."
          : "Sign in to trade Shells for items, training and titles.",
      }),
    );
    section.append(empty);
  }
  root.append(section);
}
