import { classifySite } from "@wildweb/shared";
import { createApiClient } from "./api";
import { readExtensionConfig } from "./config";
import { loadDenSnapshot, siteBadge } from "./dens";
import { createVisitRecorder } from "./fog";
import { checkDenFlips, checkRecoveries, KO_RECOVERY_ALARM, type NotifyEvent } from "./notify";
import {
  enablePanelOnActionClick,
  panelLabel,
  registerPanelOpener,
  resolvePanelHost,
} from "./platform";
import { createChromeKeyValueStore } from "./session";

const HEARTBEAT_ALARM = "wildweb-heartbeat";
const WELCOME_NOTIFICATION = "wildweb-welcome";
const BADGE_PLACEHOLDER_TEXT = "WW";
const BADGE_PLACEHOLDER_COLOR = "#4b5563";
const DEN_SNAPSHOT_ALARM = "wildweb-den-snapshot";

const config = readExtensionConfig();

// Toolbar button -> panel: Chrome/Edge side panel or Firefox sidebar (ADR-0032).
// Registered at the top level so Firefox's event page re-adds it on every wake.
const panelHost = resolvePanelHost();
const panelKind = registerPanelOpener(panelHost);

// Refreshes the public den-owner snapshot. The request carries no URL, no tab
// data and no token, so it reveals nothing about browsing (ADR-0021).
function refreshDenSnapshot(): Promise<void> {
  if (!config.apiUrl) {
    return Promise.resolve();
  }
  const api = createApiClient({
    apiUrl: config.apiUrl,
    auth: { ensureAccessToken: async () => null, refresh: async () => null },
  });
  return loadDenSnapshot({
    store: createChromeKeyValueStore(chrome.storage.local),
    fetchSnapshot: async () => (await api.getDenSnapshot()).dens,
    now: () => Date.now(),
    force: true,
  }).then(() => undefined);
}

const snapshotStore = createChromeKeyValueStore(chrome.storage.local);

// Optional notifications (ADR-0036): only from the snapshot just fetched and the
// KO end times the panel saved; the settings toggle and caps live in notify.ts.
function showNotification(event: NotifyEvent): Promise<string> {
  return chrome.notifications.create(`wildweb-${event.kind}-${Date.now()}`, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icon-128.png"),
    title: event.title,
    message: event.message,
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
// site's den spot, kept only in chrome.storage.local as a bitset of map cells.
const recordVisit = createVisitRecorder(snapshotStore);

// Sets a tab's badge from its URL, classified on the device (ADR-0024); wild sites
// are hashed to their den key locally (ADR-0027). Only the public den snapshot is
// ever fetched; the URL itself never leaves the browser.
async function updateTabBadge(tabId: number, url: string | undefined): Promise<void> {
  const site = url ? classifySite(url) : null;
  if (site) {
    void recordVisit(site).catch(() => undefined);
  }
  const snapshot =
    site && config.apiUrl
      ? await loadDenSnapshot({
          store: snapshotStore,
          fetchSnapshot: async () =>
            (
              await createApiClient({
                apiUrl: config.apiUrl,
                auth: { ensureAccessToken: async () => null, refresh: async () => null },
              }).getDenSnapshot()
            ).dens,
          now: () => Date.now(),
        })
      : null;
  const badge = await siteBadge(site, snapshot);
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color }),
  ]);
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((tab) => (tab.incognito ? undefined : updateTabBadge(tabId, tab.url)))
    .catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.incognito || (changeInfo.url === undefined && changeInfo.status !== "complete")) {
    return;
  }
  void updateTabBadge(tabId, tab.url).catch(() => undefined);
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

chrome.runtime.onInstalled.addListener(() => {
  void enablePanelOnActionClick(panelHost).catch(() => undefined);
  void setPlaceholderBadge();
  void ensureHeartbeatAlarm();
  void ensureDenSnapshotAlarm();
  void showPlaceholderNotification();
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
  if (alarm.name === KO_RECOVERY_ALARM) {
    void handleRecoveryAlarm().catch(() => undefined);
    return;
  }
  if (alarm.name !== HEARTBEAT_ALARM) {
    return;
  }
  void setPlaceholderBadge();
});
