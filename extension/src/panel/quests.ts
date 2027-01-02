// Quests tab: daily and weekly quests, the Log and eggs.
import type { ActivityActionKind } from "@wildweb/shared";
import { renderActivityCard } from "../activity-card";
import type { QuestView } from "../api";
import { renderChronicleCard } from "../chronicle-card";
import { creatureDisplayName } from "../creature-art";
import { eggPalette, eggRows } from "../eggs";
import type { PixelIcon } from "../pixel-icons";
import {
  BLIGHT_ICON,
  barSegments,
  CLEANSED_ICON,
  EGG_CRACKED_ICON,
  EGG_ICON,
  iconCanvas,
  SHELL_ICON,
  TICK_ICON,
} from "../pixel-icons";
import { applyQuestClaim } from "../quest-claim-state";
import { type QuestRow, questClaimNotice, questSectionModel } from "../quests";
import { writeRoster } from "../roster";
import {
  actionButton,
  activityEntries,
  api,
  applyEnergy,
  el,
  loadChronicle,
  loadTrader,
  localStore,
  openTrader,
  readOlderChronicle,
  refreshMe,
  render,
  setTab,
  state,
  withBusy,
} from "./core";
import { HERE_ICON, QUESTS_ICON, TRIBE_ICON } from "./icons";
import { openHub } from "./shell";
/** One action per Log row: jump to the card it names, or open the Hub map. */
export function runActivityAction(kind: ActivityActionKind): void {
  if (kind === "map" || kind === "events") {
    state.notice = "Opening the map in a new tab.";
    void openHub().catch(() => undefined);
    render();
    return;
  }
  setTab("quests", kind === "hatch" ? "[data-eggs]" : "[data-quests]");
}

/** Refreshes the quests after an action without throwing or redrawing. */
export async function refreshQuests(): Promise<void> {
  try {
    state.quests = await api.getQuests();
  } catch {
    // Keep the last listing on screen; the next open refreshes it.
  }
}

export function claimQuest(quest: QuestView): void {
  void withBusy(async () => {
    const result = await api.claimQuest(quest.period, quest.slot);
    applyEnergy(result.energy, result.energyUpdatedAt);
    state.notice = questClaimNotice(result);
    // Shells, XP and training points show at once (ADR-0251).
    if (state.me) {
      state.me = applyQuestClaim(state.me, result);
      void writeRoster(localStore, state.me.creatures).catch(() => undefined);
    }
    if (state.trader) {
      state.trader = { ...state.trader, shells: result.shells };
      void loadTrader();
    }
    // A new egg or a granted scroll (ADR-0705) shows on the shelf at once.
    if (result.reward.eggSpecies || result.bonus?.eggSpecies || result.reward.scroll) {
      await refreshMe();
    }
    await refreshQuests();
  });
}

export function rerollQuest(quest: QuestView): void {
  void withBusy(async () => {
    state.quests = await api.rerollQuest(quest.slot);
    state.notice = "Quest swapped for a new one.";
  });
}

/** How long the shake plays before the hatch request goes out. */
export const HATCH_ANIMATION_MS = 650;

export function hatchEgg(eggId: string): void {
  void withBusy(async () => {
    const { creature } = await api.hatchEgg(eggId);
    state.notice = `A ${creatureDisplayName(creature)} hatched!`;
    await refreshMe();
  });
}

/** Today's quests as plain text with Claim and Reroll buttons (ADR-0101). */
/** A segmented pixel progress bar for one quest row. */
export function questBar(row: QuestRow): HTMLElement {
  const bar = el("div", { className: "pixel-bar", data: { questBar: "" } });
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", row.title);
  bar.setAttribute("aria-valuetext", row.progressText);
  const lit = barSegments(row.progress, row.goal);
  for (let i = 0; i < 10; i++) {
    bar.append(el("span", { className: i < lit ? "seg on" : "seg" }));
  }
  return bar;
}

export function renderQuests(): HTMLElement | null {
  const listing = state.quests;
  if (!listing) {
    return null;
  }
  const model = questSectionModel(listing);
  const card = el("div", { className: "site-card", data: { quests: "" } });
  card.append(el("h2", { text: "Quests" }));
  const summary = el("div", { className: "purse-row" });
  const line = el("p", {
    text: `${model.shellsText} · ${model.streakText}`,
    className: "with-art",
    data: { questsSummary: "" },
  });
  line.prepend(iconCanvas(SHELL_ICON, 2, "shell"));
  summary.append(line, actionButton("Trader", { action: "open-trader" }, openTrader));
  card.append(summary);
  for (const [label, rows, quests] of [
    ["Daily", model.daily, listing.daily],
    ["Weekly", model.weekly, listing.weekly],
  ] as const) {
    card.append(el("h3", { text: label, data: { questsPeriod: label.toLowerCase() } }));
    const list = el("ul", { className: "quest-list", data: { questList: label.toLowerCase() } });
    for (const row of rows) {
      const quest = quests.find((candidate) => candidate.slot === row.slot);
      if (!quest) {
        continue;
      }
      const item = el("li", {
        className: row.claimed
          ? "quest-tile is-claimed"
          : row.complete
            ? "quest-tile is-complete"
            : "quest-tile",
        data: { quest: row.id, slot: String(row.slot) },
      });
      item.append(
        row.claimed ? iconCanvas(TICK_ICON, 3, "tick") : iconCanvas(SHELL_ICON, 3, "shell"),
      );
      const body = el("div", { className: "quest-body" });
      body.append(el("p", { text: row.title, data: { questTitle: "" } }));
      body.append(questBar(row));
      body.append(el("p", { text: row.progressText, data: { questProgress: "" } }));
      body.append(el("p", { text: row.rewardText, data: { questReward: "" } }));
      if (row.statusText) {
        body.append(el("p", { text: row.statusText, data: { questStatus: "" } }));
      }
      if (row.canClaim) {
        body.append(
          actionButton(
            "Claim",
            { action: "quest-claim", quest: row.id, slot: String(row.slot), period: row.period },
            () => claimQuest(quest),
          ),
        );
      }
      if (row.canReroll) {
        body.append(
          actionButton(
            "Swap quest",
            { action: "quest-reroll", quest: row.id, slot: String(row.slot) },
            () => rerollQuest(quest),
          ),
        );
      }
      item.append(body);
      list.append(item);
    }
    card.append(list);
  }
  return card;
}

/** Unhatched eggs as pixel-egg tiles with a Hatch button once ready (ADR-0102, ADR-0055). */
export function renderEggs(): HTMLElement | null {
  const eggs = state.me?.eggs ?? [];
  if (eggs.length === 0) {
    return null;
  }
  const card = el("div", { className: "site-card", data: { eggs: "" } });
  card.append(el("h2", { text: "Eggs" }));
  const list = el("ul", { className: "rest-list egg-list", data: { eggList: "" } });
  for (const row of eggRows(eggs, Date.now())) {
    const item = el("li", {
      className: `egg-tile${row.canHatch ? " is-ready" : ""}`,
      data: { egg: row.id },
    });
    const icon = row.canHatch ? EGG_CRACKED_ICON : EGG_ICON;
    const art = iconCanvas(
      { ...icon, palette: eggPalette(row.speciesId, row.bred) },
      3,
      row.canHatch ? "egg-ready" : "egg",
    );
    const body = el("div", { className: "egg-body" });
    body.append(el("p", { text: row.text, data: { eggText: "" } }));
    if (row.canHatch) {
      body.append(
        actionButton("Hatch", { action: "hatch-egg", eggId: row.id }, () => {
          item.classList.add("is-hatching");
          window.setTimeout(() => hatchEgg(row.id), HATCH_ANIMATION_MS);
        }),
      );
    }
    item.append(art, body);
    list.append(item);
  }
  card.append(list);
  return card;
}

/** Quests tab: quests, the Log and eggs; every empty state says what to do. */
export function renderQuestsTab(section: HTMLElement): void {
  const quests = renderQuests();
  if (quests) {
    section.append(quests);
  } else {
    const card = el("div", { className: "site-card", data: { quests: "", empty: "quests" } });
    card.append(el("h2", { text: "Quests" }));
    card.append(
      el("p", {
        text: "Fetching today's quests. They reset every day, with bigger ones each week.",
      }),
    );
    section.append(card);
  }
  if (state.activity !== null) {
    section.append(logCard());
  }
  section.append(
    renderChronicleCard({
      state: state.chronicle,
      now: Date.now(),
      onReadOlder: () => void readOlderChronicle(),
      onRetry: () => void loadChronicle(),
    }),
  );
  const eggs = renderEggs();
  if (eggs) {
    section.append(eggs);
  } else {
    const card = el("div", { className: "site-card", data: { eggs: "", empty: "eggs" } });
    card.append(el("h2", { text: "Eggs" }));
    card.append(
      el("p", {
        text: "No eggs waiting. Scout dens, finish quests or breed two creatures on the Team tab to find one.",
        className: "tend-note",
      }),
    );
    section.append(card);
  }
}

const LOG_ICONS: Readonly<Record<string, PixelIcon>> = {
  den_taken: TRIBE_ICON,
  den_held: HERE_ICON,
  den_yield: SHELL_ICON,
  heart_broken: BLIGHT_ICON,
  control_changed: TRIBE_ICON,
  event_start: CLEANSED_ICON,
  egg_ready: EGG_CRACKED_ICON,
  quest_claimable: TICK_ICON,
  streak_at_risk: QUESTS_ICON,
};

/** The Log card with a small pixel icon on each row. */
function logCard(): HTMLElement {
  const card = renderActivityCard({ entries: activityEntries(), onAction: runActivityAction });
  card.classList.add("log-card");
  for (const row of card.querySelectorAll<HTMLElement>("[data-activity-row]")) {
    row.classList.add("log-row");
    const icon = LOG_ICONS[row.dataset.activityRow ?? ""];
    if (icon) row.prepend(iconCanvas(icon, icon.width <= 8 ? 2 : 1, "log"));
  }
  return card;
}
