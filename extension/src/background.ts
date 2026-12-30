const HEARTBEAT_ALARM = "wildweb-heartbeat";
const WELCOME_NOTIFICATION = "wildweb-welcome";
const BADGE_PLACEHOLDER_TEXT = "WW";
const BADGE_PLACEHOLDER_COLOR = "#4b5563";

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
  void showPlaceholderNotification();
});

chrome.runtime.onStartup.addListener(() => {
  void ensureHeartbeatAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== HEARTBEAT_ALARM) {
    return;
  }
  void setPlaceholderBadge();
});
