// Shared side-panel state, API client and small DOM helpers (ADR-0082 split).
import type { SeasonState } from "@wildweb/shared";
import {
  type ActivityEntry,
  type ActivityEventRecord,
  type BiomeControlState,
  buildActivityFeed,
  parseChronicleEntries,
  type SiteInfo,
  type TribeId,
  type WorldPulse,
} from "@wildweb/shared";
import {
  ApiError,
  type ChallengeResult,
  type ClanListResponse,
  type ClanRosterResponse,
  type ClanSummaryResponse,
  type Creature,
  createApiClient,
  type DexResponse,
  type InventoryItem,
  type MeResponse,
  type Nudge,
  type QuestsResponse,
  type ScoutResult,
  type TraderResponse,
} from "../api";
import { LOGO_ART, pixelArt } from "../art";
import { chromeLaunchWebAuthFlow, createAuthManager } from "../auth";
import type { Replay } from "../battle-replay";
import { loadBustleSites } from "../bustle";
import type { ChronicleCardState } from "../chronicle-card";
import { isSignInConfigured, isTurnstileConfigured, readExtensionConfig } from "../config";
import { creatureDisplayName } from "../creature-art";
import { badgeFor, readStoredSnapshot } from "../dens";
import type { AttemptOutcome } from "../encounter";
import { friendlyError } from "../error-copy";
import { type PanelStep, resolveStep } from "../flow";
import { KO_RECOVERY_ALARM, notifyActivityFeed, setKoWatch } from "../notify";
import { markWelcomeSeen } from "../onboarding";
import { awayNotice, knockedOutGuards, koWatchFrom } from "../panel-state";
import { writeRoster } from "../roster";
import { createAuthStore, createChromeKeyValueStore } from "../session";
import { DEFAULT_SETTINGS, type Settings, updateSettings } from "../settings";
import { readStoredControl, writeStoredControl } from "../tribe-control";
import { type VisitStatus, visitStatus } from "../visits";
import { loadWorldPulse, readStoredPulse } from "../world";
export const config = readExtensionConfig();

export const signInConfigured = isSignInConfigured(config);

export const turnstileConfigured = isTurnstileConfigured(config);

export const authStore = createAuthStore(
  createChromeKeyValueStore(chrome.storage.session),
  createChromeKeyValueStore(chrome.storage.local),
);

export const auth = createAuthManager({
  config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
  store: authStore,
  redirectUrl: chrome.identity.getRedirectURL("oauth"),
  launchWebAuthFlow: chromeLaunchWebAuthFlow,
});

export const api = createApiClient({ apiUrl: config.apiUrl, auth });

export const localStore = createChromeKeyValueStore(chrome.storage.local);

export interface ActiveTab {
  tabId: number | null;
  hostname: string | null;
  url: string | null;
  title: string | undefined;
}

// Reads only the active tab's hostname, URL and title, which activeTab/tabs grant
// after the player opens the panel. Nothing is sent anywhere until the player
// clicks an action.
export async function readActiveTab(): Promise<ActiveTab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = typeof tab?.id === "number" ? tab.id : null;
  if (!tab?.url) {
    return { tabId, hostname: null, url: null, title: tab?.title };
  }
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { tabId, hostname: null, url: null, title: tab.title };
    }
    return { tabId, hostname: url.hostname || null, url: tab.url, title: tab.title };
  } catch {
    return { tabId, hostname: null, url: null, title: tab.title };
  }
}

export interface ClanPanelState {
  mode: "found" | "browse" | "roster" | "summary";
  name: string;
  query: string;
  page: number;
  list: ClanListResponse | null;
  rosterQuery: string;
  rosterPage: number;
  roster: ClanRosterResponse | null;
  summary: ClanSummaryResponse | null;
}

export interface UiState {
  step: PanelStep;
  me: MeResponse | null;
  hostname: string | null;
  tabId: number | null;
  site: SiteInfo | null;
  /**
   * The site's den key as far as this device knows it (ADR-0043): the domain for a
   * curated site, the cached key for a wild site, null for a wild site not acted on yet.
   */
  denKey: string | null;
  /** The on-device site key that seeds spawns (never sent). */
  siteKey: string | null;
  /** Whether this site had a real visit today, and its spawn odds (ADR-0043). */
  visit: VisitStatus | null;
  scout: ScoutResult | null;
  busy: boolean;
  message: string | null;
  nudge: Nudge | null;
  reveal: Creature | null;
  /** Positive feedback (catches); `message` stays for errors. */
  notice: string | null;
  /** The first wild catch, celebrated once in the Here tab until the next action. */
  firstCatch: Creature | null;
  dex: DexResponse | null;
  /** Today's daily and weekly quests (ADR-0101), or null until fetched. */
  quests: QuestsResponse | null;
  /** Activity Log events from GET /activity (ADR-0156), or null until fetched. */
  activity: ActivityEventRecord[] | null;
  /** The Chronicle card's state (ADR-0185): signed out until the first fetch. */
  chronicle: ChronicleCardState;
  /** Spawns already tried this panel session, by `attemptKey`. */
  attempts: Map<string, AttemptOutcome>;
  /** Drives the catch animation on the encounter card. */
  catchAnim: "throw" | "caught" | "escaped" | null;
  /** Owner of this site's den from the cached snapshot (no request needed). */
  snapshotOwner: TribeId | null;
  /** Open challenge picker; the request id is kept so a retried attempt stays idempotent. */
  picker: { selected: string[]; active: string[] | null; requestId: string | null } | null;
  /** Open breeding picker (ADR-0103); the request id is kept the same way. */
  breedPick: { selected: string[]; requestId: string | null } | null;
  /** Whether the Here tab's Guard creature picker is open (O7). */
  guardPick: boolean;
  /** Battle being replayed (or finished, showing the outcome). */
  battle: { result: ChallengeResult; replay: Replay; frame: number; done: boolean } | null;
  /** This hour's World Pulse (ADR-0034), or null until fetched. */
  pulse: WorldPulse | null;
  /** Daily region bustle bytes from GET /world (ADR-0120), or null before the first fetch. */
  bustleRegions: unknown;
  /** Fixed-URL sites tier table, looked up on device (ADR-0120), or null until loaded. */
  bustleSites: ReadonlyMap<string, number> | null;
  /** Main view or the Settings/About page (ADR-0036). */
  view: "game" | "settings" | "trader";
  /** The open panel tab, remembered on this device (ADR-0082). */
  tab: PanelTab;
  /** Creatures whose detail is open on the Team tab. */
  openCreatures: Set<string>;
  /** Folds the player opened (dex, bag lists), kept open across redraws. */
  openFolds: Set<string>;
  /** The season clock, standings and archive from GET /season (ADR-0161), or null. */
  season: SeasonState | null;
  /** Today's forage on this site, once the player has foraged or been told they have. */
  forage: { siteKey: string | null; text: string; material: string | null } | null;
  settings: Settings;
  /** The inline hello card (O8): first run, Guide, or Settings replay. */
  helloOpen: boolean;
  /** Taps on the starter egg so far (O8 tap-to-hatch, three to hatch). */
  eggTaps: number;
  /** The automatic human check has run this session (O8 auto-Turnstile). */
  signupAttempted: boolean;
  /** That check failed, so the manual button shows. */
  signupFailed: boolean;
  /** Re-runs the last action after a network, rate-limit or server error. */
  retry: (() => void) | null;
  /** Energy shown last render, to animate a gain. */
  shownEnergy: number | null;
  /** Creature just tended, for its pulse animation. */
  tended: string | null;
  /** Open moves picker (task #125): creature and its unsaved picked moves. */
  loadoutEdit: { creatureId: string; draft: string[] } | null;
  /** Creature whose plain-text held item editor is open (ADR-0116). */
  itemEdit: string | null;
  /** Owned held items from GET /inventory (ADR-0150); null until loaded or on an older server. */
  inventory: InventoryItem[] | null;
  /** The Trader's goods and prices from GET /trader (ADR-0151); null until loaded. */
  trader: TraderResponse | null;
  /** Creature whose nickname editor is open (ADR-0175, ADR-0560). */
  nicknameEdit: string | null;
  /** Evolution branch picked and awaiting its one-way confirm (task #33). */
  evolvePick: { creatureId: string; branch: string } | null;
  /** The evolution reveal, shown like the hatch reveal until dismissed. */
  evolveReveal: {
    creature: Creature;
    fromName: string;
    branchName: string;
    signatureName: string | null;
  } | null;
  /** Local sparring result for the current site (ADR-0117); never sent to the server. */
  spar: { siteKey: string | null; text: string } | null;
  /** Open clan text card panel (ADR-0119): found/browse/roster/summary. */
  clanPanel: ClanPanelState | null;
  /** Weekly biome control and tribal standings (ADR-0160), or null until fetched. */
  control: BiomeControlState | null;
}

export const state: UiState = {
  step: "signed-out",
  me: null,
  hostname: null,
  tabId: null,
  site: null,
  denKey: null,
  siteKey: null,
  visit: null,
  scout: null,
  busy: false,
  message: null,
  nudge: null,
  reveal: null,
  notice: null,
  firstCatch: null,
  dex: null,
  quests: null,
  activity: null,
  chronicle: { status: "signed-out" },
  attempts: new Map(),
  catchAnim: null,
  snapshotOwner: null,
  picker: null,
  breedPick: null,
  guardPick: false,
  battle: null,
  pulse: null,
  bustleRegions: null,
  bustleSites: null,
  view: "game",
  settings: { ...DEFAULT_SETTINGS },
  helloOpen: false,
  eggTaps: 0,
  signupAttempted: false,
  signupFailed: false,
  retry: null,
  shownEnergy: null,
  tended: null,
  loadoutEdit: null,
  itemEdit: null,
  inventory: null,
  trader: null,
  nicknameEdit: null,
  evolvePick: null,
  evolveReveal: null,
  spar: null,
  clanPanel: null,
  control: null,
  tab: "here",
  openCreatures: new Set(),
  openFolds: new Set(),
  forage: null,
  season: null,
};

export type PanelTab = "here" | "team" | "quests" | "tribe";
export const PANEL_TABS: readonly PanelTab[] = ["here", "team", "quests", "tribe"];
/** The last open tab, per device (onboarding-v2 §8.1). */
export const PANEL_TAB_KEY = "wildweb.panelTab";

export function isPanelTab(value: unknown): value is PanelTab {
  return typeof value === "string" && (PANEL_TABS as readonly string[]).includes(value);
}

/** Switches tab, remembers it on this device and redraws at the top. */
export function setTab(tab: PanelTab, focus?: string): void {
  state.tab = tab;
  state.view = "game";
  void localStore.set(PANEL_TAB_KEY, tab).catch(() => undefined);
  render();
  if (focus) {
    document.querySelector<HTMLElement>(focus)?.scrollIntoView({ block: "start" });
  } else {
    window.scrollTo(0, 0);
  }
}

/** Local record of which creatures were guarding at the last /me, for "while you were away". */
export const POSTED_GUARDS_KEY = "wildweb.postedGuards";

export function handleError(error: unknown, retry: (() => void) | null = null): void {
  const friendly = friendlyError(error);
  state.message = friendly.text;
  state.retry = friendly.retry ? retry : null;
  if (error instanceof ApiError && error.status === 401) {
    state.step = "signed-out";
    state.me = null;
    void writeRoster(localStore, []).catch(() => undefined);
    state.nudge = null;
    state.reveal = null;
    state.quests = null;
    state.chronicle = { status: "signed-out" };
    state.breedPick = null;
    state.guardPick = false;
    state.evolvePick = null;
    state.evolveReveal = null;
    state.clanPanel = null;
    state.bustleSites = null;
    state.retry = null;
  }
}

export async function withBusy(task: () => Promise<void>): Promise<void> {
  if (state.busy) {
    return;
  }
  state.busy = true;
  state.message = null;
  state.notice = null;
  state.firstCatch = null;
  state.retry = null;
  render();
  try {
    await task();
  } catch (error) {
    handleError(error, () => void withBusy(task));
  } finally {
    state.busy = false;
    render();
  }
}

export async function refreshMe(): Promise<void> {
  const me = await api.getMe();
  state.me = me;
  void writeRoster(localStore, me.creatures).catch(() => undefined);
  state.step = resolveStep(me);
  if (state.step !== "hatch") {
    state.nudge = null;
  }
  // Past signup the hello card has done its job (O8): a returning player on
  // a fresh device record is never greeted over their game.
  if (
    state.helloOpen &&
    (state.step === "tribe" || state.step === "hatch" || state.step === "home")
  ) {
    state.helloOpen = false;
    void markWelcomeSeen(localStore, Date.now()).catch(() => undefined);
  }
  if (state.step === "home") {
    void loadDex();
    void loadQuests();
    void loadInventory();
    void loadActivity();
    void loadChronicle();
    void loadTrader();
    void trackCreatures(me.creatures);
  }
}

/**
 * After each /me: remember resting creatures for the "recovered" notification
 * (an alarm at the earliest KO end, no fetch) and notice guards knocked out
 * while the panel was closed. All of it stays in chrome.storage.local.
 */
export async function trackCreatures(creatures: Creature[]): Promise<void> {
  const now = Date.now();
  try {
    const previous = await localStore.get(POSTED_GUARDS_KEY);
    const away = awayNotice(
      knockedOutGuards(
        Array.isArray(previous) ? (previous as string[]) : [],
        creatures,
        now,
        creatureDisplayName,
      ),
    );
    await localStore.set(
      POSTED_GUARDS_KEY,
      creatures.filter((c) => c.status === "posted").map((c) => c.id),
    );
    if (away && !state.notice) {
      state.notice = away;
      render();
    }
    await syncKoWatch(creatures, now);
  } catch {
    // Bookkeeping for notifications only; never blocks play.
  }
}

export async function syncKoWatch(creatures: Creature[], now: number): Promise<void> {
  const next = await setKoWatch(localStore, koWatchFrom(creatures, now, creatureDisplayName));
  if (next === null) {
    await chrome.alarms.clear(KO_RECOVERY_ALARM);
  } else {
    await chrome.alarms.create(KO_RECOVERY_ALARM, { when: next });
  }
}

export async function loadDex(): Promise<void> {
  try {
    state.dex = await api.getDex();
    render();
  } catch {
    // The dex is decoration around the main flow; a failed read leaves it hidden.
  }
}

/** Fetches the owned items and redraws; a failed read keeps the full catalogue. */
export async function loadInventory(): Promise<void> {
  try {
    state.inventory = (await api.getInventory()).items;
    render();
  } catch {
    // Older server or a blip: the item picker falls back to the full catalogue.
  }
}

/** Fetches the Trader's goods and prices and redraws; hidden on an older server. */
export async function loadTrader(): Promise<void> {
  try {
    state.trader = await api.getTrader(state.denKey);
    render();
  } catch {
    // The Trader is a bonus card; the next action or reopen refreshes it.
  }
}

/** Opens the Trader page from anywhere Shells are shown (ADR-0566: the page loads on first open). */
export function openTrader(): void {
  state.view = "trader";
  state.message = null;
  void loadTrader().then(render);
  render();
  window.scrollTo(0, 0);
}

/** Fetches the quests and redraws; a failed read leaves the section hidden. */
export async function loadQuests(): Promise<void> {
  try {
    state.quests = await api.getQuests();
    render();
  } catch {
    // Quests are a bonus panel; the next action or reopen refreshes them.
  }
}

/** Builds the Log entries from the server events and what the device knows (ADR-0156). */
export function activityEntries(): ActivityEntry[] {
  const quests = state.quests;
  const claimable = quests
    ? [...quests.daily, ...quests.weekly].filter((q) => q.complete && !q.claimed).length
    : 0;
  const streakAtRisk = quests ? quests.streak.current > 0 && !quests.streak.doneToday : false;
  return buildActivityFeed({
    now: Date.now(),
    events: state.activity ?? [],
    eggs: (state.me?.eggs ?? []).map((egg) => ({
      id: egg.id,
      speciesId: egg.speciesId,
      hatchAt: egg.hatchAt,
    })),
    quests: quests ? { claimable, streakAtRisk } : null,
    limit: 12,
  });
}

/** Fetches the activity Log and notifies the top three kinds (ADR-0156). */
export async function loadActivity(): Promise<void> {
  try {
    const { events } = await api.getActivity({ limit: 20 });
    state.activity = events;
    render();
    void deliverActivityNotifications();
  } catch {
    // Older server or a blip: the Log stays hidden until the next open refresh.
  }
}

/** Fetches the first Chronicle page (ADR-0185); errors stay on the card, not the panel. */
export async function loadChronicle(): Promise<void> {
  if (!state.me) {
    state.chronicle = { status: "signed-out" };
    return;
  }
  if (state.chronicle.status !== "ready") {
    state.chronicle = { status: "loading" };
    render();
  }
  try {
    const page = await api.getChronicle({ limit: 20 });
    state.chronicle = {
      status: "ready",
      entries: parseChronicleEntries(page.entries),
      nextBefore: typeof page.nextBefore === "number" ? page.nextBefore : null,
    };
  } catch (error) {
    state.chronicle =
      error instanceof ApiError && error.status === 401
        ? { status: "signed-out" }
        : { status: "error" };
  }
  render();
}

/** Pages the Chronicle with the nextBefore cursor, appending older lines. */
export async function readOlderChronicle(): Promise<void> {
  const current = state.chronicle;
  if (current.status !== "ready" || current.nextBefore === null || current.loadingOlder) {
    return;
  }
  state.chronicle = { ...current, loadingOlder: true, olderError: false };
  render();
  try {
    const page = await api.getChronicle({ before: current.nextBefore, limit: 20 });
    const seen = new Set(current.entries.map((entry) => entry.id));
    const older = parseChronicleEntries(page.entries).filter((entry) => !seen.has(entry.id));
    state.chronicle = {
      status: "ready",
      entries: [...current.entries, ...older],
      nextBefore: typeof page.nextBefore === "number" ? page.nextBefore : null,
    };
  } catch {
    state.chronicle = { ...current, loadingOlder: false, olderError: true };
  }
  render();
}

export async function deliverActivityNotifications(): Promise<void> {
  try {
    const entries = activityEntries();
    await notifyActivityFeed(
      {
        store: localStore,
        now: () => Date.now(),
        show: (event) =>
          chrome.notifications.create(`wildweb-${event.kind}-${Date.now()}`, {
            type: "basic",
            iconUrl: chrome.runtime.getURL("icon-128.png"),
            title: event.title,
            message: event.message,
          }),
      },
      entries,
    );
  } catch {
    // Notifications are optional (ADR-0036); a failure never blocks the panel.
  }
}

export async function updateBadge(_force = false): Promise<void> {
  if (state.tabId === null) {
    return;
  }
  // Local owner cache only: a tab change never fetches map data (ADR-0132 §2.6).
  const snapshot = await readStoredSnapshot(localStore);
  const denKey = state.denKey;
  state.snapshotOwner =
    denKey !== null && snapshot && Object.hasOwn(snapshot.owners, denKey)
      ? (snapshot.owners[denKey] ?? null)
      : null;
  const badge = badgeFor(state.site, state.denKey, snapshot);
  await Promise.all([
    chrome.action.setBadgeText({ tabId: state.tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ tabId: state.tabId, color: badge.color }),
  ]);
}

// The World Pulse is public (no token, no URL). Cached for its hour in storage.
export async function refreshVisit(): Promise<void> {
  state.visit = state.site ? await visitStatus(localStore, state.site, Date.now()) : null;
}

export async function fetchBundledBustleSites(): Promise<string> {
  const response = await fetch(chrome.runtime.getURL("bustle-sites.txt"));
  if (!response.ok) {
    throw new Error("bundled_bustle_sites_missing");
  }
  return response.text();
}

export async function refreshPulse(): Promise<void> {
  if (!config.apiUrl) {
    return;
  }
  const pulse = await loadWorldPulse({
    store: localStore,
    fetchWorld: () => api.getWorld(),
    now: () => Date.now(),
  });
  const stored = await readStoredPulse(localStore);
  state.bustleRegions = stored?.regions ?? null;
  if (state.site) {
    try {
      const loaded = await loadBustleSites({
        store: localStore,
        fetchFixed: () => api.getBustleSites(),
        fetchBundled: fetchBundledBustleSites,
        now: () => Date.now(),
      });
      state.bustleSites = loaded.sites;
    } catch {
      state.bustleSites = state.bustleSites ?? null;
    }
  }
  if (pulse?.seed !== state.pulse?.seed) {
    state.pulse = pulse;
    if (!state.busy) {
      render();
    }
  }
}

// Weekly biome control (ADR-0160): public game state, cached on the device for
// the site card and the toolbar badge tooltip.
/** Fetches the season (ADR-0161); a failure keeps the last one and never breaks the panel. */
export async function refreshSeason(): Promise<void> {
  if (!config.apiUrl) return;
  try {
    state.season = await api.getSeason();
    if (!state.busy && state.tab === "tribe") render();
  } catch {
    // Older servers have no /season; the Tribe tab shows the weekly standing only.
  }
}

export async function refreshControl(): Promise<void> {
  if (!config.apiUrl) {
    state.control = await readStoredControl(localStore);
    return;
  }
  try {
    const control = await api.getControl();
    state.control = control;
    await writeStoredControl(localStore, control);
    if (!state.busy) {
      render();
    }
  } catch {
    state.control = state.control ?? (await readStoredControl(localStore));
  }
}

export function applyEnergy(energy: number, energyUpdatedAt: string): void {
  const profile = state.me?.profile;
  if (profile) {
    profile.energy = energy;
    profile.energyUpdatedAt = energyUpdatedAt;
  }
}

export function applySettings(settings: Settings): void {
  state.settings = settings;
  document.documentElement.classList.toggle("reduce-motion", settings.reduceMotion);
}

export function changeSetting(patch: Partial<Settings>): void {
  void updateSettings(localStore, patch)
    .then((settings) => {
      applySettings(settings);
      render();
    })
    .catch(() => undefined);
}

/** Guide / Settings replay: the hello card again, inline, never a modal. */
export function openHello(): void {
  state.helloOpen = true;
  state.view = "game";
  render();
}

/** Start (or Close on a replay): the hello card is seen for this device. */
export function closeHello(): void {
  state.helloOpen = false;
  void markWelcomeSeen(localStore, Date.now()).catch(() => undefined);
  render();
}

export function el(
  tag: string,
  options: { text?: string; className?: string; data?: Record<string, string> } = {},
): HTMLElement {
  const node = document.createElement(tag);
  if (options.text !== undefined) {
    node.textContent = options.text;
  }
  if (options.className) {
    node.className = options.className;
  }
  if (options.data) {
    for (const [key, value] of Object.entries(options.data)) {
      node.dataset[key] = value;
    }
  }
  return node;
}

export function actionButton(
  label: string,
  data: Record<string, string>,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  Object.assign(node.dataset, data);
  node.disabled = disabled || state.busy;
  node.addEventListener("click", onClick);
  return node;
}

let renderer: () => void = () => undefined;

/** The panel's one redraw; the shell registers it at start-up. */
export function render(): void {
  renderer();
}

export function setRenderer(fn: () => void): void {
  renderer = fn;
}

/** The logo lockup as art (ADR-0081); the name stays in the text for screen readers. */
export function brandLockup(scale = 1): HTMLImageElement {
  const img = pixelArt(LOGO_ART.lockup, "logo", scale);
  img.dataset.logo = "";
  return img;
}
