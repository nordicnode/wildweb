// Side-panel shell: header, tabs, sign-in steps, event banner, tab tracking and start-up.
import {
  BIOMES,
  ENERGY,
  encounterSlot,
  energyCapFor,
  siteKeyFor,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import { BIOME_ART, pixelArt, TRIBE_ART } from "../art";
import { AuthError, chromeLaunchWebAuthFlow, type OAuthProvider } from "../auth";
import { BIOME_VOTES_KEY } from "../biome-votes";
import { creatureArt, creatureDisplayName } from "../creature-art";
import { eggRows } from "../eggs";
import { applyHatch, resolveStep } from "../flow";
import { revealStatRows } from "../hatch-stats";
import {
  autoSignupDue,
  EGG_TAPS,
  eggTapStage,
  helloLine,
  nextEggTaps,
  shouldShowWelcome,
  starterSpeech,
  starterStrengthLine,
  tribeCards,
} from "../onboarding";
import { titleOnlySignals } from "../page-signals";
import { type EnergyStatus, energyStatus, restingCreatures } from "../panel-state";
import { EGG_CRACKED_ICON, EGG_ICON, iconCanvas, SHELL_ICON } from "../pixel-icons";
import { loadSettings, updateSettings } from "../settings";
import {
  classifySiteOnDevice,
  hasSharperSortingPermission,
  readFullPageSignals,
} from "../site-sorting";
import { titleLabel } from "../trader";
import { obtainTurnstileToken } from "../turnstile";
import { creatureTypeChips, renderTypeChips } from "../type-chips";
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
  closeHello,
  config,
  el,
  handleError,
  isPanelTab,
  loadTrader,
  localStore,
  openHello,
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
    // O8: the human check runs itself right after OAuth returns; the
    // manual button only appears if this attempt fails.
    if (
      autoSignupDue({
        step: state.step,
        configured: turnstileConfigured,
        attempted: state.signupAttempted,
      })
    ) {
      await runSignup();
    }
  });
}

/** One signup attempt; failure is remembered so the button can show. */
async function runSignup(): Promise<void> {
  state.signupAttempted = true;
  state.signupFailed = false;
  // Paint "Checking you're human…" while the check runs; the busy wrapper
  // only renders at the start and end of the whole task.
  render();
  try {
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
  } catch (error) {
    state.signupFailed = true;
    throw error;
  }
}

export function completeSignup(): void {
  if (!turnstileConfigured) {
    return;
  }
  void withBusy(runSignup);
}

export function pickTribe(tribeId: TribeId): void {
  void withBusy(async () => {
    const result = await api.pickTribe(tribeId);
    if (state.me) {
      state.me = { ...state.me, profile: result.profile, tribeNudge: undefined };
    }
    state.nudge = result.nudge;
    state.eggTaps = 0;
    state.step = resolveStep(state.me);
  });
}

export function hatchStarter(): void {
  void withBusy(async () => {
    let creature: Awaited<ReturnType<typeof api.hatchStarter>>["creature"];
    try {
      ({ creature } = await api.hatchStarter());
    } catch (error) {
      // Back to "One more tap…" so the egg never sits on "Hatching…" idle.
      state.eggTaps = EGG_TAPS - 1;
      throw error;
    }
    state.reveal = creature;
    state.me = applyHatch(state.me, creature);
    state.step = resolveStep(state.me);
    state.nudge = null;
    void refreshMe().catch(() => undefined);
  });
}

/**
 * The inline hello card (O8): one biome banner for the current site, one
 * line, one button. Not a modal — it sits in the panel where the sign-in
 * buttons will be, and Start leads straight to them. On a Guide replay
 * while signed in the button just closes it.
 */
export function renderHelloCard(parent: HTMLElement): void {
  const card = el("div", { className: "site-card hello-card", data: { hello: "" } });
  const biome = state.site?.biome ?? null;
  if (biome) {
    card.append(pixelArt(BIOME_ART[biome], "biome"));
  } else {
    const logo = el("div", { className: "hello-logo" });
    logo.append(brandLockup(2));
    card.append(logo);
  }
  card.append(
    el("p", {
      className: "hello-line",
      text: helloLine(biome ? BIOMES[biome].name : null),
      data: { helloLine: biome ?? "" },
    }),
  );
  card.append(
    el("p", {
      text: "Catch creatures as you browse, join a tribe, and hold dens on the sites you love.",
    }),
  );
  card.append(
    actionButton(
      state.step === "signed-out" ? "Start" : "Close",
      { action: "hello-start" },
      closeHello,
    ),
  );
  parent.append(card);
}

export function renderSignedOut(section: HTMLElement): void {
  if (state.helloOpen) {
    renderHelloCard(section);
    return;
  }
  section.append(
    el("p", {
      text: signInConfigured
        ? "Sign in to hatch your starter and join a tribe."
        : "Signed out. Sign-in is not configured in this build.",
      data: { status: "" },
    }),
  );
  // Only the providers live in this build get a button (task #87): offering
  // one that is off, or still in Google Testing, is a dead end.
  const labels: Record<OAuthProvider, string> = {
    google: "Sign in with Google",
    github: "Sign in with GitHub",
  };
  for (const provider of config.authProviders) {
    section.append(
      actionButton(
        labels[provider],
        { signin: provider },
        () => signIn(provider),
        !signInConfigured,
      ),
    );
  }
  if (!signInConfigured) {
    section.append(
      el("p", {
        text: "Set VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_URL and VITE_AUTH_PROVIDERS (google, github, or both) when building the extension.",
        data: { note: "unconfigured" },
      }),
    );
  }
}

export function renderSignup(section: HTMLElement): void {
  // O8 auto-Turnstile: no button until the automatic check has failed.
  const showButton = state.signupFailed || !turnstileConfigured;
  section.append(
    el("p", {
      text: showButton
        ? "Almost there. Complete the human check to create your account."
        : "Almost there. Checking you're human…",
      data: { status: "", signupAuto: showButton ? "manual" : "running" },
    }),
  );
  if (showButton) {
    section.append(
      actionButton(
        "Verify and finish signup",
        { action: "signup" },
        completeSignup,
        !turnstileConfigured,
      ),
    );
  }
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
  section.append(el("h2", { text: "Pick your tribe" }));
  const list = el("div", { className: "tribe-cards", data: { tribeList: "" } });
  for (const card of tribeCards(state.me?.tribeNudge)) {
    const node = el("div", {
      className: `site-card tribe-card${card.underdog ? " is-underdog" : ""}`,
      data: { tribeCard: card.id, tribeRow: card.id },
    });
    node.style.borderColor = card.colour;
    const head = el("div", { className: "tribe-card-head" });
    const emblem = pixelArt(TRIBE_ART[card.id], "tribe", 2);
    emblem.style.borderColor = card.colour;
    head.append(emblem, el("h3", { text: card.name }));
    if (card.members !== null) {
      head.append(
        el("span", {
          className: "tribe-members",
          text: `${card.members} ${card.members === 1 ? "member" : "members"}`,
          data: { tribeMembers: String(card.members) },
        }),
      );
    }
    node.append(head, el("p", { text: card.personality }));
    if (card.bonus) {
      node.append(
        el("p", { className: "tribe-bonus", text: card.bonus, data: { tribeBonus: card.id } }),
      );
    }
    node.append(actionButton(`Join ${card.name}`, { tribe: card.id }, () => pickTribe(card.id)));
    list.append(node);
  }
  section.append(list);
  section.append(
    el("p", {
      text: "You stay in a tribe for the whole season.",
      data: { status: "" },
    }),
  );
  section.append(signOutButton());
}

export function renderHatch(section: HTMLElement): void {
  const tribeId = state.me?.profile?.tribeId;
  section.append(el("h2", { text: "Hatch your starter" }));
  section.append(
    el("p", {
      text: tribeId
        ? `Welcome to ${TRIBES[tribeId].name}. Your starter is in this egg.`
        : "Your starter is in this egg.",
      data: { status: "" },
    }),
  );
  const stage = eggTapStage(state.eggTaps);
  const egg = document.createElement("button");
  egg.type = "button";
  egg.className = `egg-tap is-${stage}`;
  egg.dataset.action = "hatch";
  egg.dataset.eggStage = stage;
  egg.dataset.eggTaps = String(state.eggTaps);
  egg.disabled = state.busy;
  egg.setAttribute(
    "aria-label",
    stage === "ready" ? "Hatching your starter" : "Tap the egg to hatch your starter",
  );
  egg.append(iconCanvas(stage === "whole" ? EGG_ICON : EGG_CRACKED_ICON, 6, "egg"));
  egg.addEventListener("click", () => {
    state.eggTaps = nextEggTaps(state.eggTaps);
    if (eggTapStage(state.eggTaps) === "ready") {
      hatchStarter();
    }
    render();
  });
  section.append(egg);
  section.append(
    el("p", {
      className: "egg-hint",
      text:
        stage === "whole"
          ? "Tap the egg."
          : stage === "cracked"
            ? "It's cracking…"
            : stage === "splitting"
              ? "One more tap…"
              : "Hatching…",
      data: { eggHint: stage },
    }),
  );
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
  const name = creatureDisplayName(creature);
  const section = el("section", { className: "reveal-card", data: { state: "reveal" } });
  section.append(creatureArt(creature, 3));
  section.append(el("h2", { text: `A ${name} hatched!` }));
  section.append(renderTypeChips(creatureTypeChips(creature)));
  section.append(
    el("p", {
      className: "reveal-strength",
      text: starterStrengthLine(revealStatRows(creature)),
      data: { revealStrength: "" },
    }),
  );
  // The starter is the guide (onboarding-v2 §5): it speaks first.
  const bubble = el("div", { className: "speech-bubble", data: { starterSpeech: "" } });
  bubble.append(el("p", { text: starterSpeech(name) }));
  section.append(bubble);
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
  help.addEventListener("click", openHello);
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
  // Guide replay while signed in: the hello card inline above the game.
  // Signed out it replaces the sign-in buttons instead (renderSignedOut).
  if (state.helloOpen && state.step !== "signed-out" && state.view === "game") {
    renderHelloCard(root);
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
  if (await shouldShowWelcome(localStore)) {
    state.helloOpen = true;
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
      await withBusy(async () => {
        await refreshMe();
        if (
          autoSignupDue({
            step: state.step,
            configured: turnstileConfigured,
            attempted: state.signupAttempted,
          })
        ) {
          await runSignup();
        }
      });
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
