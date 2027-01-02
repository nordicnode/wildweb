import { readExtensionConfig } from "./config";
import { readStoredSnapshot, siteBadge } from "./dens";
import { createVisitRecorder } from "./fog";
import { refreshMapFeeds } from "./map-feeds";
import { checkDenFlips, checkRecoveries, KO_RECOVERY_ALARM, type NotifyEvent } from "./notify";
import { titleOnlySignals } from "./page-signals";
import {
  enablePanelOnActionClick,
  panelLabel,
  registerPanelOpener,
  resolvePanelHost,
} from "./platform";
import { createChromeKeyValueStore } from "./session";
import {
  classifySiteOnDevice,
  loadSortingAssets,
  readFullPageSignals,
  recordVisitVote,
} from "./site-sorting";
import { badgeControlTitle, readStoredControl } from "./tribe-control";
import { creditVillageVisit } from "./village-memory";
import { createDwellTracker, creditVisit, type TabSnapshot } from "./visits";
import { cachedDenInfo } from "./wild-keys";

const HEARTBEAT_ALARM = "wildweb-heartbeat";
const WELCOME_NOTIFICATION = "wildweb-welcome";
const BADGE_PLACEHOLDER_TEXT = "WW";
const BADGE_PLACEHOLDER_COLOR = "#4b5563";
const DEN_SNAPSHOT_ALARM = "wildweb-den-snapshot";
const VISIT_ALARM = "wildweb-visit-check";
/** The current foreground stay, kept in session storage so a restarted worker can finish it. */
const STAY_KEY = "wildweb.stay";

const config = readExtensionConfig();

// Toolbar button -> panel: Chrome/Edge side panel or Firefox sidebar (ADR-0032).
// Registered at the top level so Firefox's event page re-adds it on every wake.
const panelHost = resolvePanelHost();
const panelKind = registerPanelOpener(panelHost);

const snapshotStore = createChromeKeyValueStore(chrome.storage.local);

// Alarm refresh of the public map feeds (ADR-0132): the curated owners file
// every 10 minutes and the Close tiles covering the 50 most recently used wild
// keys once an hour. Requests carry no URL, no tab data and no token.
function refreshDenSnapshot(): Promise<void> {
  if (!config.apiUrl) {
    return Promise.resolve();
  }
  // No dynamic import() here: MV3 service workers forbid it.
  return refreshMapFeeds({
    store: snapshotStore,
    apiUrl: config.apiUrl,
    now: () => Date.now(),
    forceCurated: true,
  }).then(() => undefined);
}

// Optional notifications (ADR-0036): only from the snapshot just fetched and the
// KO end times the panel saved; the settings toggle and caps live in notify.ts.
// A den-taken notice carries a "Scout and retake" button (ADR-0155); the site
// to reopen is kept in storage until the click, then dropped.
const NOTIFY_ACTION_KEY = "wildweb.notifyActions";

async function rememberNotifyAction(id: string, url: string): Promise<void> {
  const store = await snapshotStore.get(NOTIFY_ACTION_KEY).catch(() => undefined);
  const map: Record<string, string> =
    typeof store === "object" && store !== null ? { ...(store as Record<string, string>) } : {};
  map[id] = url;
  const kept = Object.entries(map)
    .slice(-10)
    .reduce<Record<string, string>>((acc, [k, v]) => {
      acc[k] = v;
      return acc;
    }, {});
  await snapshotStore.set(NOTIFY_ACTION_KEY, kept).catch(() => undefined);
}

async function takeNotifyAction(id: string): Promise<string | null> {
  const store = await snapshotStore.get(NOTIFY_ACTION_KEY).catch(() => undefined);
  if (typeof store !== "object" || store === null) {
    return null;
  }
  const map = { ...(store as Record<string, string>) };
  const url = map[id] ?? null;
  if (url === null) {
    return null;
  }
  delete map[id];
  await snapshotStore.set(NOTIFY_ACTION_KEY, map).catch(() => undefined);
  return url;
}

async function openRetake(id: string): Promise<void> {
  const url = await takeNotifyAction(id);
  if (!url) {
    return;
  }
  try {
    const tabs = await chrome.tabs.query({ url });
    const tab = tabs[0];
    if (tab && typeof tab.id === "number") {
      await chrome.tabs.update(tab.id, { active: true });
    } else {
      await chrome.tabs.create({ url });
    }
  } catch {
    // A failed open is harmless; the den stays in the Log.
  }
  await chrome.notifications.clear(id).catch(() => undefined);
}

function showNotification(event: NotifyEvent): Promise<string> {
  const id = `wildweb-${event.kind}-${Date.now()}`;
  const action = event.action;
  return chrome.notifications
    .create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon-128.png"),
      title: event.title,
      message: event.message,
      ...(action ? { buttons: [{ title: action.label }], isClickable: true } : {}),
    })
    .then(async (created) => {
      if (action?.url) {
        await rememberNotifyAction(created, action.url);
      }
      return created;
    });
}

const notifyDeps = { store: snapshotStore, now: () => Date.now(), show: showNotification };

async function handleRecoveryAlarm(): Promise<void> {
  const { nextWake } = await checkRecoveries(notifyDeps);
  if (nextWake !== null) {
    await chrome.alarms.create(KO_RECOVERY_ALARM, { when: Math.max(nextWake, Date.now() + 1000) });
  }
}
// Fog of war for the Hub map (ADR-0028): a visit reveals a patch around the
// site's spot, kept only in chrome.storage.local as a bitset of map cells.
const recordVisit = createVisitRecorder(snapshotStore);

// Real visits (ADR-0043): a site counts (spawns can show, the fog lifts) only after
// its page fully loaded and stayed the focused tab for ~20 s. The stay is timed
// here on the device; nothing about it is sent anywhere.
const sessionArea: chrome.storage.StorageArea | undefined = chrome.storage.session;
const stayStore = sessionArea ? createChromeKeyValueStore(sessionArea) : null;

async function tabForUrl(
  url: string,
): Promise<{ tabId: number; title: string | undefined } | null> {
  try {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((t) => t.active && t.url === url) ?? tabs.find((t) => t.url === url);
    return tab && typeof tab.id === "number" ? { tabId: tab.id, title: tab.title } : null;
  } catch {
    return null;
  }
}

const dwell = createDwellTracker({
  now: () => Date.now(),
  onCredit: async (url) => {
    await persistStay();
    const tab = await tabForUrl(url);
    // Full page metadata only when the player opted in to Sharper sorting; it is
    // scored on the device, voted on and discarded (ADR-0135).
    const full = tab ? await readFullPageSignals(tab.tabId, snapshotStore) : null;
    const signals = full ?? (tab?.title !== undefined ? titleOnlySignals(tab.title) : null);
    let site = await classifySiteOnDevice(url, {
      store: snapshotStore,
      signals,
      useVotes: false,
    });
    if (!site) {
      return;
    }
    if (site.tier === "wilds" && signals) {
      const { model } = await loadSortingAssets();
      await recordVisitVote(snapshotStore, url, site.domain, signals, model, Date.now()).catch(
        () => undefined,
      );
      site = (await classifySiteOnDevice(url, { store: snapshotStore, signals })) ?? site;
    }
    await creditVisit(snapshotStore, site, Date.now());
    const denKey =
      site.tier === "curated"
        ? site.domain
        : ((await cachedDenInfo(snapshotStore, site.domain))?.key ?? null);
    if (denKey) {
      const stay = dwell.current();
      const stayedMs = stay ? Date.now() - stay.since : 0;
      await creditVillageVisit(snapshotStore, denKey, Date.now(), stayedMs).catch(() => undefined);
    }
    await recordVisit(site);
  },
});

function persistStay(): Promise<void> {
  if (!stayStore) {
    return Promise.resolve();
  }
  const stay = dwell.current();
  return stay ? stayStore.set(STAY_KEY, stay) : stayStore.remove(STAY_KEY);
}

// Focus is unknown until the first focus event; until then the active tab counts.
let focusedWindowId: number | null = null;
let restored: Promise<void> | null = null;

function restoreStay(): Promise<void> {
  restored ??= (async () => {
    const saved = (await stayStore?.get(STAY_KEY)) as ReturnType<typeof dwell.current> | undefined;
    if (saved && typeof saved.tabId === "number" && typeof saved.url === "string") {
      dwell.restore(saved);
    }
  })().catch(() => undefined);
  return restored;
}

function snapshotOf(tab: chrome.tabs.Tab): TabSnapshot | null {
  if (typeof tab.id !== "number") {
    return null;
  }
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    pendingUrl: tab.pendingUrl,
    status: tab.status,
    title: tab.title,
    active: tab.active,
    incognito: tab.incognito,
  };
}

async function observeTab(tab: chrome.tabs.Tab): Promise<void> {
  await restoreStay();
  if (!tab.active || (focusedWindowId !== null && tab.windowId !== focusedWindowId)) {
    return;
  }
  dwell.focus(snapshotOf(tab));
  await persistStay();
  // A backup wake-up in case this worker is suspended before the timer fires.
  if (dwell.current() && !dwell.current()?.credited) {
    await chrome.alarms.create(VISIT_ALARM, { when: Date.now() + 30_000 });
  }
}

async function observeFocusedWindow(windowId: number): Promise<void> {
  await restoreStay();
  focusedWindowId = windowId === chrome.windows.WINDOW_ID_NONE ? -1 : windowId;
  if (focusedWindowId === -1) {
    dwell.focus(null);
    await persistStay();
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  if (tab) {
    await observeTab(tab);
  }
}

chrome.windows.onFocusChanged.addListener((windowId) => {
  void observeFocusedWindow(windowId).catch(() => undefined);
});

// Sets a tab's badge from its URL, classified on the device (ADR-0024). A wild
// site's den key is looked up in the device's own cache (ADR-0043). Only the
// public den snapshot is ever fetched; the URL itself never leaves the browser.
async function updateTabBadge(
  tabId: number,
  url: string | undefined,
  title?: string | undefined,
): Promise<void> {
  const site = url ? await classifySiteOnDevice(url, { store: snapshotStore, title }) : null;
  // Local cache only: a tab change never fetches map data (ADR-0132 §2.6).
  const snapshot = site ? await readStoredSnapshot(snapshotStore) : null;
  const badge = await siteBadge(snapshotStore, site, snapshot);
  const control = site ? await readStoredControl(snapshotStore) : null;
  const controlTitle = badgeControlTitle(control, site?.biome ?? null);
  const tooltip = controlTitle ? `Wildweb · ${controlTitle}` : "Wildweb";
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color }),
    chrome.action.setTitle({ tabId, title: tooltip }),
  ]);
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then(async (tab) => {
      if (tab.incognito) {
        return;
      }
      await observeTab(tab);
      await updateTabBadge(tabId, tab.url, tab.title);
    })
    .catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.incognito) {
    return;
  }
  // Title changes matter too: an error page is told apart by its title.
  if (
    changeInfo.url !== undefined ||
    changeInfo.status !== undefined ||
    changeInfo.title !== undefined
  ) {
    void observeTab(tab).catch(() => undefined);
  }
  if (
    changeInfo.url === undefined &&
    changeInfo.status !== "complete" &&
    changeInfo.title === undefined
  ) {
    return;
  }
  void updateTabBadge(tabId, tab.url, tab.title).catch(() => undefined);
});

function ensureDenSnapshotAlarm(): Promise<void> {
  return chrome.alarms.create(DEN_SNAPSHOT_ALARM, { periodInMinutes: 10 }).then(() => undefined);
}

function setPlaceholderBadge(): Promise<void> {
  return Promise.all([
    chrome.action.setBadgeText({ text: BADGE_PLACEHOLDER_TEXT }),
    chrome.action.setBadgeBackgroundColor({ color: BADGE_PLACEHOLDER_COLOR }),
  ]).then(() => undefined);
}

function ensureHeartbeatAlarm(): Promise<void> {
  return chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 15 }).then(() => undefined);
}

function showPlaceholderNotification(): Promise<string> {
  return chrome.notifications.create(WELCOME_NOTIFICATION, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icon-128.png"),
    title: "Wildweb",
    message: `Wildweb is ready. Open the ${panelLabel(panelKind)} from the toolbar to begin.`,
  });
}

chrome.notifications.onButtonClicked.addListener((id) => {
  void openRetake(id);
});

chrome.notifications.onClicked.addListener((id) => {
  void openRetake(id);
});

chrome.runtime.onInstalled.addListener((details) => {
  void enablePanelOnActionClick(panelHost).catch(() => undefined);
  void setPlaceholderBadge();
  void ensureHeartbeatAlarm();
  void ensureDenSnapshotAlarm();
  void showPlaceholderNotification();
  // First install only (O8): one welcome page, no new permission. Updates
  // never reopen it; the notification stays as a backup either way.
  if (details.reason === "install") {
    void chrome.tabs
      .create({ url: chrome.runtime.getURL("hub.html#welcome") })
      .catch(() => undefined);
  }
});

chrome.runtime.onStartup.addListener(() => {
  void ensureHeartbeatAlarm();
  void ensureDenSnapshotAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === DEN_SNAPSHOT_ALARM) {
    void refreshDenSnapshot()
      .then(() => checkDenFlips(notifyDeps))
      .catch(() => undefined);
    return;
  }
  if (alarm.name === VISIT_ALARM) {
    void restoreStay()
      .then(() => dwell.check())
      .catch(() => undefined);
    return;
  }
  if (alarm.name === KO_RECOVERY_ALARM) {
    void handleRecoveryAlarm().catch(() => undefined);
    return;
  }
  if (alarm.name !== HEARTBEAT_ALARM) {
    return;
  }
  void setPlaceholderBadge();
});
