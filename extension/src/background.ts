import { createApiClient } from "./api";
import { readExtensionConfig } from "./config";
import { loadDenSnapshot } from "./dens";
import { createChromeKeyValueStore } from "./session";

const HEARTBEAT_ALARM = "wildweb-heartbeat";
const WELCOME_NOTIFICATION = "wildweb-welcome";
const BADGE_PLACEHOLDER_TEXT = "WW";
const BADGE_PLACEHOLDER_COLOR = "#4b5563";
const DEN_SNAPSHOT_ALARM = "wildweb-den-snapshot";

const config = readExtensionConfig();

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
    message: "Wildweb is ready. Open the side panel from the toolbar to begin.",
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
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
    void refreshDenSnapshot().catch(() => undefined);
    return;
  }
  if (alarm.name !== HEARTBEAT_ALARM) {
    return;
  }
  void setPlaceholderBadge();
});
