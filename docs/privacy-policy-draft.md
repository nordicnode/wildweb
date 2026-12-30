# Wildweb privacy policy (draft, v0.1)

Status: draft for the v0.1 store submissions (Microsoft Edge Add-ons and Firefox Add-ons now, Chrome Web Store later; ADR-0026, ADR-0032). This describes what the extension and server actually do in the code on `main`; update it in the same PR as any change to data collection, permissions or endpoints.

Plain-English summary: Wildweb does not collect your browsing history, page content, or the sites you visit in the background. The only thing that can leave your device is the domain of the current site, and only when you click a button in the side panel to act on that site.

## Rule 3, line by line

The build plan's privacy rule ([docs/PLAN.md](PLAN.md), rule 3) has seven commitments. Each maps to a section below:

| Rule 3 commitment | Where it is honoured |
|---|---|
| Nothing about browsing leaves the device unless the player clicks to act on the current site | "The one thing that is sent" |
| No history reading | "What never leaves your device" |
| No background URL collection | "What never leaves your device", "The toolbar badge" |
| No page content | "What never leaves your device" |
| Domain-to-biome lookup runs locally from a bundled list | "The one thing that is sent", ADR-0007 |
| Incognito excluded | "What never leaves your device" |
| Permissions: activeTab, tabs, identity, storage, sidePanel, alarms, notifications — no `<all_urls>` | "Extension permissions and why each is needed" |

## What the game stores (on the server)

When you sign in (Supabase Auth with Google or GitHub), Supabase Auth stores your account email address and the identity link from the OAuth provider. Game data lives in Supabase Postgres and is written only by our Cloudflare Worker:

- **Profile**: display name, chosen tribe, when the tribe was picked, when your starter creature hatched, your energy count and the timestamp it was last updated.
- **Creatures**: species, stats (Vigor, Bite, Guard, Wits), care level and care date, status (home, posted, KO), KO recovery time, creation time.
- **Rate limiting**: a per-minute action counter keyed by your account id in Supabase Postgres, used only to throttle actions and deleted after about an hour.

No browsing data — no visited URLs, no page content, no history — is stored in these tables.

## What never leaves your device

- **No history reading.** The extension never requests or uses the browser's history API and has no `history` permission. The `tabs` permission is used only to see the address of the tab you are on, on your device (see below).
- **No background URL collection.** The extension does not request `host_permissions`, has no content scripts, and does not ask for `<all_urls>`. It reads the address of the tab you are on to show its biome and badge, processes it on your device, and never uploads it in the background.
- **No page content.** The extension cannot read the text, forms, images or DOM of pages you visit.
- **No incognito.** The extension does not request incognito access; Chrome does not load it in Incognito windows unless you personally turn on "Allow in Incognito". Wildweb is not meant to be used there.

## The one thing that is sent

When you open the side panel on a site and click an action (Scout, Guard, Catch, Challenge, Cleanse, or any future action on that site), the extension sends that site's den key to our Worker API together with your request, so the server knows which den you are acting on. Nothing about the site is sent before that click, and no other page details are included.

- **Curated popular sites** (the bundled `data/domains.json` list, about 1,000 well-known sites) are sent by their registrable domain, for example `github.com`.
- **Every other site** is sent only as `wilds:<biome>:<hash>`, where the hash is a SHA-256 of a fixed public value (the "pepper") plus the site's registrable domain, computed on your device (ADR-0027). The server stores that key, never the domain. Honest caveat: the pepper ships inside the extension, so it is not a secret. It stops someone from looking keys up in a ready-made table of domain hashes, but anyone with the extension could hash a list of candidate domains and see whether one matches a den key. The coarse biome in the key (one of six) is visible too.

- **Wild encounters are computed locally.** Whether a creature appears on a site is worked out on your device from your player id, the site's den key and the current hour (ADR-0030); seeing one sends nothing. Only pressing **Catch** sends the den key (and the hour it appeared). The server keeps that catch attempt, linked to your account, for at most 48 hours to enforce one attempt per creature and the daily limit, then deletes it; your dex keeps only which species you have seen and caught, not where.
- **Domain-to-biome lookup is local.** The list mapping domains to biomes ships inside the extension bundle (`data/domains.json`); the lookup happens on your device.
- **The toolbar badge** reads a cached den-owner snapshot that the extension fetches every ~10 minutes. That request does not include the current URL or domain; the cached snapshot (den keys and owning tribes, only for dens that are currently held) is matched against the current site's den key, computed locally. The badge therefore lags the server by design.
- **The world clock and weather** come from a public "world pulse" the extension fetches about once an hour (`GET /world`). The request carries no URL, domain, account token or anything about you; it only returns the hour's random world seed and the shared Blight map. Time of day is computed on your device from the clock.
- **The Blight.** Whether the site you are on is Blighted is worked out on your device from the world pulse. Pressing **Cleanse** sends that site's den key and its map cell; striking a Blight Heart sends only the heart's number. The server keeps weekly totals of your cleanses and heart damage (not which sites) for eight weeks.
- **Game settings and notification bookkeeping stay on your device.** Your settings, whether you have seen the intro, the recovery times of your resting creatures and the names of up to 20 sites where you guarded a den (so a notification can say which den was taken) are saved only in `chrome.storage.local`, never sent, cleared when you sign out (except settings and the intro flag) and deleted when you uninstall.
- **The Hub map's fog of war stays on your device.** When you visit a site, the extension reveals a patch of the Hub's world map around that site's spot. Only the revealed map squares are saved, as a small fixed-size grid in `chrome.storage.local` (well under 1 KB): no addresses, domains, times or visit list. It is never sent anywhere, and uninstalling the extension deletes it.
- **Signing in sends no browsing data.** When you click a sign-in button, the extension opens Supabase Auth (Google or GitHub) and calls our Worker API with your account token to load your profile. It sends only what is needed for sign-in and game setup: no current URL, hostname or page content. Before you click anything on a fresh install, the side panel makes no network request at all.
- **Human verification at signup.** Turnstile runs on a small verification page served by our Worker and opened in Chrome's sign-in window; it loads Cloudflare's Turnstile widget on that web page, not inside the extension bundle, and no browsing data is passed to it.

## Extension permissions and why each is needed

The manifest requests exactly seven permissions — `activeTab`, `tabs`, `identity`, `storage`, `sidePanel`, `alarms`, `notifications` — and no host permissions. The extension does not run in incognito windows. A manifest test fails if the set changes or if `host_permissions`/`content_scripts` appear. The `identity` permission was added on 2026-12-30 (ADR-0020) for sign-in. The `tabs` permission was added on 2026-12-30 (ADR-0024) so any site can be part of the game: the extension reads the address of the tab you are on, works out its biome on your device and updates the toolbar badge. Addresses are never stored remotely or sent anywhere; only the site you act on is sent when you click an action.

| Permission | Why it is needed |
|---|---|
| `tabs` | See which site the current tab is on, to show its biome and den owner on the badge. Processed on your device only. |
| `activeTab` | Read the current tab's hostname while the side panel is open, to show the current site and to identify the site you clicked an action on. Grants access only to the active tab, only after you interact with the extension. |
| `identity` | Open Chrome's sign-in window for Supabase OAuth (Google or GitHub) and the Turnstile verification page. It does not read your Chrome profile or browsing data. |
| `storage` | Save your game sign-in state (the short-lived access token in `chrome.storage.session`, the refresh token in `chrome.storage.local`), the cached den-owner snapshot, the current hour's world pulse, and the Hub map's revealed squares (a fixed-size grid with no site names). |
| `sidePanel` | Open the game in Chrome's side panel. |
| `alarms` | Run the service worker's 15-minute heartbeat to refresh the badge and later to check server state. |
| `notifications` | Send the welcome notification on install and, if you leave them on in Settings, a few game notifications (a den you guarded was taken, a creature has recovered). They are worked out on your device from the public den list and your own creatures' recovery times; no extra data is sent. |

There is no `<all_urls>`, no `host_permissions`, and no content scripts in v0.1.

### Firefox

The Firefox version (ADR-0032) runs the same code with the same permissions except `sidePanel`, which Firefox does not have: the game opens in Firefox's sidebar instead, which needs no permission. It does not run in private windows. Firefox shows the data the add-on transmits at install time, from the manifest's data collection declaration: **authentication information** (your game account sign-in), **personally identifying information** (the account email address Supabase Auth stores) and **browsing activity** (the den key of a site you press an action on, as described in "The one thing that is sent"). All three are required to play; nothing else is collected. In Firefox, sign-in and the Turnstile check open in Firefox's sign-in window, at an `extensions.allizom.org` address Firefox reserves for the add-on.

## No remote code

All game logic ships in the extension bundle. Remote data is limited to JSON content such as the den-owner snapshot; the build-safety test checks the built `dist/` for inline scripts, `eval`, `new Function` and remote script URLs. The Turnstile widget script runs only on the Worker-hosted verification page opened in Chrome's sign-in window, never inside the extension.

## Who receives data

- **Supabase** hosts authentication (including Google and GitHub OAuth sign-in) and the Postgres database.
- **Cloudflare Workers** hosts our API; **Cloudflare Turnstile** serves the human-verification challenge at signup.
- **No analytics, advertising or tracking services.** We do not sell or share data with third parties.

## Retention and deletion

- Game data is kept for as long as your account exists. Your profile and creatures are linked to your Supabase Auth user with `on delete cascade`, so deleting the account removes them.
- Rate-limit counters expire after roughly one minute.
- **Account deletion:** v0.1 has no self-service delete button yet. To delete your account and game data, contact the project operator through the support contact listed on the store listing (Microsoft Edge Add-ons or Chrome Web Store). A self-service deletion flow is planned before launch; this section must be updated when it ships.
- Choosing to uninstall the extension removes its local storage from your browser; nothing about your browsing was stored on our servers to delete.

## Changes to this policy

We will update this draft alongside any change to the extension's permissions or to what the server stores, and call out the change in the release notes.
