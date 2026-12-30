# Wildweb privacy policy (draft, v0.1)

Status: draft for the Chrome Web Store submission of v0.1. This describes what the extension and server actually do in the code on `main`; update it in the same PR as any change to data collection, permissions or endpoints.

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
| Permissions: activeTab, storage, sidePanel, alarms, notifications — no `<all_urls>` | "Extension permissions and why each is needed" |

## What the game stores (on the server)

When you sign in (Supabase Auth with Google or GitHub), Supabase Auth stores your account email address and the identity link from the OAuth provider. Game data lives in Supabase Postgres and is written only by our Cloudflare Worker:

- **Profile**: display name, chosen tribe, when the tribe was picked, when your starter creature hatched, your energy count and the timestamp it was last updated.
- **Creatures**: species, stats (Vigor, Bite, Guard, Wits), care level and care date, status (home, posted, KO), KO recovery time, creation time.
- **Rate limiting**: a counter keyed by your account id in Workers KV with a short expiry (about one minute), used only to throttle actions.

No browsing data — no visited URLs, no page content, no history — is stored in these tables.

## What never leaves your device

- **No history reading.** The extension never requests or uses Chrome's history API and has no `history` or `tabs` permission.
- **No background URL collection.** The extension does not request `host_permissions`, has no content scripts, and does not ask for `<all_urls>`. It reads the current tab's hostname only while the side panel is open, using `activeTab`.
- **No page content.** The extension cannot read the text, forms, images or DOM of pages you visit.
- **No incognito.** The extension does not request incognito access; Chrome does not load it in Incognito windows unless you personally turn on "Allow in Incognito". Wildweb is not meant to be used there.

## The one thing that is sent

When you open the side panel on a site and click an action (Scout, Guard, Challenge, or any future action on that site), the extension sends that site's domain (hostname) to our Worker API together with your request, so the server knows which site you are acting on. Nothing about the site is sent before that click, and no other page details are included.

- **Domain-to-biome lookup is local.** The list mapping domains to biomes ships inside the extension bundle (`data/domains.json`); the lookup happens on your device.
- **The toolbar badge** reads a cached den-owner snapshot that the extension fetches every ~10 minutes. That request does not include the current URL or domain; the cached snapshot is matched against the current site locally. The badge therefore lags the server by design.
- **The M1 skeleton sends no browsing data at all**: the only network activity in the v0.1 skeleton is the placeholder UI and future explicit actions. (Sign-in and game actions arrive later in M1/M2 and follow the rule above.)

## Extension permissions and why each is needed

The manifest requests exactly five permissions — `activeTab`, `storage`, `sidePanel`, `alarms`, `notifications` — and no host permissions. A manifest test fails if the set changes or if `host_permissions`/`content_scripts` appear.

| Permission | Why it is needed |
|---|---|
| `activeTab` | Read the current tab's hostname while the side panel is open, to show the current site and to identify the site you clicked an action on. Grants access only to the active tab, only after you interact with the extension. |
| `storage` | Save small local UI state in `chrome.storage.local` (for now, the side-panel sign-in placeholder). |
| `sidePanel` | Open the game in Chrome's side panel. |
| `alarms` | Run the service worker's 15-minute heartbeat to refresh the badge and later to check server state. |
| `notifications` | Send the welcome notification on install and, later, squad rally notifications you have opted into. |

There is no `<all_urls>`, no `host_permissions`, and no content scripts in v0.1.

## No remote code

All game logic ships in the extension bundle. Remote data is limited to JSON content such as the den-owner snapshot; the build-safety test checks the built `dist/` for inline scripts, `eval`, `new Function` and remote script URLs.

## Who receives data

- **Supabase** hosts authentication and the Postgres database.
- **Cloudflare Workers** hosts our API and the rate-limit KV store.
- **No analytics, advertising or tracking services.** We do not sell or share data with third parties.

## Retention and deletion

- Game data is kept for as long as your account exists. Your profile and creatures are linked to your Supabase Auth user with `on delete cascade`, so deleting the account removes them.
- Rate-limit counters expire after roughly one minute.
- **Account deletion:** v0.1 has no self-service delete button yet. To delete your account and game data, contact the project operator through the support contact listed on the Chrome Web Store listing. A self-service deletion flow is planned before launch; this section must be updated when it ships.
- Choosing to uninstall the extension removes its local storage from your browser; nothing about your browsing was stored on our servers to delete.

## Changes to this policy

We will update this draft alongside any change to the extension's permissions or to what the server stores, and call out the change in the release notes.
