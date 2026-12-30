import { describe, expect, it, vi } from "vitest";
import {
  detectPanelKind,
  enablePanelOnActionClick,
  type PanelHost,
  panelLabel,
  registerPanelOpener,
  resolvePanelHost,
} from "../src/platform";

function fakeAction() {
  const listeners: Array<() => void> = [];
  return {
    listeners,
    action: { onClicked: { addListener: (callback: () => void) => listeners.push(callback) } },
  };
}

describe("panel adapter (ADR-0032)", () => {
  it("Chrome/Edge: lets the browser open the side panel and adds no click handler", async () => {
    const { listeners, action } = fakeAction();
    const setPanelBehavior = vi.fn(async () => undefined);
    const host: PanelHost = { sidePanel: { setPanelBehavior }, action };

    expect(registerPanelOpener(host)).toBe("side-panel");
    expect(listeners).toHaveLength(0);
    await enablePanelOnActionClick(host);
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
  });

  it("Firefox: the toolbar click toggles the sidebar synchronously (user gesture kept)", async () => {
    const { listeners, action } = fakeAction();
    const calls: string[] = [];
    const host: PanelHost = {
      sidebarAction: {
        open: async () => {
          calls.push("open");
        },
        toggle: () => {
          calls.push("toggle");
          return Promise.resolve();
        },
      },
      action,
    };

    expect(registerPanelOpener(host)).toBe("sidebar");
    expect(listeners).toHaveLength(1);
    listeners[0]?.();
    // Called inside the handler before any await, or Firefox refuses it.
    expect(calls).toEqual(["toggle"]);
    await expect(enablePanelOnActionClick(host)).resolves.toBeUndefined();
  });

  it("Firefox without toggle falls back to open and swallows a refusal", () => {
    const { listeners, action } = fakeAction();
    const open = vi.fn(() => Promise.reject(new Error("not a user action")));
    registerPanelOpener({ sidebarAction: { open }, action });
    expect(() => listeners[0]?.()).not.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("detects the panel from the real browser globals", () => {
    const { action } = fakeAction();
    const sidebarAction = { open: async () => undefined };
    // Firefox: sidebarAction on `browser`, no sidePanel anywhere.
    const firefox = resolvePanelHost({ chrome: { action }, browser: { action, sidebarAction } });
    expect(detectPanelKind(firefox)).toBe("sidebar");
    // Chrome 116+: sidePanel on `chrome`, no `browser` namespace before 148.
    const chrome = resolvePanelHost({
      chrome: { action, sidePanel: { setPanelBehavior: async () => undefined } },
    });
    expect(detectPanelKind(chrome)).toBe("side-panel");
    expect(detectPanelKind({})).toBe("none");
    expect(() => resolvePanelHost({})).toThrow(/action/);
  });

  it("names the panel the way each browser does", () => {
    expect(panelLabel("side-panel")).toBe("side panel");
    expect(panelLabel("sidebar")).toBe("sidebar");
  });
});
