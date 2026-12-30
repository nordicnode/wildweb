// Thin adapter for the few extension APIs that differ between Chrome/Edge and
// Firefox (ADR-0032). Everything else (storage, tabs, action badges, alarms,
// notifications, identity) is the same `chrome.*` promise API in both: Firefox
// supports promises on the `chrome` namespace in Manifest V3 since Firefox 106.
//
// The bundle is identical for every browser, so the choice is made at runtime by
// feature detection, never by a build flag.

/** Chrome/Edge side panel API (Chrome 114+). Firefox has none. */
export interface SidePanelApi {
  setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
}

/** Firefox sidebar API (sidebar_action). Chrome has none. */
export interface SidebarActionApi {
  open(): Promise<void>;
  toggle?(): Promise<void>;
}

export interface PanelHost {
  sidePanel?: SidePanelApi | undefined;
  sidebarAction?: SidebarActionApi | undefined;
  action: { onClicked: { addListener(callback: () => void): void } };
}

/** Which panel the toolbar button opens in this browser. */
export type PanelKind = "side-panel" | "sidebar" | "none";

export function detectPanelKind(host: Pick<PanelHost, "sidePanel" | "sidebarAction">): PanelKind {
  if (host.sidePanel && typeof host.sidePanel.setPanelBehavior === "function") {
    return "side-panel";
  }
  if (host.sidebarAction && typeof host.sidebarAction.open === "function") {
    return "sidebar";
  }
  return "none";
}

/** How the player names the panel in this browser, for user-facing text. */
export function panelLabel(kind: PanelKind): string {
  return kind === "sidebar" ? "sidebar" : "side panel";
}

interface ExtensionGlobals {
  chrome?: unknown;
  browser?: unknown;
}

/**
 * Reads the panel APIs from the running browser. Firefox exposes sidebarAction on
 * `browser` (and usually on `chrome` too); Chrome exposes sidePanel on `chrome`.
 */
export function resolvePanelHost(globals: ExtensionGlobals = globalThis): PanelHost {
  const chromeNs = (globals.chrome ?? {}) as Partial<PanelHost>;
  const browserNs = (globals.browser ?? {}) as Partial<PanelHost>;
  const action = chromeNs.action ?? browserNs.action;
  if (!action) {
    throw new Error("The extension action API is unavailable");
  }
  return {
    sidePanel: chromeNs.sidePanel ?? browserNs.sidePanel,
    sidebarAction: browserNs.sidebarAction ?? chromeNs.sidebarAction,
    action,
  };
}

/**
 * Wires the toolbar button to the panel. Call once at the top level of the
 * background script, so Firefox's event page re-registers the listener every time
 * it wakes.
 *
 * - Chrome/Edge: nothing to register; the browser opens the side panel itself
 *   once enablePanelOnActionClick has run.
 * - Firefox: action.onClicked toggles the sidebar. sidebarAction.open/toggle only
 *   work inside a user-action handler, so the call happens synchronously in the
 *   listener with no await before it.
 */
export function registerPanelOpener(host: PanelHost): PanelKind {
  const kind = detectPanelKind(host);
  if (kind === "sidebar") {
    const sidebar = host.sidebarAction as SidebarActionApi;
    host.action.onClicked.addListener(() => {
      const opening = typeof sidebar.toggle === "function" ? sidebar.toggle() : sidebar.open();
      void opening.catch(() => undefined);
    });
  }
  return kind;
}

/** Chrome/Edge: make the toolbar button open the side panel. A no-op in Firefox. */
export function enablePanelOnActionClick(host: PanelHost): Promise<void> {
  if (detectPanelKind(host) !== "side-panel") {
    return Promise.resolve();
  }
  return (host.sidePanel as SidePanelApi).setPanelBehavior({ openPanelOnActionClick: true });
}
