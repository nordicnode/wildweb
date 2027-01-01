import "./sidepanel.css";
import {
  ACTION_COSTS,
  type ActivityActionKind,
  type ActivityEntry,
  type ActivityEventRecord,
  BIOMES,
  type BiomeControlState,
  BLIGHT,
  battleFieldFromWorld,
  buildActivityFeed,
  ENCOUNTER,
  ENERGY,
  encounterSlot,
  energyCapFor,
  formatKoRemaining,
  getTechnique,
  isBiomeId,
  phaseAt,
  resolveFormation,
  type SiteInfo,
  type Stat7Key,
  siteKeyFor,
  speciesName,
  TEND,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
  type WorldPulse,
} from "@wildweb/shared";
import { renderActivityCard } from "./activity-card";
import {
  ApiError,
  type BreedResult,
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
  type QuestView,
  type ScoutResult,
  type TradeRequest,
  type TraderGoodView,
  type TraderResponse,
} from "./api";
import { BIOME_ART, pixelArt, TRIBE_ART } from "./art";
import { AuthError, chromeLaunchWebAuthFlow, createAuthManager, type OAuthProvider } from "./auth";
import {
  availabilityOf,
  buildReplayAny,
  canChallengeDen,
  challengeChoices,
  createReplayPlayer,
  cycleFormation,
  homeCards,
  hpPercent,
  isBattleLogV2,
  isValidAnyBattleLog,
  logFighters,
  newRequestId,
  outcomeText,
  REPLAY_ACTION_MS,
  REPLAY_ROUND_MS,
  type Replay,
  togglePick,
} from "./battle-replay";
import { BIOME_VOTES_KEY } from "./biome-votes";
import { cleanseMessage, siteBlightView } from "./blight";
import {
  BREED_PICK_SIZE,
  breedNotice,
  breedPickText,
  breedReady,
  canBreedCreature,
  toggleBreedPick,
} from "./breeding";
import { bustleForSite, bustleText, loadBustleSites } from "./bustle";
import {
  bracketLabel,
  clanCooldownText,
  clanGoalClaimNotice,
  clanGoalLine,
  clanLeaveNotice,
  clanListLines,
  clanNameOptions,
  clanRoleLine,
  clanSummaryLine,
  clanTierRows,
  contributorLines,
  regionLines,
  rosterLines,
} from "./clans";
import { isSignInConfigured, isTurnstileConfigured, readExtensionConfig } from "./config";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "./creature-art";
import { badgeFor, readStoredSnapshot } from "./dens";
import { eggPalette, eggRows } from "./eggs";
import {
  type AttemptOutcome,
  applyCatchToDex,
  attemptKey,
  catchErrorMessage,
  catchMessage,
  dexRows,
  dexSummary,
  encounterState,
  encounterView,
} from "./encounter";
import { friendlyError } from "./error-copy";
import { applyHatch, guardChoices, type PanelStep, resolveStep } from "./flow";
import { recordDenVisit } from "./fog";
import { inventorySummary, ownedItemLines } from "./inventory";
import {
  creatureItem,
  creatureLoadout,
  formatItemInput,
  formatItemText,
  formatLoadoutInput,
  formatLoadoutText,
  itemCatalogueLines,
  knownTechniqueNames,
  parseItemText,
  parseLoadoutText,
  teachableScrolls,
  techniqueCatalogueLines,
} from "./loadout";
import { KO_RECOVERY_ALARM, notifyActivityFeed, rememberDen, setKoWatch } from "./notify";
import {
  closeOnboarding,
  markOnboardingSeen,
  nextStep,
  ONBOARDING_STEPS,
  type OnboardingState,
  previousStep,
  resetOnboarding,
  shouldShowOnboarding,
  startOnboarding,
} from "./onboarding";
import {
  creatureOrderSlots,
  creatureOrders,
  formatOrdersInput,
  formatOrdersText,
  orderPresets,
  ordersCatalogueLines,
  parseOrdersText,
  presetOrdersForCreature,
  suggestedOrdersForCreature,
} from "./orders";
import { titleOnlySignals } from "./page-signals";
import {
  allKnockedOut,
  awayNotice,
  blightTraitText,
  energyStatus,
  formatWait,
  knockedOutGuards,
  koWatchFrom,
  noSpawnText,
  pulseWaitingText,
  quietWildsText,
  restingCreatures,
  settlingText,
  WHILE_THEY_REST,
} from "./panel-state";
import {
  BLIGHT_ICON,
  barSegments,
  CLEANSED_ICON,
  carePips,
  EGG_CRACKED_ICON,
  EGG_ICON,
  iconCanvas,
  SHELL_ICON,
  TICK_ICON,
} from "./pixel-icons";
import { type QuestRow, questClaimNotice, questSectionModel } from "./quests";
import { writeRoster } from "./roster";
import { createAuthStore, createChromeKeyValueStore } from "./session";
import { DEFAULT_SETTINGS, loadSettings, type Settings, updateSettings } from "./settings";
import {
  classifySiteOnDevice,
  hasSharperSortingPermission,
  readFullPageSignals,
  removeSharperSortingPermission,
  requestSharperSortingPermission,
} from "./site-sorting";
import { sparAgainstGuards } from "./spar";
import { renderStatPanel, statPanelModel } from "./stat-panel";
import {
  canAfford,
  titleLabel,
  tradeNotice,
  traderIntro,
  traderPriceText,
  traderPurseLine,
  traderSections,
} from "./trader";
import { renderTrainSpot } from "./train-spot";
import { readStoredControl, siteControlLine, writeStoredControl } from "./tribe-control";
import { obtainTurnstileToken } from "./turnstile";
import { creatureTypeChips, renderTypeChips } from "./type-chips";
import { VISITS_KEY, type VisitStatus, visitStatus } from "./visits";
import { cachedDenKey, clearWildKeys, rememberDenKey } from "./wild-keys";
import { EVENT_CREDITS, eventBannerFor, loadWorldPulse, readStoredPulse, skyView } from "./world";

const config = readExtensionConfig();
const signInConfigured = isSignInConfigured(config);
const turnstileConfigured = isTurnstileConfigured(config);

const authStore = createAuthStore(
  createChromeKeyValueStore(chrome.storage.session),
  createChromeKeyValueStore(chrome.storage.local),
);

const auth = createAuthManager({
  config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
  store: authStore,
  redirectUrl: chrome.identity.getRedirectURL("oauth"),
  launchWebAuthFlow: chromeLaunchWebAuthFlow,
});

const api = createApiClient({ apiUrl: config.apiUrl, auth });
const localStore = createChromeKeyValueStore(chrome.storage.local);

interface ActiveTab {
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

interface ClanPanelState {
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

interface UiState {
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
  dex: DexResponse | null;
  /** Today's daily and weekly quests (ADR-0101), or null until fetched. */
  quests: QuestsResponse | null;
  /** Activity Log events from GET /activity (ADR-0156), or null until fetched. */
  activity: ActivityEventRecord[] | null;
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
  /** Battle being replayed (or finished, showing the outcome). */
  battle: { result: ChallengeResult; replay: Replay; frame: number; done: boolean } | null;
  /** This hour's World Pulse (ADR-0034), or null until fetched. */
  pulse: WorldPulse | null;
  /** Daily region bustle bytes from GET /world (ADR-0120), or null before the first fetch. */
  bustleRegions: unknown;
  /** Fixed-URL sites tier table, looked up on device (ADR-0120), or null until loaded. */
  bustleSites: ReadonlyMap<string, number> | null;
  /** Main view or the Settings/About page (ADR-0036). */
  view: "game" | "settings";
  settings: Settings;
  onboarding: OnboardingState;
  /** Re-runs the last action after a network, rate-limit or server error. */
  retry: (() => void) | null;
  /** Energy shown last render, to animate a gain. */
  shownEnergy: number | null;
  /** Creature just tended, for its pulse animation. */
  tended: string | null;
  /** Creature whose plain-text loadout editor is open (ADR-0113). */
  loadoutEdit: string | null;
  /** Creature whose plain-text held item editor is open (ADR-0116). */
  itemEdit: string | null;
  /** Owned held items from GET /inventory (ADR-0150); null until loaded or on an older server. */
  inventory: InventoryItem[] | null;
  /** The Trader's goods and prices from GET /trader (ADR-0151); null until loaded. */
  trader: TraderResponse | null;
  /** Creature whose text orders editor is open (ADR-0117). */
  ordersEdit: string | null;
  /** Local sparring result for the current site (ADR-0117); never sent to the server. */
  spar: { siteKey: string | null; text: string } | null;
  /** Open clan text card panel (ADR-0119): found/browse/roster/summary. */
  clanPanel: ClanPanelState | null;
  /** Weekly biome control and tribal standings (ADR-0160), or null until fetched. */
  control: BiomeControlState | null;
}

const state: UiState = {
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
  dex: null,
  quests: null,
  activity: null,
  attempts: new Map(),
  catchAnim: null,
  snapshotOwner: null,
  picker: null,
  breedPick: null,
  battle: null,
  pulse: null,
  bustleRegions: null,
  bustleSites: null,
  view: "game",
  settings: { ...DEFAULT_SETTINGS },
  onboarding: { open: false, step: 0 },
  retry: null,
  shownEnergy: null,
  tended: null,
  loadoutEdit: null,
  itemEdit: null,
  inventory: null,
  trader: null,
  ordersEdit: null,
  spar: null,
  clanPanel: null,
  control: null,
};

/** Privacy policy URL, set before the public listing (docs/privacy-policy-draft.md). */
const PRIVACY_POLICY_URL = "";
/** Local record of which creatures were guarding at the last /me, for "while you were away". */
const POSTED_GUARDS_KEY = "wildweb.postedGuards";

let skipReplay: (() => void) | null = null;

const REVEAL_STATS: Array<{ key: keyof Creature["stats"]; label: string }> = [
  { key: "vigor", label: "Vigor" },
  { key: "bite", label: "Bite" },
  { key: "guard", label: "Guard" },
  { key: "wits", label: "Wits" },
];

function handleError(error: unknown, retry: (() => void) | null = null): void {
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
    state.breedPick = null;
    state.clanPanel = null;
    state.bustleSites = null;
    state.retry = null;
  }
}

async function withBusy(task: () => Promise<void>): Promise<void> {
  if (state.busy) {
    return;
  }
  state.busy = true;
  state.message = null;
  state.notice = null;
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

async function refreshMe(): Promise<void> {
  const me = await api.getMe();
  state.me = me;
  void writeRoster(localStore, me.creatures).catch(() => undefined);
  state.step = resolveStep(me);
  if (state.step !== "hatch") {
    state.nudge = null;
  }
  if (state.step === "home") {
    void loadDex();
    void loadQuests();
    void loadInventory();
    void loadActivity();
    void loadTrader();
    void trackCreatures(me.creatures);
  }
}

/**
 * After each /me: remember resting creatures for the "recovered" notification
 * (an alarm at the earliest KO end, no fetch) and notice guards knocked out
 * while the panel was closed. All of it stays in chrome.storage.local.
 */
async function trackCreatures(creatures: Creature[]): Promise<void> {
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

async function syncKoWatch(creatures: Creature[], now: number): Promise<void> {
  const next = await setKoWatch(localStore, koWatchFrom(creatures, now, creatureDisplayName));
  if (next === null) {
    await chrome.alarms.clear(KO_RECOVERY_ALARM);
  } else {
    await chrome.alarms.create(KO_RECOVERY_ALARM, { when: next });
  }
}

async function loadDex(): Promise<void> {
  try {
    state.dex = await api.getDex();
    render();
  } catch {
    // The dex is decoration around the main flow; a failed read leaves it hidden.
  }
}

/** Fetches the owned items and redraws; a failed read keeps the full catalogue. */
async function loadInventory(): Promise<void> {
  try {
    state.inventory = (await api.getInventory()).items;
    render();
  } catch {
    // Older server or a blip: the item picker falls back to the full catalogue.
  }
}

/** Fetches the Trader's goods and prices and redraws; hidden on an older server. */
async function loadTrader(): Promise<void> {
  try {
    state.trader = await api.getTrader(state.denKey);
    render();
  } catch {
    // The Trader is a bonus card; the next action or reopen refreshes it.
  }
}

/** Fetches the quests and redraws; a failed read leaves the section hidden. */
async function loadQuests(): Promise<void> {
  try {
    state.quests = await api.getQuests();
    render();
  } catch {
    // Quests are a bonus panel; the next action or reopen refreshes them.
  }
}

/** Builds the Log entries from the server events and what the device knows (ADR-0156). */
function activityEntries(): ActivityEntry[] {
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
async function loadActivity(): Promise<void> {
  try {
    const { events } = await api.getActivity({ limit: 20 });
    state.activity = events;
    render();
    void deliverActivityNotifications();
  } catch {
    // Older server or a blip: the Log stays hidden until the next open refresh.
  }
}

async function deliverActivityNotifications(): Promise<void> {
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

/** One action per Log row: jump to the card it names, or open the Hub map. */
function runActivityAction(kind: ActivityActionKind): void {
  if (kind === "map" || kind === "events") {
    void openHub().catch(() => undefined);
    return;
  }
  const selector = kind === "hatch" ? "[data-eggs]" : "[data-quests]";
  const target = document.querySelector<HTMLElement>(selector);
  target?.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** Refreshes the quests after an action without throwing or redrawing. */
async function refreshQuests(): Promise<void> {
  try {
    state.quests = await api.getQuests();
  } catch {
    // Keep the last listing on screen; the next open refreshes it.
  }
}

function claimQuest(quest: QuestView): void {
  void withBusy(async () => {
    const result = await api.claimQuest(quest.period, quest.slot);
    applyEnergy(result.energy, result.energyUpdatedAt);
    state.notice = questClaimNotice(result);
    await refreshQuests();
  });
}

function rerollQuest(quest: QuestView): void {
  void withBusy(async () => {
    state.quests = await api.rerollQuest(quest.slot);
    state.notice = "Quest rerolled.";
  });
}

function emptyClanPanel(mode: ClanPanelState["mode"]): ClanPanelState {
  return {
    mode,
    name: clanNameOptions(`${state.me?.userId ?? "me"}:${Math.floor(Date.now() / 60000)}`)[0] ?? "",
    query: "",
    page: 1,
    list: null,
    rosterQuery: "",
    rosterPage: 1,
    roster: null,
    summary: null,
  };
}

function openClanFound(): void {
  state.clanPanel = emptyClanPanel("found");
  state.message = null;
  render();
}

function closeClanPanel(): void {
  state.clanPanel = null;
  render();
}

function foundClan(name: string): void {
  void withBusy(async () => {
    const result = await api.createClan(name);
    if (state.me) {
      state.me = {
        ...state.me,
        clan: result.clan,
        clanCooldownUntil: result.cooldownUntil,
      };
    }
    state.clanPanel = null;
    state.notice = result.clan ? `Founded ${result.clan.name}!` : "Clan founded!";
    await refreshMe();
  });
}

function openClanBrowse(): void {
  void withBusy(async () => {
    state.clanPanel = emptyClanPanel("browse");
    state.clanPanel.list = await api.getClans("", 1);
  });
}

function searchClans(query: string, page: number): void {
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("browse");
    }
    state.clanPanel.mode = "browse";
    state.clanPanel.query = query;
    state.clanPanel.page = page;
    state.clanPanel.list = await api.getClans(query, page);
  });
}

function joinClanById(clanId: string): void {
  void withBusy(async () => {
    const result = await api.joinClan(clanId);
    if (state.me) {
      state.me = {
        ...state.me,
        clan: result.clan,
        clanCooldownUntil: result.cooldownUntil,
      };
    }
    state.clanPanel = null;
    state.notice = result.clan ? `Joined ${result.clan.name}!` : "Joined the clan!";
    await refreshMe();
  });
}

function leaveClan(): void {
  void withBusy(async () => {
    const result = await api.leaveClan();
    if (state.me) {
      state.me = { ...state.me, clan: null, clanCooldownUntil: result.cooldownUntil };
    }
    state.clanPanel = null;
    state.notice = clanLeaveNotice(result.disbanded);
    await refreshMe();
  });
}

function openClanRoster(page = 1, query = ""): void {
  const clan = state.me?.clan;
  if (!clan) {
    return;
  }
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("roster");
    }
    state.clanPanel.mode = "roster";
    state.clanPanel.rosterPage = page;
    state.clanPanel.rosterQuery = query;
    state.clanPanel.roster = await api.getClanRoster(clan.id, page, query);
  });
}

function openClanSummary(): void {
  const clan = state.me?.clan;
  if (!clan) {
    return;
  }
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("summary");
    }
    state.clanPanel.mode = "summary";
    state.clanPanel.summary = await api.getClan(clan.id);
  });
}

function claimClanTier(tier: number): void {
  void withBusy(async () => {
    const result = await api.claimClanGoal(tier);
    state.notice = clanGoalClaimNotice(result);
    await refreshMe();
  });
}

function moveClanMemberWarband(playerId: string, warband: number): void {
  void withBusy(async () => {
    const result = await api.manageClanMember(playerId, { warband });
    state.notice = `Moved to warband ${result.warband}.`;
    const clan = state.me?.clan;
    if (clan && state.clanPanel) {
      state.clanPanel.roster = await api.getClanRoster(
        clan.id,
        state.clanPanel.rosterPage,
        state.clanPanel.rosterQuery,
      );
    }
  });
}

function setClanMemberRank(playerId: string, rank: "officer" | "captain" | "member"): void {
  void withBusy(async () => {
    const result = await api.manageClanMember(playerId, { rank });
    state.notice = `Rank set to ${result.rank}.`;
    const clan = state.me?.clan;
    if (clan && state.clanPanel) {
      state.clanPanel.roster = await api.getClanRoster(
        clan.id,
        state.clanPanel.rosterPage,
        state.clanPanel.rosterQuery,
      );
    }
  });
}

function catchSpawn(slot: number): void {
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
      state.message = explained;
    }
  });
}

function signIn(provider: OAuthProvider): void {
  if (!signInConfigured) {
    return;
  }
  void withBusy(async () => {
    await auth.signIn(provider);
    await refreshMe();
  });
}

function completeSignup(): void {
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

function pickTribe(tribeId: TribeId): void {
  void withBusy(async () => {
    const result = await api.pickTribe(tribeId);
    if (state.me) {
      state.me = { ...state.me, profile: result.profile };
    }
    state.nudge = result.nudge;
    state.step = resolveStep(state.me);
  });
}

function hatchStarter(): void {
  void withBusy(async () => {
    const { creature } = await api.hatchStarter();
    state.reveal = creature;
    state.me = applyHatch(state.me, creature);
    state.step = resolveStep(state.me);
    state.nudge = null;
  });
}

/** How long the shake plays before the hatch request goes out. */
const HATCH_ANIMATION_MS = 650;

function hatchEgg(eggId: string): void {
  void withBusy(async () => {
    const { creature } = await api.hatchEgg(eggId);
    state.notice = `A ${creatureDisplayName(creature)} hatched!`;
    await refreshMe();
  });
}

function openBreedPicker(): void {
  state.breedPick = { selected: [], requestId: null };
  state.message = null;
  render();
}

function closeBreedPicker(): void {
  state.breedPick = null;
  render();
}

function toggleBreedCreature(id: string): void {
  if (!state.breedPick) {
    return;
  }
  // A changed pick is a new attempt, so it gets a new request id.
  state.breedPick = { selected: toggleBreedPick(state.breedPick.selected, id), requestId: null };
  render();
}

function startBreed(): void {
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

async function updateBadge(_force = false): Promise<void> {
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
async function refreshVisit(): Promise<void> {
  state.visit = state.site ? await visitStatus(localStore, state.site, Date.now()) : null;
}

async function fetchBundledBustleSites(): Promise<string> {
  const response = await fetch(chrome.runtime.getURL("bustle-sites.txt"));
  if (!response.ok) {
    throw new Error("bundled_bustle_sites_missing");
  }
  return response.text();
}

async function refreshPulse(): Promise<void> {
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
async function refreshControl(): Promise<void> {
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

function applyEnergy(energy: number, energyUpdatedAt: string): void {
  const profile = state.me?.profile;
  if (profile) {
    profile.energy = energy;
    profile.energyUpdatedAt = energyUpdatedAt;
  }
}

/** The biome hint a wild site sends on its first action (ADR-0135); curated sites send none. */
function wildHint(site: SiteInfo): SiteInfo["biome"] | undefined {
  return site.tier === "wilds" ? site.biome : undefined;
}

/**
 * Keeps the den key the server returned for this site (ADR-0043, ADR-0135):
 * cached on this device only with its fixed biome, shown on the map, and used
 * for the badge from now on. Adopts the server's biome when it differs.
 */
async function learnDenKey(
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

function scoutSite(): void {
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

function guardSite(creature: Creature): void {
  const site = state.site;
  if (!site) {
    return;
  }
  void withBusy(async () => {
    const result = await api.guard(site.domain, creature.id, wildHint(site));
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
    state.scout = await api.scout(site.domain).catch(() => state.scout);
    await updateBadge(true).catch(() => undefined);
    void loadQuests();
  });
}

/** Who holds this site's den, from the last scout or the cached snapshot. */
function currentDenOwner(): TribeId | null {
  if (state.denKey !== null && state.scout?.domain === state.denKey) {
    return state.scout.ownerTribe;
  }
  return state.snapshotOwner;
}

function openPicker(): void {
  state.picker = { selected: [], active: null, requestId: null };
  state.message = null;
  render();
}

function closePicker(): void {
  state.picker = null;
  render();
}

function togglePickerCreature(id: string): void {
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

function cyclePickerFormation(): void {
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

function startChallenge(): void {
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
      // A definite refusal ends this attempt; a network error keeps the id so a
      // retry cannot fight twice.
      if (error instanceof ApiError && state.picker) {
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
function patchScoutAfterBattle(result: ChallengeResult, validLog: boolean): void {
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

function playBattle(result: ChallengeResult): void {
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

function signOut(): void {
  void withBusy(async () => {
    await auth.signOut();
    state.me = null;
    void writeRoster(localStore, []).catch(() => undefined);
    state.nudge = null;
    state.reveal = null;
    state.quests = null;
    state.breedPick = null;
    state.loadoutEdit = null;
    state.itemEdit = null;
    state.ordersEdit = null;
    state.spar = null;
    state.clanPanel = null;
    state.step = "signed-out";
    state.view = "game";
    // Per-account notification bookkeeping goes with the session.
    await Promise.all([
      localStore.remove(POSTED_GUARDS_KEY),
      setKoWatch(localStore, []),
      localStore.remove("wildweb.myDens"),
      clearWildKeys(localStore),
      chrome.alarms.clear(KO_RECOVERY_ALARM),
    ]).catch(() => undefined);
  });
}

/** Free, once an hour per KO'd creature: 30 minutes off its rest (ADR-0036). */
function tendCreature(creature: Creature): void {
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

function trainCreature(creature: Creature, stat: Stat7Key): void {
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

function teachScroll(creature: Creature, scrollId: string): void {
  void withBusy(async () => {
    const { creature: updated, taught } = await api.teachScroll(creature.id, scrollId);
    if (state.me) {
      state.me = {
        ...state.me,
        creatures: state.me.creatures.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
      };
    }
    const learned = getTechnique(updated.known?.at(-1) ?? "")?.name ?? "the technique";
    state.notice = taught
      ? `${creatureDisplayName(creature)} learned ${learned} from the scroll.`
      : `${creatureDisplayName(creature)} already knows ${learned}.`;
    void writeRoster(localStore, state.me?.creatures ?? []).catch(() => undefined);
  });
}

function saveLoadout(creature: Creature, text: string): void {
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

function saveItem(creature: Creature, text: string): void {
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

function saveOrders(creature: Creature, text: string): void {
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

function sparDen(scout: ScoutResult): void {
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

function applySettings(settings: Settings): void {
  state.settings = settings;
  document.documentElement.classList.toggle("reduce-motion", settings.reduceMotion);
}

function changeSetting(patch: Partial<Settings>): void {
  void updateSettings(localStore, patch)
    .then((settings) => {
      applySettings(settings);
      render();
    })
    .catch(() => undefined);
}

function openOnboarding(): void {
  state.onboarding = startOnboarding();
  state.view = "game";
  render();
}

function moveOnboarding(next: OnboardingState): void {
  state.onboarding = next;
  if (!next.open) {
    void markOnboardingSeen(localStore, Date.now()).catch(() => undefined);
  }
  render();
}

function el(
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

function actionButton(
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

function signOutButton(): HTMLButtonElement {
  return actionButton("Sign out", { action: "signout" }, signOut);
}

function renderSignedOut(section: HTMLElement): void {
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

function renderSignup(section: HTMLElement): void {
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

function renderTribe(section: HTMLElement): void {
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

function renderHatch(section: HTMLElement): void {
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

function renderHome(section: HTMLElement): void {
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
    // Techniques this creature knows (ADR-0195): learnset up to its level, part
    // moves and scrolls taught; owned scrolls teach eligible moves below.
    if (Array.isArray(creature.known) && creature.known.length > 0) {
      const knownRow = el("div", { className: "pick-row", data: { known: creature.id } });
      knownRow.append(
        el("p", {
          text: `Known techniques (${creature.known.length}): ${knownTechniqueNames(creature.known)}`,
          className: "tend-note",
        }),
      );
      for (const scroll of teachableScrolls(creature, state.me?.scrolls ?? [])) {
        knownRow.append(
          actionButton(
            `Teach ${scroll.name}`,
            { action: "teach-scroll", creature: creature.id, scroll: scroll.id },
            () => teachScroll(creature, scroll.id),
          ),
        );
      }
      card.append(knownRow);
    }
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

/** Tend button (or why it is unavailable) for a resting creature. */
function tendControl(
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
function renderResting(creatures: Creature[], now: number): HTMLElement {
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

function renderEncounter(energy: number): HTMLElement | null {
  const now = Date.now();
  const encounter = encounterState({
    playerId: state.me?.userId,
    site: state.site,
    siteKey: state.siteKey,
    nowMs: now,
    pulse: state.pulse,
    visit: state.visit,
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
      actionButton(
        view.catchLabel,
        { action: "catch" },
        () => catchSpawn(view.slot),
        !view.canCatch || rosterFull,
      ),
    );
    if (rosterFull) {
      card.append(
        el("p", {
          text: `Your roster is full (${ENCOUNTER.rosterCap} creatures). No room for another catch.`,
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

/** Today's quests as plain text with Claim and Reroll buttons (ADR-0101). */
/** A segmented pixel progress bar for one quest row. */
function questBar(row: QuestRow): HTMLElement {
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

function renderQuests(): HTMLElement | null {
  const listing = state.quests;
  if (!listing) {
    return null;
  }
  const model = questSectionModel(listing);
  const card = el("div", { className: "site-card", data: { quests: "" } });
  card.append(el("h2", { text: "Quests" }));
  card.append(
    el("p", {
      text: `${model.shellsText} · ${model.streakText}`,
      data: { questsSummary: "" },
    }),
  );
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
            "Reroll",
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

/** The Trader's plain-text card (ADR-0151): the Shells sink for items, training, eggs, rename and titles. */
function renderTrader(): HTMLElement | null {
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

function buyFromTrader(good: TraderGoodView, row: HTMLElement): void {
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

/** Unhatched eggs as pixel-egg tiles with a Hatch button once ready (ADR-0102, ADR-0055). */
function renderEggs(): HTMLElement | null {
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

const BREED_EGG_PALETTE = eggPalette("breed-mystery", true);

/** Parent slots and a mystery egg, so the pick reads as a pairing (ADR-0056). */
function renderBreedPreview(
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
function renderBreeding(): HTMLElement | null {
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

function renderClan(): HTMLElement | null {
  const profile = state.me?.profile;
  if (!profile) {
    return null;
  }
  const card = el("div", { className: "site-card", data: { clan: "" } });
  card.append(el("h2", { text: "Clan" }));
  const clan = state.me?.clan ?? null;
  const panel = state.clanPanel;
  if (clan) {
    card.append(el("p", { text: clan.name, data: { clanName: "" } }));
    card.append(el("p", { text: clanRoleLine(clan), data: { clanRole: "" } }));
    card.append(
      el("p", {
        text: `${bracketLabel(clan.bracket)} · weekly rate ${(clan.goal.rateBp / 10000).toFixed(1)} per active`,
        data: { clanBracket: "" },
      }),
    );
    card.append(el("p", { text: clanGoalLine(clan.goal), data: { clanGoal: "" } }));
    const tiers = el("ul", { className: "rest-list", data: { clanTiers: "" } });
    for (const row of clanTierRows(clan.goal)) {
      const item = el("li", {
        className: row.claimed ? "is-claimed" : row.claimable ? "is-complete" : "",
        data: { clanTier: String(row.tier) },
      });
      item.append(el("span", { text: row.text }));
      if (row.claimed) {
        item.append(el("span", { text: " · Claimed" }));
      } else if (row.claimable) {
        item.append(
          actionButton("Claim", { action: "clan-claim", tier: String(row.tier) }, () =>
            claimClanTier(row.tier),
          ),
        );
      }
      tiers.append(item);
    }
    card.append(tiers);
    card.append(actionButton("Clan hall", { action: "clan-summary" }, openClanSummary));
    card.append(actionButton("Roster", { action: "clan-roster" }, () => openClanRoster(1, "")));
    card.append(actionButton("Leave clan", { action: "clan-leave" }, leaveClan));

    if (panel?.mode === "summary" && panel.summary) {
      const summary = panel.summary;
      const box = el("div", { data: { clanSummary: "" } });
      box.append(el("h3", { text: "Clan hall" }));
      box.append(el("p", { text: clanSummaryLine(summary) }));
      box.append(el("h4", { text: "Top contributors" }));
      const contributors = el("ul", { className: "rest-list", data: { clanContributors: "" } });
      for (const line of contributorLines(summary.topContributors)) {
        contributors.append(el("li", { text: line }));
      }
      box.append(contributors);
      box.append(el("h4", { text: "Named regions" }));
      const regions = el("ul", { className: "rest-list", data: { clanRegions: "" } });
      for (const line of regionLines(summary.namedRegions, summary.clan.name)) {
        regions.append(el("li", { text: line }));
      }
      box.append(regions);
      box.append(el("p", { text: "Clan views never show which sites a clanmate browses." }));
      box.append(actionButton("Close", { action: "clan-close" }, closeClanPanel));
      card.append(box);
    }

    if (panel?.mode === "roster") {
      const box = el("div", { data: { clanRoster: "" } });
      box.append(el("h3", { text: "Roster" }));
      if (panel.roster) {
        const roster = panel.roster;
        box.append(
          el("p", {
            text: `${roster.total} member${roster.total === 1 ? "" : "s"} · page ${roster.page}`,
          }),
        );
        const searchInput = document.createElement("input");
        searchInput.type = "text";
        searchInput.value = panel.rosterQuery;
        searchInput.placeholder = "Search display names";
        searchInput.dataset.clanRosterSearch = "";
        box.append(
          searchInput,
          actionButton("Search", { action: "clan-roster-search" }, () =>
            openClanRoster(1, searchInput.value.trim()),
          ),
        );
        const list = el("ul", { className: "rest-list", data: { clanRosterList: "" } });
        const lines = rosterLines(roster.members);
        roster.members.forEach((member, index) => {
          const item = el("li", { data: { clanMember: member.playerId } });
          item.append(el("span", { text: lines[index] ?? member.displayName }));
          const isLeader = clan.rank === "leader";
          const canMove = isLeader || clan.rank === "officer";
          if (canMove && member.rank !== "leader") {
            item.append(
              actionButton(
                `Move to warband ${member.warband + 1}`,
                {
                  action: "clan-move",
                  member: member.playerId,
                  warband: String(member.warband + 1),
                },
                () => moveClanMemberWarband(member.playerId, member.warband + 1),
              ),
            );
          }
          if (isLeader && member.rank !== "leader") {
            for (const rank of ["officer", "captain", "member"] as const) {
              if (member.rank === rank) {
                continue;
              }
              const label =
                rank === "officer" ? "Officer" : rank === "captain" ? "Captain" : "Member";
              item.append(
                actionButton(label, { action: "clan-rank", member: member.playerId, rank }, () =>
                  setClanMemberRank(member.playerId, rank),
                ),
              );
            }
          }
          list.append(item);
        });
        if (roster.members.length === 0) {
          list.append(el("li", { text: lines[0] ?? "No members match that search." }));
        }
        box.append(list);
        if (roster.page > 1) {
          box.append(
            actionButton("Previous page", { action: "clan-roster-prev" }, () =>
              openClanRoster(roster.page - 1, panel.rosterQuery),
            ),
          );
        }
        if (roster.page * roster.pageSize < roster.total) {
          box.append(
            actionButton("Next page", { action: "clan-roster-next" }, () =>
              openClanRoster(roster.page + 1, panel.rosterQuery),
            ),
          );
        }
      } else {
        box.append(el("p", { text: "Loading roster..." }));
      }
      box.append(actionButton("Close", { action: "clan-close" }, closeClanPanel));
      card.append(box);
    }
    return card;
  }

  const cooldown = clanCooldownText(state.me?.clanCooldownUntil, Date.now());
  if (cooldown) {
    card.append(el("p", { text: cooldown, data: { clanCooldown: "" } }));
  }

  if (panel?.mode === "found") {
    card.append(el("p", { text: "Found a clan (free). Pick a curated name:" }));
    const select = document.createElement("select");
    select.dataset.clanNameSelect = "";
    const options = clanNameOptions(
      `${state.me?.userId ?? "me"}:${Math.floor(Date.now() / 60000)}`,
      12,
    );
    for (const name of options) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      if (name === panel.name) {
        option.selected = true;
      }
      select.append(option);
    }
    select.addEventListener("change", () => {
      if (state.clanPanel) {
        state.clanPanel.name = select.value;
      }
    });
    card.append(select);
    card.append(
      actionButton("Found clan", { action: "clan-found" }, () => foundClan(select.value)),
    );
    card.append(actionButton("Cancel", { action: "clan-close" }, closeClanPanel));
    return card;
  }

  if (panel?.mode === "browse") {
    card.append(el("p", { text: "Clans in your tribe:" }));
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.value = panel.query;
    searchInput.placeholder = "Search clan names";
    searchInput.dataset.clanSearch = "";
    card.append(
      searchInput,
      actionButton("Search", { action: "clan-search" }, () =>
        searchClans(searchInput.value.trim(), 1),
      ),
    );
    if (panel.list) {
      const listData = panel.list;
      card.append(
        el("p", {
          text: `${listData.total} clan${listData.total === 1 ? "" : "s"} · page ${listData.page}`,
        }),
      );
      const lines = clanListLines(listData.clans);
      const list = el("ul", { className: "rest-list", data: { clanList: "" } });
      listData.clans.forEach((entry, index) => {
        const item = el("li", { data: { clan: entry.id } });
        item.append(el("span", { text: lines[index] ?? entry.name }));
        item.append(
          actionButton("Join", { action: "clan-join", clan: entry.id }, () =>
            joinClanById(entry.id),
          ),
        );
        list.append(item);
      });
      if (listData.clans.length === 0) {
        list.append(el("li", { text: lines[0] ?? "No clans yet." }));
      }
      card.append(list);
      if (listData.page > 1) {
        card.append(
          actionButton("Previous page", { action: "clan-browse-prev" }, () =>
            searchClans(panel.query, listData.page - 1),
          ),
        );
      }
      if (listData.page * listData.pageSize < listData.total) {
        card.append(
          actionButton("Next page", { action: "clan-browse-next" }, () =>
            searchClans(panel.query, listData.page + 1),
          ),
        );
      }
    } else {
      card.append(el("p", { text: "Loading clans..." }));
    }
    card.append(actionButton("Cancel", { action: "clan-close" }, closeClanPanel));
    return card;
  }

  card.append(
    el("p", {
      text: "Clans are groups inside your tribe: warbands, a weekly goal and a shared name on the map. Clan views never show where anyone browses.",
    }),
  );
  card.append(actionButton("Found a clan", { action: "clan-found-open" }, openClanFound));
  card.append(actionButton("Browse clans", { action: "clan-browse-open" }, openClanBrowse));
  return card;
}

function renderDex(): HTMLElement {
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

function renderSiteCard(energy: number): HTMLElement {
  const card = el("div", { className: "site-card", data: { siteCard: "" } });
  const site = state.site;
  if (!site) {
    card.append(
      el("p", {
        text: "Outside the game. Nothing to claim here.",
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
        text: `${site.domain} · Deep wilds (${biome.name})`,
        data: { wilds: site.biome },
      }),
    );
  } else {
    card.append(el("h2", { text: `${site.domain} · ${biome.name}` }));
  }
  card.append(renderSky(site.biome));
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
    if (scout.guards.length > 0) {
      card.append(
        actionButton("Spar scouted den (free, local)", { action: "spar" }, () => sparDen(scout)),
      );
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
  card.append(
    actionButton(
      `Scout (${ACTION_COSTS.scout} energy)`,
      { action: "scout" },
      scoutSite,
      energy < ACTION_COSTS.scout,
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
  for (const creature of enemyHeld ? [] : guardChoices(state.me?.creatures ?? [])) {
    const name = creatureDisplayName(creature);
    const availability = availabilityOf(creature, now);
    card.append(
      actionButton(
        `Guard with ${name} (${ACTION_COSTS.guard} energy)`,
        { action: "guard", creatureId: creature.id },
        () => guardSite(creature),
        energy < ACTION_COSTS.guard || (!availability.available && availability.reason === "ko"),
      ),
    );
  }
  const owner = currentDenOwner();
  if (canChallengeDen(state.me?.profile?.tribeId ?? null, owner)) {
    if (state.picker) {
      card.append(renderPicker(energy));
    } else {
      card.append(
        actionButton(
          `Challenge (${ACTION_COSTS.challenge} energy)`,
          { action: "challenge" },
          openPicker,
          energy < ACTION_COSTS.challenge,
        ),
      );
    }
  }
  return card;
}

// The Blight on this site (ADR-0037): shown from the cached pulse, no request.
function renderBlight(energy: number): HTMLElement | null {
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
      actionButton(
        view.cleanseLabel,
        { action: heart ? "strike" : "cleanse" },
        () => cleanseSite(view.cell, heart?.id ?? null),
        !view.canCleanse,
      ),
    );
  }
  return box;
}

function cleanseSite(cell: number, heartId: number | null): void {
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

function renderPicker(energy: number): HTMLElement {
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
    actionButton(
      `Attack with ${selected.length} (${ACTION_COSTS.challenge} energy)`,
      { action: "challenge-start" },
      startChallenge,
      selected.length === 0 || energy < ACTION_COSTS.challenge,
    ),
    actionButton("Cancel", { action: "challenge-cancel" }, closePicker),
  );
  return box;
}

function renderBattle(root: HTMLElement): void {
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
function renderSky(biomeId: SiteInfo["biome"]): HTMLElement {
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

function renderReveal(root: HTMLElement): void {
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

function openHubButton(): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = "Open the Hub";
  node.dataset.openHub = "";
  node.addEventListener("click", () => {
    void openHub().catch(() => undefined);
  });
  return node;
}

function headerBar(): HTMLElement {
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

function renderOnboarding(root: HTMLElement): void {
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

function toggleRow(
  label: string,
  key: keyof Settings,
  hint: string,
  onChange?: (checked: boolean) => void,
): HTMLElement {
  const row = el("label", { className: "toggle-row", data: { setting: key } });
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = state.settings[key];
  input.addEventListener("change", () => {
    if (onChange) {
      onChange(input.checked);
    } else {
      changeSetting({ [key]: input.checked });
    }
  });
  const text = el("span", { className: "toggle-text" });
  text.append(el("strong", { text: label }), el("small", { text: hint }));
  row.append(input, text);
  return row;
}

function setSharperSorting(checked: boolean): void {
  void (async () => {
    if (checked) {
      const granted = await requestSharperSortingPermission();
      if (!granted) {
        state.notice = "Sharper sorting needs permission to read pages on this device.";
        applySettings(await updateSettings(localStore, { sharperSorting: false }));
        render();
        return;
      }
    } else {
      await removeSharperSortingPermission();
    }
    state.notice = null;
    applySettings(await updateSettings(localStore, { sharperSorting: checked }));
    render();
  })().catch(() => undefined);
}

function renderSettings(root: HTMLElement): void {
  const section = el("section", { className: "settings", data: { state: "settings" } });
  section.append(el("h2", { text: "Settings" }));
  section.append(
    toggleRow(
      "Notifications",
      "notifications",
      "Tell me when a den I guarded is taken, or a creature has rested. A few a day at most.",
    ),
    toggleRow("Reduce motion", "reduceMotion", "Turn off the panel's little animations."),
    toggleRow(
      "Sharper sorting",
      "sharperSorting",
      "Read page metadata on this device to sort long-tail sites better. Page metadata is read on the device and discarded.",
      setSharperSorting,
    ),
  );
  if (state.notice) {
    section.append(el("p", { text: state.notice, className: "notice", data: { notice: "" } }));
  }
  section.append(
    actionButton("Show the tutorial again", { action: "replay-tutorial" }, () => {
      void resetOnboarding(localStore).catch(() => undefined);
      openOnboarding();
    }),
  );
  if (state.me) {
    section.append(signOutButton());
  }
  section.append(el("h2", { text: "About" }));
  section.append(
    el("p", {
      text: "Wildweb is an independent game. It is not affiliated with, endorsed by or sponsored by any website, brand or company whose site appears in the game.",
      data: { disclaimer: "" },
    }),
  );
  section.append(
    el("p", {
      text: "Your browsing stays on your device: sites are sorted into biomes locally, and only a den name or a scrambled code is sent when you act.",
    }),
  );
  section.append(
    el("p", {
      text: "Region bustle uses public traffic data: Tranco (CC BY-SA 4.0), Wikimedia pageviews (CC0), and optionally Cloudflare Radar (CC BY-NC 4.0). Your own browsing is never part of it.",
      data: { trafficCredits: "" },
    }),
  );
  section.append(
    el("p", {
      text: "Page metadata is read on the device and discarded.",
      data: { pageMetadata: "" },
    }),
  );
  section.append(
    el("p", {
      text: EVENT_CREDITS,
      data: { eventCredits: "" },
    }),
  );
  section.append(
    el("p", {
      text: "Site categories: Cloudflare Radar (CC BY-NC 4.0), UT1 blacklists by Université Toulouse Capitole (CC BY-SA 4.0), Wikidata (CC0), ranks from the Tranco list. The site table is shared under CC BY-SA 4.0.",
      data: { siteCredits: "" },
    }),
  );
  if (PRIVACY_POLICY_URL) {
    const link = document.createElement("a");
    link.href = PRIVACY_POLICY_URL;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Privacy policy";
    link.dataset.privacyLink = "";
    section.append(link);
  } else {
    section.append(
      el("p", {
        text: "Privacy policy: published before the public launch.",
        data: { privacyLink: "pending" },
      }),
    );
  }
  section.append(
    el("p", { text: `Version ${chrome.runtime.getManifest().version}`, data: { version: "" } }),
  );
  root.append(section);
}

function eventBannerElement(): HTMLElement | null {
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

function render(): void {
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

async function refreshSite(tab: ActiveTab): Promise<void> {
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
let tabSyncSeq = 0;
let currentTab: ActiveTab | null = null;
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

function watchActiveTab(): void {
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

async function init(): Promise<void> {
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

void init();
