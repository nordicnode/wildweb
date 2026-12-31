// Derives the Firefox (AMO) manifest from the shared Chrome/Edge manifest in
// extension/public/manifest.json (ADR-0032). The JavaScript bundle is identical for
// every browser; only manifest.json differs. Used by the Vite build
// (WILDWEB_BROWSER=firefox), by scripts/package-extension.ts and by the tests.
//
// Plain TypeScript with no dependencies beyond node:crypto, so Node 24's type
// stripping can import it from the packaging script.

import { createHash } from "node:crypto";

/**
 * The stable Gecko add-on id. AMO requires an explicit id for Manifest V3 and it
 * must never change after the first upload: Firefox derives the sign-in redirect
 * host from it (see firefoxRedirectHost), and AMO ties the listing to it.
 */
export const FIREFOX_EXTENSION_ID = "wildweb@nordicnode";

/**
 * Firefox 140 (ESR) is the first desktop release with the built-in data collection
 * consent prompt, so no custom consent screen is needed for older versions.
 */
export const FIREFOX_MIN_VERSION = "140.0";

/**
 * What leaves the browser, in AMO's taxonomy (docs/privacy-policy-draft.md):
 * - authenticationInfo: the player signs in (Supabase OAuth) to an account-based game.
 * - personallyIdentifyingInfo: Supabase Auth stores the account email from Google/GitHub.
 * - browsingActivity: the den key (curated domain or peppered hash) of a site the
 *   player clicks an action on. Never sent in the background.
 * All three are needed to play, so they are "required"; nothing is optional.
 */
export const FIREFOX_DATA_COLLECTION = {
  required: ["authenticationInfo", "personallyIdentifyingInfo", "browsingActivity"],
} as const;

/** Chrome-only permissions Firefox does not know; it warns on unknown ones. */
const CHROME_ONLY_PERMISSIONS = new Set(["sidePanel"]);

/** Chrome/Edge-only top-level keys that Firefox ignores with a warning. */
const CHROME_ONLY_KEYS = ["minimum_chrome_version", "side_panel", "key", "update_url"];

/**
 * Optional "Sharper sorting" permissions (ADR-0131), left out of the Firefox build
 * until site sorting S3 adds the opt-in there too: nothing requests them yet, and
 * Firefox lists optional host access in its own install flow.
 */
const CHROME_ONLY_OPTIONAL_KEYS = ["optional_permissions", "optional_host_permissions"];

type Json = Record<string, unknown>;

function asRecord(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Base manifest is missing ${what}`);
  }
  return value as Json;
}

/**
 * Returns the Firefox manifest for a Chrome/Edge MV3 manifest:
 * - background.service_worker becomes an event page (background.scripts), same file;
 * - side_panel becomes sidebar_action with the same page (Firefox has no sidePanel API);
 * - the sidePanel permission and Chrome-only keys are dropped; every other permission,
 *   the incognito setting and the absence of host permissions are kept as they are;
 * - browser_specific_settings.gecko carries the id, minimum version and data collection.
 */
export function toFirefoxManifest(base: Json): Json {
  if (base.manifest_version !== 3) {
    throw new Error("Base manifest must be Manifest V3");
  }
  const sidePanel = asRecord(base.side_panel, "side_panel");
  const panelPath = sidePanel.default_path;
  if (typeof panelPath !== "string" || panelPath.length === 0) {
    throw new Error("Base manifest is missing side_panel.default_path");
  }
  const background = asRecord(base.background, "background");
  const worker = background.service_worker;
  if (typeof worker !== "string" || worker.length === 0) {
    throw new Error("Base manifest is missing background.service_worker");
  }
  const action = base.action === undefined ? {} : asRecord(base.action, "action");
  const icons = base.icons === undefined ? {} : asRecord(base.icons, "icons");

  const out: Json = {};
  for (const [key, value] of Object.entries(base)) {
    if (!CHROME_ONLY_KEYS.includes(key) && !CHROME_ONLY_OPTIONAL_KEYS.includes(key)) {
      out[key] = structuredClone(value);
    }
  }
  if (Array.isArray(base.permissions)) {
    out.permissions = base.permissions.filter(
      (permission) => typeof permission === "string" && !CHROME_ONLY_PERMISSIONS.has(permission),
    );
  }
  out.background = {
    scripts: [worker],
    ...(background.type === undefined ? {} : { type: background.type }),
  };
  const sidebar: Json = {
    default_panel: panelPath,
    default_title: typeof action.default_title === "string" ? action.default_title : base.name,
    open_at_install: true,
  };
  if (typeof icons["128"] === "string") {
    sidebar.default_icon = icons["128"];
  }
  out.sidebar_action = sidebar;
  out.browser_specific_settings = {
    gecko: {
      id: FIREFOX_EXTENSION_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: structuredClone(FIREFOX_DATA_COLLECTION),
    },
  };
  return out;
}

/**
 * The host Firefox's identity.getRedirectURL() returns for an add-on id:
 * https://<sha1-hex of the id>.extensions.allizom.org/ (Firefox
 * toolkit/components/extensions/child/ext-identity.js). Supabase's redirect
 * allow-list needs https://<this host>/**.
 */
export function firefoxRedirectHost(extensionId: string = FIREFOX_EXTENSION_ID): string {
  const hash = createHash("sha1").update(extensionId, "utf8").digest("hex");
  return `${hash}.extensions.allizom.org`;
}
