// Side-panel shell: header, tabs, sign-in steps, event banner, tab tracking and start-up.
import {
  BLIGHT,
  ENERGY,
  encounterSlot,
  energyCapFor,
  formatKoRemaining,
  siteKeyFor,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import { renderActivityCard } from "../activity-card";
import type { Creature } from "../api";
import { pixelArt, TRIBE_ART } from "../art";
import { AuthError, chromeLaunchWebAuthFlow, type OAuthProvider } from "../auth";
import { availabilityOf, homeCards } from "../battle-replay";
import { BIOME_VOTES_KEY } from "../biome-votes";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "../creature-art";
import { applyHatch, resolveStep } from "../flow";
import { inventorySummary, ownedItemLines } from "../inventory";
import {
  creatureItem,
  creatureLoadout,
  formatItemInput,
  formatItemText,
  formatLoadoutInput,
  formatLoadoutText,
  itemCatalogueLines,
  techniqueCatalogueLines,
} from "../loadout";
import {
  closeOnboarding,
  nextStep,
  ONBOARDING_STEPS,
  previousStep,
  shouldShowOnboarding,
  startOnboarding,
} from "../onboarding";
import {
  creatureOrders,
  formatOrdersInput,
  formatOrdersText,
  orderPresets,
  ordersCatalogueLines,
  presetOrdersForCreature,
  suggestedOrdersForCreature,
} from "../orders";
import { titleOnlySignals } from "../page-signals";
import { allKnockedOut, blightTraitText, energyStatus, restingCreatures } from "../panel-state";
import { BLIGHT_ICON, CLEANSED_ICON, carePips, iconCanvas } from "../pixel-icons";
import { loadSettings, updateSettings } from "../settings";
import {
  classifySiteOnDevice,
  hasSharperSortingPermission,
  readFullPageSignals,
} from "../site-sorting";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { titleLabel } from "../trader";
import { renderTrainSpot } from "../train-spot";
import { obtainTurnstileToken } from "../turnstile";
import { creatureTypeChips, renderTypeChips } from "../type-chips";
import { VISITS_KEY } from "../visits";
import { cachedDenKey } from "../wild-keys";
import { eventBannerFor, skyView } from "../world";
import {
  type ActiveTab,
  actionButton,
  activityEntries,
  api,
  applySettings,
  auth,
  config,
  el,
  handleError,
  loadTrader,
  localStore,
  moveOnboarding,
  openOnboarding,
  readActiveTab,
  refreshControl,
  refreshMe,
  refreshPulse,
  refreshVisit,
  render,
  setRenderer,
  signInConfigured,
  state,
  turnstileConfigured,
  updateBadge,
  withBusy,
} from "./core";
import { renderBattle, renderEncounter, renderSiteCard } from "./here";
import { renderEggs, renderQuests, runActivityAction } from "./quests";
import { renderSettings, signOutButton } from "./settings";
import {
  renderBreeding,
  renderDex,
  renderResting,
  saveItem,
  saveLoadout,
  saveOrders,
  tendControl,
  trainCreature,
} from "./team";
import { renderTrader } from "./trader";
import { renderClan } from "./tribe";

export const REVEAL_STATS: Array<{ key: keyof Creature["stats"]; label: string }> = [
  { key: "vigor", label: "Vigor" },
  { key: "bite", label: "Bite" },
  { key: "guard", label: "Guard" },
  { key: "wits", label: "Wits" },
];

export function signIn(provider: OAuthProvider): void {
  if (!signInConfigured) {
    return;
  }
  void withBusy(async () => {
    await auth.signIn(provider);
    await refreshMe();
  });
}

export function completeSignup(): void {
  if (!turnstileConfigured) {
    return;
  }
  void withBusy(async () => {
    const token = await obtainTurnstileToken({
      apiUrl: config.apiUrl,
      siteKey: config.turnstileSiteKey,
      redirectUri: chrome.identity.getRedirectURL("turnstile"),
      launchWebAuthFlow: chromeLaunchWebAuthFlow,
    });
    if (!token) {
      throw new AuthError("Human verification was cancelled");
    }
    await api.completeSignup(token);
    await refreshMe();
  });
}

export function pickTribe(tribeId: TribeId): void {
  void withBusy(async () => {
    const result = await api.pickTribe(tribeId);
    if (state.me) {
      state.me = { ...state.me, profile: result.profile };
    }
    state.nudge = result.nudge;
    state.step = resolveStep(state.me);
  });
}

export function hatchStarter(): void {
  void withBusy(async () => {
    const { creature } = await api.hatchStarter();
    state.reveal = creature;
    state.me = applyHatch(state.me, creature);
    state.step = resolveStep(state.me);
    state.nudge = null;
  });
}

export function renderSignedOut(section: HTMLElement): void {
  section.append(
    el("p", {
      text: signInConfigured
        ? "Signed out. Sign in to start your tribe."
        : "Signed out. Sign-in is not configured in this build.",
      data: { status: "" },
    }),
  );
  const providers: Array<{ provider: OAuthProvider; label: string }> = [
    { provider: "google", label: "Sign in with Google" },
    { provider: "github", label: "Sign in with GitHub" },
  ];
  for (const { provider, label } of providers) {
    section.append(
      actionButton(label, { signin: provider }, () => signIn(provider), !signInConfigured),
    );
  }
  if (!signInConfigured) {
    section.append(
      el("p", {
        text: "Set VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY and VITE_API_URL when building the extension.",
        data: { note: "unconfigured" },
      }),
    );
  }
}

export function renderSignup(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Almost there. Complete the human check to create your account.",
      data: { status: "" },
    }),
  );
  section.append(
    actionButton(
      "Verify and finish signup",
      { action: "signup" },
      completeSignup,
      !turnstileConfigured,
    ),
  );
  if (!turnstileConfigured) {
    section.append(
      el("p", {
        text: "Turnstile is not configured in this build (VITE_TURNSTILE_SITE_KEY).",
        data: { note: "turnstile-unconfigured" },
      }),
    );
  }
  section.append(signOutButton());
}

export function renderTribe(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Pick your tribe. It is locked for the season.",
      data: { status: "" },
    }),
  );
  const list = el("div", { data: { tribeList: "" } });
  for (const id of TRIBE_IDS) {
    const tribe = TRIBES[id];
    const row = el("div", { className: "tribe-row", data: { tribeRow: id } });
    const emblem = pixelArt(TRIBE_ART[id], "tribe");
    emblem.style.borderColor = tribe.colour;
    row.append(emblem, el("span", { text: tribe.name }));
    row.append(actionButton(`Join ${tribe.name}`, { tribe: id }, () => pickTribe(id)));
    list.append(row);
  }
  section.append(list);
  section.append(
    el("p", {
      text: "The smallest-tribe nudge is revealed after you pick.",
      data: { nudgeNote: "" },
    }),
  );
  section.append(signOutButton());
}

export function renderHatch(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Your tribe is locked in. Hatch your starter creature.",
      data: { status: "" },
    }),
  );
  if (state.nudge) {
    const nudge = state.nudge;
    const nudgeTribe = TRIBES[nudge.smallestTribe];
    const counts = TRIBE_IDS.map((id) => `${TRIBES[id].name} ${nudge.counts[id] ?? 0}`).join(" · ");
    section.append(
      el("p", {
        text: `Smallest tribe right now: ${nudgeTribe.name} (${counts}).`,
        data: { nudge: nudge.smallestTribe },
      }),
    );
  }
  section.append(actionButton("Hatch my starter", { action: "hatch" }, hatchStarter));
  section.append(signOutButton());
}

export function renderHome(section: HTMLElement): void {
  const profile = state.me?.profile;
  const creatures = state.me?.creatures ?? [];
  if (!profile) {
    return;
  }
  const tribeName = profile.tribeId ? TRIBES[profile.tribeId].name : "No tribe";
  const title = titleLabel(profile.title);
  const trainer = title ? `${profile.displayName} · ${title}` : profile.displayName;
  const status = el("p", {
    text: `${trainer} · ${tribeName}`,
    className: "with-art",
    data: { status: "" },
  });
  if (profile.tribeId) {
    status.prepend(pixelArt(TRIBE_ART[profile.tribeId], "tribe"));
  }
  section.append(status);
  const energyCapBonus = state.control
    ? energyCapFor(state.control, profile.tribeId) - ENERGY.cap
    : 0;
  const energy = energyStatus(profile, Date.now(), energyCapBonus);
  const gained = state.shownEnergy !== null && energy.energy > state.shownEnergy;
  state.shownEnergy = energy.energy;
  const energyLine = el("p", {
    className: `energy-line${gained ? " energy-gain" : ""}${energy.energy === 0 ? " is-empty" : ""}`,
    data: { energy: String(energy.energy) },
  });
  const pips = el("span", { className: "energy-pips" });
  pips.setAttribute("aria-hidden", "true");
  for (let i = 0; i < energy.cap; i++) {
    pips.append(el("span", { className: i < energy.energy ? "pip is-full" : "pip" }));
  }
  energyLine.append(pips, el("span", { text: energy.text, data: { energyText: "" } }));
  section.append(energyLine);
  if (profile.smallestTribeBonus) {
    section.append(
      el("p", {
        text: "Smallest-tribe bonus: +1 starter care",
        data: { bonus: "" },
      }),
    );
  }
  const now = Date.now();
  if (allKnockedOut(creatures, now)) {
    section.append(renderResting(creatures, now));
  }
  section.append(renderSiteCard(energy.energy));
  const encounter = renderEncounter(energy.energy);
  if (encounter) {
    section.append(encounter);
  }
  if (state.activity !== null) {
    section.append(renderActivityCard({ entries: activityEntries(), onAction: runActivityAction }));
  }
  const quests = renderQuests();
  if (quests) {
    section.append(quests);
  }
  const trader = renderTrader();
  if (trader) {
    section.append(trader);
  }
  const eggs = renderEggs();
  if (eggs) {
    section.append(eggs);
  }
  const breeding = renderBreeding();
  if (breeding) {
    section.append(breeding);
  }
  const clan = renderClan();
  if (clan) {
    section.append(clan);
  }
  for (const creature of homeCards(creatures, now)) {
    const availability = availabilityOf(creature, now);
    const isKo = !availability.available && availability.reason === "ko";
    const card = el("div", {
      className: isKo ? "creature-card is-resting" : "creature-card",
      data: { creature: creature.id },
    });
    const sprite = creatureArt(creature, 2);
    if (isKo) {
      sprite.classList.add("is-ko");
    }
    if (state.tended === creature.id) {
      sprite.classList.add("tend-pulse");
    }
    card.append(sprite);
    const title = el("h2", { text: creatureDisplayName(creature) });
    const badges = variantBadgeElement(creature);
    if (badges) title.append(" ", badges);
    card.append(title);
    card.append(renderTypeChips(creatureTypeChips(creature)));
    const statusText = availability.available
      ? "home"
      : availability.reason === "ko"
        ? `KO · recovers in ${formatKoRemaining(availability.koRemainingMs)}`
        : "guarding a den";
    const restingRow = isKo ? restingCreatures([creature], now, creatureDisplayName)[0] : undefined;
    card.append(
      el("p", {
        text: `Care ${creature.care} · ${statusText}`,
        data: isKo ? { koCountdown: creature.id } : {},
      }),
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
      card.append(renderTrainSpot(creature));
    }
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
    card.append(loadoutRow);
    // Plain-text held item picker (ADR-0116): one item from data/items.json, blank clears.
    const heldItem = creatureItem(creature);
    const itemRow = el("div", { className: "pick-row", data: { item: creature.id } });
    itemRow.append(
      el("p", { text: `Held item: ${formatItemText(heldItem)}`, className: "tend-note" }),
    );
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
      const lines =
        state.inventory !== null ? ownedItemLines(state.inventory) : itemCatalogueLines();
      catalogue.append(
        el("summary", {
          text:
            state.inventory !== null ? `Your items (${lines.length})` : `Items (${lines.length})`,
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
    card.append(itemRow);
    // Plain-text orders editor (ADR-0117): JSON rules, presets and "Suggest orders".
    const orders = creatureOrders(creature);
    const ordersRow = el("div", { className: "pick-row", data: { orders: creature.id } });
    ordersRow.append(
      el("p", { text: `Orders: ${formatOrdersText(orders)}`, className: "tend-note" }),
    );
    if (state.ordersEdit === creature.id) {
      const input = document.createElement("textarea");
      input.value = formatOrdersInput(orders);
      input.rows = 8;
      input.setAttribute("aria-label", "Orders JSON");
      input.dataset.ordersInput = creature.id;
      input.disabled = state.busy;
      ordersRow.append(input);
      const presetRow = el("div", { className: "pick-row" });
      for (const preset of orderPresets()) {
        presetRow.append(
          actionButton(
            preset.name,
            { action: "orders-preset", preset: preset.id, creature: creature.id },
            () => {
              input.value = formatOrdersInput(presetOrdersForCreature(creature, preset.id));
            },
          ),
        );
      }
      presetRow.append(
        actionButton("Suggest orders", { action: "orders-suggest", creature: creature.id }, () => {
          input.value = formatOrdersInput(suggestedOrdersForCreature(creature));
        }),
      );
      ordersRow.append(presetRow);
      ordersRow.append(
        actionButton("Save orders", { action: "orders-save", creature: creature.id }, () =>
          saveOrders(creature, input.value),
        ),
        actionButton("Cancel", { action: "orders-cancel" }, () => {
          state.ordersEdit = null;
          render();
        }),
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
      ordersRow.append(catalogue);
    } else {
      ordersRow.append(
        actionButton("Edit orders", { action: "orders-edit", creature: creature.id }, () => {
          state.ordersEdit = creature.id;
          render();
        }),
      );
    }
    card.append(ordersRow);
    if (restingRow) {
      card.append(tendControl(creature, restingRow.tend, now));
    }
    section.append(card);
  }
  const roster = state.me?.creatures.length ?? 0;
  if (roster > 1) {
    section.append(
      el("p", { text: `Roster: ${roster} creatures`, data: { roster: String(roster) } }),
    );
  }
  section.append(renderDex());
}

export function renderReveal(root: HTMLElement): void {
  const creature = state.reveal;
  if (!creature) {
    return;
  }
  const section = el("section", { data: { state: "reveal" } });
  section.append(creatureArt(creature, 3));
  section.append(el("h2", { text: `A ${creatureDisplayName(creature)} hatched!` }));
  const stats = el("ul", { data: { stats: "" } });
  for (const { key, label } of REVEAL_STATS) {
    stats.append(el("li", { text: `${label}: ${creature.stats[key]}` }));
  }
  section.append(stats);
  section.append(el("p", { text: `Care: ${creature.care}`, data: { care: "" } }));
  section.append(
    actionButton("Enter Wildweb", { action: "continue" }, () => {
      state.reveal = null;
      render();
    }),
  );
  root.append(section);
}

// Opens the full-page Hub (world map and more) in a new tab (ADR-0028).
export function openHub(): Promise<chrome.tabs.Tab> {
  return chrome.tabs.create({ url: chrome.runtime.getURL("hub.html") });
}

export function openHubButton(): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = "Open the Hub";
  node.dataset.openHub = "";
  node.addEventListener("click", () => {
    void openHub().catch(() => undefined);
  });
  return node;
}

export function headerBar(): HTMLElement {
  const bar = el("div", { className: "header-bar" });
  bar.append(el("h1", { text: "Wildweb" }));
  const tools = el("div", { className: "header-tools" });
  tools.append(openHubButton());
  const help = document.createElement("button");
  help.type = "button";
  help.textContent = "?";
  help.title = "How to play";
  help.setAttribute("aria-label", "How to play");
  help.dataset.action = "help";
  help.addEventListener("click", openOnboarding);
  const gear = document.createElement("button");
  gear.type = "button";
  gear.textContent = state.view === "settings" ? "Back" : "Settings";
  gear.dataset.action = "settings";
  gear.addEventListener("click", () => {
    state.view = state.view === "settings" ? "game" : "settings";
    render();
  });
  tools.append(help, gear);
  bar.append(tools);
  return bar;
}

export function renderOnboarding(root: HTMLElement): void {
  const { step } = state.onboarding;
  const current = ONBOARDING_STEPS[step];
  if (!current) {
    return;
  }
  const overlay = el("div", { className: "onboarding", data: { onboarding: current.id } });
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "How to play Wildweb");
  const card = el("div", { className: "onboarding-card" });
  const art = el("div", { className: `onboarding-art art-row-${current.artKind}` });
  for (const src of current.art) {
    art.append(pixelArt(src, current.artKind, current.artKind === "biome" ? 1 : 2));
  }
  card.append(art);
  card.append(el("h2", { text: current.title }));
  card.append(el("p", { text: current.body }));
  const dots = el("div", { className: "onboarding-dots" });
  dots.setAttribute("aria-label", `Step ${step + 1} of ${ONBOARDING_STEPS.length}`);
  ONBOARDING_STEPS.forEach((_, i) => {
    dots.append(el("span", { className: i === step ? "dot is-current" : "dot" }));
  });
  card.append(dots);
  const nav = el("div", { className: "onboarding-nav" });
  const button = (label: string, action: string, onClick: () => void) => {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.dataset.onboardingAction = action;
    node.addEventListener("click", onClick);
    return node;
  };
  nav.append(button("Skip", "skip", () => moveOnboarding(closeOnboarding(state.onboarding))));
  if (step > 0) {
    nav.append(button("Back", "back", () => moveOnboarding(previousStep(state.onboarding))));
  }
  const last = step === ONBOARDING_STEPS.length - 1;
  nav.append(
    button(last ? "Let's go" : "Next", last ? "done" : "next", () =>
      moveOnboarding(nextStep(state.onboarding)),
    ),
  );
  card.append(nav);
  overlay.append(card);
  root.append(overlay);
}

export function eventBannerElement(): HTMLElement | null {
  const banner = eventBannerFor(Date.now(), state.pulse);
  if (!banner) {
    return null;
  }
  return el("p", {
    text: banner.text,
    className: "notice event-banner",
    data: {
      eventBanner: banner.id,
      eventState: banner.state,
      eventAmbient: banner.ambient ?? "",
    },
  });
}

function renderPanel(): void {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) {
    return;
  }
  root.replaceChildren();
  const banner = eventBannerFor(Date.now(), state.pulse);
  root.dataset.eventId = banner?.id ?? "";
  root.dataset.eventAmbient = banner?.ambient ?? "";
  root.append(headerBar());
  if (state.onboarding.open) {
    renderOnboarding(root);
  }
  if (state.view === "settings") {
    renderSettings(root);
    return;
  }
  root.append(
    el("p", {
      text: state.hostname ? `Current site: ${state.hostname}` : "No website open in this tab.",
      data: { site: "" },
    }),
  );
  const eventBanner = eventBannerElement();
  if (eventBanner) {
    root.append(eventBanner);
  }
  if (state.message) {
    const message = el("div", { className: "message", data: { message: "" } });
    message.setAttribute("role", "alert");
    message.append(el("span", { text: state.message }));
    const retry = state.retry;
    if (retry) {
      message.append(
        actionButton("Try again", { action: "retry" }, () => {
          state.retry = null;
          retry();
        }),
      );
    }
    root.append(message);
  }
  if (state.notice) {
    root.append(
      el("p", {
        text: state.notice,
        className: state.catchAnim === "caught" ? "notice catch-burst" : "notice",
        data: { notice: "" },
      }),
    );
  }
  if (state.reveal) {
    renderReveal(root);
    return;
  }
  if (state.battle) {
    renderBattle(root);
    return;
  }
  const section = el("section", { data: { state: state.step } });
  switch (state.step) {
    case "signed-out":
      renderSignedOut(section);
      break;
    case "signup":
      renderSignup(section);
      break;
    case "tribe":
      renderTribe(section);
      break;
    case "hatch":
      renderHatch(section);
      break;
    case "home":
      renderHome(section);
      break;
  }
  root.append(section);
  // One-shot animations play once, not on every redraw.
  state.tended = null;
}

export async function refreshSite(tab: ActiveTab): Promise<void> {
  if (!tab.hostname || !tab.url) {
    state.site = null;
    state.siteKey = null;
    state.denKey = null;
    return;
  }
  const full = tab.tabId !== null ? await readFullPageSignals(tab.tabId, localStore) : null;
  const signals = full ?? (tab.title !== undefined ? titleOnlySignals(tab.title) : null);
  state.site = await classifySiteOnDevice(tab.url, { store: localStore, signals });
  state.siteKey = state.site ? await siteKeyFor(state.site) : null;
  state.denKey = await cachedDenKey(localStore, state.site);
  void loadTrader();
}

// The panel stays open while the player switches tabs or navigates, so it follows
// the active tab instead of only reading it once at open. Only the hostname is
// read, on the device, as at open (ADR-0043); nothing is sent until the player acts.
export let tabSyncSeq = 0;

export let currentTab: ActiveTab | null = null;

export async function syncActiveTab(): Promise<boolean> {
  const seq = ++tabSyncSeq;
  const tab = await readActiveTab();
  if (seq !== tabSyncSeq) return false;
  if (tab.tabId === state.tabId && tab.hostname === state.hostname) return false;
  state.tabId = tab.tabId;
  state.hostname = tab.hostname;
  currentTab = tab;
  await refreshSite(tab);
  if (seq !== tabSyncSeq) return false;
  // Per-site results belong to the site they were made on.
  state.scout = null;
  state.snapshotOwner = null;
  state.picker = null;
  state.battle = null;
  state.catchAnim = null;
  state.reveal = null;
  state.spar = null;
  state.message = null;
  await refreshVisit();
  if (!state.busy) render();
  void updateBadge().catch(() => undefined);
  return true;
}

export function watchActiveTab(): void {
  const resync = () => void syncActiveTab().catch(() => undefined);
  chrome.tabs.onActivated.addListener(resync);
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.url !== undefined || changeInfo.status === "complete")) resync();
  });
  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) resync();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resync();
  });
}

export async function init(): Promise<void> {
  // Settings and the first-run intro are local and load before anything else.
  const settings = await loadSettings(localStore);
  if (settings.sharperSorting && !(await hasSharperSortingPermission())) {
    applySettings(await updateSettings(localStore, { sharperSorting: false }));
  } else {
    applySettings(settings);
  }
  if (await shouldShowOnboarding(localStore)) {
    state.onboarding = startOnboarding();
  }
  const tab = await readActiveTab();
  state.tabId = tab.tabId;
  state.hostname = tab.hostname;
  await refreshSite(tab);
  await refreshVisit();
  render();
  currentTab = tab;
  watchActiveTab();
  // The service worker credits a real visit after ~20 s on the page (ADR-0043);
  // a page vote may lock a biome (ADR-0135), so reclassify on either change.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "local" &&
      (Object.hasOwn(changes, VISITS_KEY) || Object.hasOwn(changes, BIOME_VOTES_KEY))
    ) {
      void refreshVisit()
        .then(async () => {
          if (!state.busy) {
            await refreshSite(currentTab ?? tab);
            render();
          }
        })
        .catch(() => undefined);
    }
  });
  void updateBadge().catch(() => undefined);
  void refreshPulse().catch(() => undefined);
  void refreshControl().catch(() => undefined);
  // Spawns re-roll on the UTC hour; redraw when the slot turns over.
  let shownSlot = encounterSlot(Date.now());
  setInterval(() => {
    const slot = encounterSlot(Date.now());
    if (slot !== shownSlot && !state.busy) {
      shownSlot = slot;
      state.catchAnim = null;
      render();
    }
    // A new hour needs its pulse; the loader caches it and retries at most once a minute.
    if (state.pulse?.hour !== slot) {
      void refreshPulse().catch(() => undefined);
      void refreshControl().catch(() => undefined);
    } else if (state.site) {
      // Keep "Night falls in N min" current without redrawing the panel.
      const next = document.querySelector<HTMLElement>("[data-sky] .sky-next");
      if (next) {
        next.textContent = skyView(state.site.biome, Date.now(), state.pulse).nextNote;
      }
    }
    const banner = eventBannerFor(Date.now(), state.pulse);
    const existing = document.querySelector<HTMLElement>("[data-event-banner]");
    if (banner && existing) {
      existing.textContent = banner.text;
      existing.dataset.eventState = banner.state;
      existing.dataset.eventAmbient = banner.ambient ?? "";
    } else if (banner && !existing && !state.busy) {
      render();
    } else if (!banner && existing) {
      existing.remove();
    }
  }, 30_000);
  if (!signInConfigured) {
    return;
  }
  try {
    if (await auth.hasSession()) {
      await withBusy(refreshMe);
    }
  } catch (error) {
    handleError(error, () => void withBusy(refreshMe));
    render();
  }
}

// KO countdowns: re-draw every 30 s while a creature is recovering, so the
// time left stays current and a recovered creature becomes pickable again.
setInterval(() => {
  const now = Date.now();
  const recovering = (state.me?.creatures ?? []).some(
    (creature) => creature.status === "ko" && creature.koUntil !== null,
  );
  const onHome = state.step === "home" && state.view === "game";
  if ((recovering || onHome) && !state.busy && !state.battle && now > 0) {
    render();
  }
}, 30_000);

setRenderer(renderPanel);
void init();
