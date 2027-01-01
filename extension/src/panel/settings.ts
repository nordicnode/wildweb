import { resetOnboarding } from "../onboarding";
import { type Settings, updateSettings } from "../settings";
import { removeSharperSortingPermission, requestSharperSortingPermission } from "../site-sorting";
import { clearVisitedPlaces } from "../visited-places";
import { EVENT_CREDITS } from "../world";
import {
  actionButton,
  applySettings,
  brandLockup,
  changeSetting,
  el,
  localStore,
  openOnboarding,
  render,
  state,
} from "./core";
import { signOutButton } from "./sign-out";
/** Privacy policy URL, set before the public listing (docs/privacy-policy-draft.md). */
export const PRIVACY_POLICY_URL = "";

export function toggleRow(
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

export function setSharperSorting(checked: boolean): void {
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

export function renderSettings(root: HTMLElement): void {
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
  // The visited-places list (ADR-0077) lives only on this device; this empties it.
  const forget = actionButton("Forget my visited places", { action: "forget-visited" }, () => {
    void clearVisitedPlaces(localStore)
      .then(() => {
        forget.textContent = "Visited places forgotten";
        forget.disabled = true;
      })
      .catch(() => undefined);
  });
  section.append(
    forget,
    el("p", {
      text: "Sites you visit appear as places on your own map. The list stays on this device and is never sent.",
      data: { visitedHint: "" },
    }),
  );
  if (state.me) {
    section.append(signOutButton());
  }
  section.append(el("h2", { text: "About" }));
  const about = el("div", { className: "about-logo" });
  about.append(brandLockup());
  section.append(about);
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
