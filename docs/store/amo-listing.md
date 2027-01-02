# Firefox Add-ons (AMO) listing draft (v0.1 closed alpha)

Draft text for addons.mozilla.org. Nothing here has been submitted; submitting is Mikey's call (ADR-0032). AMO facts checked 2026-12-30 against Mozilla's docs: built-in data consent <https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/>, `browser_specific_settings` <https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings>, source code submission <https://extensionworkshop.com/documentation/publish/source-code-submission/>. Every privacy answer below must stay consistent with `docs/privacy-policy-draft.md`, `extension/build/firefox-manifest.ts` and the code on `main`; change them together.

Before you submit, do DEPLOY.md steps 1 to 8b so sign-in works for the reviewers.

## Package

- Upload: `dist/wildweb-extension-v<version>-firefox.zip` from `pnpm package:extension` (never an `-unconfigured` zip, never the Edge or Chrome zip).
- Add-on id: `wildweb@nordicnode` (manifest `browser_specific_settings.gecko.id`). It must never change: AMO ties the listing to it and Firefox derives the sign-in redirect address from it.
- Minimum Firefox: 140.0 (desktop). Firefox for Android is not supported (no sidebar there); leave Android unticked.
- Distribution: **On your own** (unlisted, signed `.xpi` for testers) during the closed alpha; **On this site** (listed) at launch.
- Check first with `pnpm lint:firefox`: 0 errors. Expected warnings (reviewed in ADR-0032): `sidePanel.setPanelBehavior` unsupported (feature-detected, never called in Firefox), `innerHTML` assignments inside the bundled PixiJS library (Hub map), and the Firefox-for-Android minimum-version notice.

## Data collection (manifest, shown by Firefox at install)

Declared in `browser_specific_settings.gecko.data_collection_permissions`, all **required** (the game cannot be played without them), nothing optional:

| AMO data type | Why, matching the privacy policy |
|---|---|
| `authenticationInfo` | Wildweb is an account-based game: players sign in with GitHub or Google through Supabase Auth, and the extension keeps the game session tokens. Passwords are never seen. |
| `personallyIdentifyingInfo` | Supabase Auth stores the account email address from the sign-in provider; the profile stores a display name. |
| `browsingActivity` | When the player presses an action (Scout, Guard, Catch, Challenge or Cleanse) on a site, that site's den key is sent: the domain for about 1,000 curated popular sites, otherwise a peppered hash of the domain plus its coarse biome. Only on that click; never in the background, never a list of visited pages. |

Not collected: website content, website activity, search terms, bookmarks, location, health, financial, personal communications, technical and interaction data. No analytics.

## Listing fields

- **Name**: `Wildweb` (from the manifest).
- **Summary** (max 250 characters; this is 74): `The internet has gone wild. Claim dens across the web with your creatures.`
- **Categories**: Games & Entertainment.
- **Tags**: games, entertainment.
- **Support email**: a support address Mikey reads (placeholder, ADR-0602; Mikey decided not to publish a personal address, so fill this in once a dedicated support address exists. The privacy policy sends deletion requests to it).
- **Support website**: optional; leave empty while the repo is private.
- **License**: All Rights Reserved (the code is private), unless Mikey chooses otherwise.
- **Privacy policy**: required because the add-on transmits data. Paste the full text of `docs/privacy-policy-draft.md` (AMO hosts it; no public URL needed), once Mikey approves it.
- **Experimental**: tick during the alpha.
- **Description**: reuse the Edge description from `docs/store/edge-listing.md`, replacing "side panel" with "sidebar" and "InPrivate windows" with "private windows".
- **Screenshots**: the sidebar signed out, tribe pick, starter hatch, scouting a den, the Hub map. The 1280×800 captures and their status are listed in `images/README.md` (ADR-0603).

## Permissions (AMO shows them from the manifest)

`activeTab`, `tabs`, `identity`, `storage`, `alarms`, `notifications`: the shared set minus Chrome's `sidePanel` (Firefox's `sidebar_action` needs no permission). No required host permissions, no content scripts, `incognito: not_allowed`. Optional `scripting` and `<all_urls>` are requested only when the player turns on Sharper sorting, to read page metadata on the device and discard it. Justifications are the same as the Edge table in `docs/store/edge-listing.md`.

## Source code (AMO asks because the package is bundled with Vite)

Answer **yes** to "Do you use minifiers, bundlers or similar tools?" and upload a source zip of the exact commit you packaged:

```bash
git archive --format=zip -o dist/wildweb-source-v<version>.zip HEAD
```

Paste this into the reviewer build instructions:

```
Requirements: Node 24+, pnpm (corepack enable). Linux or macOS.
1. Unzip, then at the repo root: pnpm install --frozen-lockfile
2. Create .env.production at the repo root with the four public build values
   (they are public: they are visible in the shipped bundle):
     VITE_SUPABASE_URL=<value>
     VITE_SUPABASE_ANON_KEY=<value>
     VITE_API_URL=<value>
     VITE_TURNSTILE_SITE_KEY=<value>
3. pnpm package:extension
4. Compare dist/wildweb-extension-v<version>-firefox.zip (or extension/dist/ plus the
   Firefox manifest) with the uploaded package. Every file except manifest.json is the
   Vite output of extension/src; manifest.json is generated from
   extension/public/manifest.json by extension/build/firefox-manifest.ts.
Third-party code: PixiJS (pixi.js on npm, MIT) for the Hub map, bundled by Vite.
```

Fill in the four values from your `.env.production` (never the Supabase secret key; `pnpm package:extension` refuses it anyway).

## Notes to reviewer (paste at submit time)

```
Wildweb is a browser game in the sidebar. Click the Wildweb toolbar button to open it.
Sign in with GitHub (any account works) and complete the one-time Cloudflare Turnstile
check, pick a tribe and hatch a starter. Open any normal website and press Scout.
"Open the Hub" opens the world map in a tab.
The tab address is classified on the device only; only the den key of a site the player
acts on is sent, on that click. No content scripts, no host permissions, no remote code
(Turnstile runs on our server's page in the identity sign-in window, not in the add-on).
```
