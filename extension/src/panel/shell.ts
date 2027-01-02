// Side-panel shell: header, tabs, sign-in steps, event banner, tab tracking and start-up.
import {
  ENERGY,
  encounterSlot,
  energyCapFor,
  siteKeyFor,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import { pixelArt, TRIBE_ART } from "../art";
import { AuthError, chromeLaunchWebAuthFlow, type OAuthProvider } from "../auth";
import { BIOME_VOTES_KEY } from "../biome-votes";
import { creatureArt, creatureDisplayName } from "../creature-art";
import { eggRows } from "../eggs";
import { applyHatch, resolveStep } from "../flow";
import { revealStatsList } from "../hatch-stats";
import {
  closeOnboarding,
  nextStep,
  ONBOARDING_STEPS,
  previousStep,
  shouldShowOnboarding,
  startOnboarding,
} from "../onboarding";
import { titleOnlySignals } from "../page-signals";
import { type EnergyStatus, energyStatus, restingCreatures } from "../panel-state";
import { iconCanvas, SHELL_ICON } from "../pixel-icons";
import { loadSettings, updateSettings } from "../settings";
import {
  classifySiteOnDevice,
  hasSharperSortingPermission,
  readFullPageSignals,
} from "../site-sorting";
import { titleLabel } from "../trader";
import { obtainTurnstileToken } from "../turnstile";
import { VISITS_KEY } from "../visits";
import { cachedDenKey } from "../wild-keys";
import { eventBannerFor, skyView } from "../world";
import {
  type ActiveTab,
  actionButton,
  api,
  applySettings,
  auth,
  brandLockup,
  config,
  el,
  handleError,
  isPanelTab,
  loadTrader,
  localStore,
  moveOnboarding,
  openOnboarding,
  openTrader,
  PANEL_TAB_KEY,
  PANEL_TABS,
  type PanelTab,
  readActiveTab,
  refreshControl,
  refreshMe,
  refreshPulse,
  refreshSeason,
  refreshVisit,
  render,
  setRenderer,
  setTab,
  signInConfigured,
  state,
  turnstileConfigured,
  updateBadge,
  withBusy,
} from "./core";
import { renderBattle, renderHereTab } from "./here";
import { GEAR_ICON, TAB_ICONS, TAB_LABELS } from "./icons";
import { lazyView } from "./lazy";
import { signOutButton } from "./sign-out";

// The Team, Quests and Tribe tabs, the Trader page and the Settings/About
// page load on first open (ADR-0566), so their code stays out of the side
// panel's first paint (ADR-0440). Here is the opening tab and stays eager.
const teamView = lazyView("Team", () => import("./team"));
const questsView = lazyView("Quests", () => import("./quests"));
const tribeView = lazyView("Tribe", () => import("./tribe"));
const traderView = lazyView("Trader", () => import("./trader"));
const settingsView = lazyView("Settings", () => import("./settings"));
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
    void refreshMe().catch(() => undefined);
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

/** Energy for the header: the cap includes the underdog bonus (ADR-0160). */
function currentEnergy(): EnergyStatus | null {
  const profile = state.me?.profile;
  if (!profile || state.step !== "home") return null;
  const bonus = state.control ? energyCapFor(state.control, profile.tribeId) - ENERGY.cap : 0;
  return energyStatus(profile, Date.now(), bonus);
}

/** Small counts on the tab bar for things waiting on the player. */
function tabBadges(): Partial<Record<PanelTab, number>> {
  const now = Date.now();
  const quests = state.quests;
  const claimable = quests
    ? [...quests.daily, ...quests.weekly].filter((q) => q.complete && !q.claimed).length
    : 0;
  const eggs = eggRows(state.me?.eggs ?? [], now).filter((row) => row.canHatch).length;
  const creatures = state.me?.creatures ?? [];
  const tendable = restingCreatures(creatures, now, creatureDisplayName).filter(
    (row) => row.tend.canTend,
  ).length;
  const points = creatures.filter((creature) => (creature.tpUnspent ?? 0) > 0).length;
  return { quests: claimable + eggs, team: tendable + points };
}

function renderTabBar(root: HTMLElement): void {
  const bar = el("nav", { className: "tab-bar", data: { tabBar: state.tab } });
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", "Panel sections");
  const badges = tabBadges();
  for (const tab of PANEL_TABS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = tab === state.tab ? "tab is-current" : "tab";
    button.dataset.tab = tab;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(tab === state.tab));
    button.append(iconCanvas(TAB_ICONS[tab], 2, `tab-${tab}`));
    button.append(el("span", { text: TAB_LABELS[tab], className: "tab-label" }));
    const count = badges[tab] ?? 0;
    if (count > 0) {
      button.append(
        el("span", { text: String(count), className: "tab-dot", data: { tabDot: String(count) } }),
      );
    }
    button.addEventListener("click", () => setTab(tab));
    bar.append(button);
  }
  root.append(bar);
}

export function renderHome(section: HTMLElement): void {
  const profile = state.me?.profile;
  if (!profile) {
    return;
  }
  const energy = currentEnergy()?.energy ?? 0;
  section.dataset.tab = state.tab;
  switch (state.tab) {
    case "here":
      renderHereTab(section, energy);
      break;
    case "team":
      teamView.renderInto(section, ({ renderTeamTab }) => renderTeamTab(section));
      break;
    case "quests":
      questsView.renderInto(section, ({ renderQuestsTab }) => renderQuestsTab(section));
      break;
    case "tribe":
      tribeView.renderInto(section, ({ renderTribeTab }) => renderTribeTab(section));
      break;
  }
}

export function renderReveal(root: HTMLElement): void {
  const creature = state.reveal;
  if (!creature) {
    return;
  }
  const section = el("section", { data: { state: "reveal" } });
  section.append(creatureArt(creature, 3));
  section.append(el("h2", { text: `A ${creatureDisplayName(creature)} hatched!` }));
  section.append(revealStatsList(creature));
  // The legacy Care number stays in data but is hidden until care actions exist (onboarding-v2 §8.1).
  section.append(
    actionButton("Enter Wildweb", { action: "continue" }, () => {
      state.reveal = null;
      render();
    }),
  );
  root.append(section);
}

/** The evolution reveal (task #33), in the hatch reveal's shape. Inline here
 * so the evolution card's code stays in the lazy Team chunk, off first paint. */
export function renderEvolveReveal(root: HTMLElement): void {
  const reveal = state.evolveReveal;
  if (!reveal) {
    return;
  }
  const section = el("section", {
    className: "evolution-reveal",
    data: { evolutionReveal: "" },
  });
  const stage = el("div", { className: "evolution-reveal-art" });
  const before = el("span", { className: "evolution-reveal-before" });
  before.append(creatureArt({ ...reveal.creature, stage: 0, evolution: null }, 3));
  const after = el("span", { className: "evolution-reveal-after" });
  after.append(creatureArt(reveal.creature, 3));
  stage.append(before, after);
  section.append(stage);
  section.append(el("h2", { text: `${reveal.fromName} evolved into ${reveal.branchName}!` }));
  section.append(
    el("p", {
      text: reveal.signatureName
        ? `Every stat grows by a tenth, and ${reveal.branchName} brings ${reveal.signatureName}. Bond, moves and memories carry over.`
        : "Every stat grows by a tenth. Bond, moves and memories carry over.",
    }),
  );
  section.append(
    actionButton("Keep going", { action: "evolve-continue" }, () => {
      state.evolveReveal = null;
      state.tab = "team";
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
  node.textContent = "Map";
  node.title = "Open the Wildweb map in a new tab";
  node.dataset.openHub = "";
  node.addEventListener("click", () => {
    void openHub().catch(() => undefined);
  });
  return node;
}

/** Energy pips and Shells, pinned in the header so every tab shows them. */
function headerStatus(): HTMLElement | null {
  const profile = state.me?.profile;
  const energy = currentEnergy();
  if (!profile || !energy) return null;
  const row = el("div", { className: "header-status" });
  const gained = state.shownEnergy !== null && energy.energy > state.shownEnergy;
  state.shownEnergy = energy.energy;
  const energyLine = el("p", {
    className: `energy-line${gained ? " energy-gain" : ""}${energy.energy === 0 ? " is-empty" : ""}`,
    data: { energy: String(energy.energy) },
  });
  energyLine.title = energy.text;
  const pips = el("span", { className: "energy-pips" });
  pips.setAttribute("aria-hidden", "true");
  for (let i = 0; i < energy.cap; i++) {
    pips.append(el("span", { className: i < energy.energy ? "pip is-full" : "pip" }));
  }
  energyLine.append(pips, el("span", { text: energy.text, data: { energyText: "" } }));
  const shells = document.createElement("button");
  shells.type = "button";
  shells.className = "shells-chip";
  shells.dataset.action = "open-trader";
  shells.dataset.shells = String(profile.shells ?? 0);
  shells.title = "Spend Shells at the Trader";
  shells.append(iconCanvas(SHELL_ICON, 1, "shell"), String(profile.shells ?? 0));
  shells.addEventListener("click", openTrader);
  row.append(energyLine, shells);
  return row;
}

export function headerBar(): HTMLElement {
  const bar = el("div", { className: "header-bar" });
  const brand = el("div", { className: "header-brand" });
  const title = el("h1", { className: "brand" });
  title.append(brandLockup(), el("span", { className: "sr-only", text: "Wildweb" }));
  brand.append(title);
  const profile = state.me?.profile;
  if (profile && state.step === "home") {
    const title = titleLabel(profile.title);
    const status = el("p", {
      text: title ? `${profile.displayName} · ${title}` : profile.displayName,
      className: "header-trainer with-art",
      data: { status: "" },
    });
    if (profile.tribeId) status.prepend(pixelArt(TRIBE_ART[profile.tribeId], "tribe"));
    brand.append(status);
  }
  bar.append(brand);
  const tools = el("div", { className: "header-tools" });
  tools.append(openHubButton());
  const help = document.createElement("button");
  help.type = "button";
  help.textContent = "Guide";
  help.title = "How to play";
  help.setAttribute("aria-label", "Guide: how to play");
  help.dataset.action = "help";
  help.addEventListener("click", openOnboarding);
  const gear = document.createElement("button");
  gear.type = "button";
  gear.className = state.view === "settings" ? "gear is-current" : "gear";
  gear.append(iconCanvas(GEAR_ICON, 2, "gear"));
  gear.title = state.view === "settings" ? "Back to the game" : "Settings";
  gear.setAttribute("aria-label", gear.title);
  gear.setAttribute("aria-pressed", String(state.view === "settings"));
  gear.dataset.action = "settings";
  gear.addEventListener("click", () => {
    state.view = state.view === "settings" ? "game" : "settings";
    render();
  });
  tools.append(help, gear);
  bar.append(tools);
  const status = headerStatus();
  if (status) bar.append(status);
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
  if (step === 0) {
    const welcome = el("div", { className: "onboarding-logo" });
    welcome.append(brandLockup(2));
    card.append(welcome);
  }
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
  const tabs =
    state.step === "home" && Boolean(state.me?.profile) && !state.reveal && !state.evolveReveal;
  root.classList.toggle("has-tabs", tabs);
  if (state.view === "settings") {
    settingsView.renderInto(root, ({ renderSettings }) => renderSettings(root));
    return;
  }
  if (state.view === "trader") {
    if (state.notice) {
      root.append(el("p", { text: state.notice, className: "notice", data: { notice: "" } }));
    }
    if (state.message) {
      root.append(el("div", { text: state.message, className: "message", data: { message: "" } }));
    }
    traderView.renderInto(root, ({ renderTraderView }) => renderTraderView(root));
    return;
  }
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
  if (state.evolveReveal) {
    renderEvolveReveal(root);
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
  if (tabs && !state.battle) {
    renderTabBar(root);
  }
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
  const savedTab = await localStore.get(PANEL_TAB_KEY).catch(() => null);
  if (isPanelTab(savedTab)) {
    state.tab = savedTab;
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
  void refreshSeason().catch(() => undefined);
  // Spawns re-roll on the UTC hour; redraw when the slot turns over.
  let shownSlot = encounterSlot(Date.now());
  let ticks = 0;
  setInterval(() => {
    ticks += 1;
    // Season standings move through the day: refresh every few minutes,
    // but only while the Tribe tab is actually on screen and signed in.
    if (ticks % 10 === 0 && !document.hidden && state.tab === "tribe" && state.me) {
      void refreshSeason().catch(() => undefined);
    }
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
      void refreshSeason().catch(() => undefined);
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
