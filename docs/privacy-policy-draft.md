# Wildweb privacy policy (draft, v0.1)

Status: draft for the v0.1 store submissions (Microsoft Edge Add-ons and Firefox Add-ons now, Chrome Web Store later; ADR-0026, ADR-0032). This describes what the extension and server actually do in the code on `main`; update it in the same PR as any change to data collection, permissions or endpoints.

Plain-English summary: Wildweb does not collect your browsing history, page content, or the sites you visit in the background. Plain browsing stays on your device. Page metadata can be read on your device only if you turn on the optional "Sharper sorting" setting, and is then scored and discarded without being sent or stored. The only thing that can leave your device is the name of the current site (its registrable domain, like `example.com`), and only when you click a button in the side panel to act on that site. Our server uses it for that one request, to check the site is real and to work out which den it is, and then forgets it: it is never logged or stored, and nothing we keep can tell anyone (us included) which sites you have been on.

## Rule 3, line by line

The build plan's privacy rule ([docs/PLAN.md](PLAN.md), rule 3) has seven commitments. Each maps to a section below:

| Rule 3 commitment | Where it is honoured |
|---|---|
| Nothing about browsing leaves the device unless the player clicks to act on the current site; a site sent on an action is used to verify it and find its den, then forgotten (never logged or stored) | "The one thing that is sent" |
| No history reading | "What never leaves your device" |
| No background URL collection | "What never leaves your device", "The toolbar badge" |
| No page content leaves the device (optional Sharper sorting reads page metadata on the device and discards it) | "What never leaves your device" |
| Domain-to-biome lookup runs locally from a bundled list | "The one thing that is sent", ADR-0007 |
| Incognito excluded | "What never leaves your device" |
| Permissions: activeTab, tabs, identity, storage, sidePanel, alarms, notifications — no required `<all_urls>`; optional scripting + `<all_urls>` only for the opt-in Sharper sorting toggle | "Extension permissions and why each is needed" |

## What the game stores (on the server)

When you sign in (Supabase Auth with Google or GitHub), Supabase Auth stores your account email address and the identity link from the OAuth provider. Game data lives in Supabase Postgres and is written only by our Cloudflare Worker:

- **Profile**: display name, chosen tribe, when the tribe was picked, when your starter creature hatched, your energy count and the timestamp it was last updated.
- **Creatures**: species, stats (Vigor, Bite, Guard, Wits), care level and care date, status (home, posted, KO), KO recovery time, creation time.
- **Rate limiting**: a per-minute action counter keyed by your account id in Supabase Postgres, used only to throttle actions and deleted after about an hour.
- **Daily deep-wilds counter**: how many actions you took on long-tail ("deep wilds") sites today, as a single number per day (no sites, no times), used to taper rewards after a lot of new sites in one day (ADR-0043). Deleted after two days.

No browsing data — no visited URLs, no domains, no page content, no history — is stored in these tables.

## What never leaves your device

- **No history reading.** The extension never requests or uses the browser's history API and has no `history` permission. The `tabs` permission is used only to see the address of the tab you are on, on your device (see below).
- **No background URL collection.** The extension requests no required host permissions and has no content scripts. It reads the address of the tab you are on to show its biome and badge, processes it on your device, and never uploads it in the background. The optional `<all_urls>` and `scripting` permissions are requested only if you turn on Sharper sorting (see below).
- **No page content by default; optional page metadata on the device.** With the existing `tabs` permission, the extension reads a page's title to help sort long-tail sites. If you turn on the optional **Sharper sorting** toggle, the extension also reads page metadata (title, meta description, og:type, schema.org JSON-LD types, feed links and capped counts of video/code/price/cart/comment markers) from the page you are on, using the optional `scripting` and `<all_urls>` permissions. That metadata is scored on your device, may count as one of up to three on-device votes for the site, and is then discarded: it is never sent anywhere and never stored. The extension does not read forms, passwords, images or full page text, and cannot run on pages where the browser does not grant the optional permission.
- **No incognito.** The extension does not request incognito access; Chrome does not load it in Incognito windows unless you personally turn on "Allow in Incognito". Wildweb is not meant to be used there.

## The one thing that is sent

When you open the side panel on a site and click an action (Scout, Guard, Catch, Challenge, Cleanse, or any future action on that site), the extension sends that site's registrable domain (for example `example.com`, never the full address, path or page) to our Worker API together with your request, so the server knows which den you are acting on. Nothing about the site is sent before that click, and no other page details are included. What happens to it (ADR-0043):

- **Curated popular sites** (the bundled `data/domains.json` list, about 1,000 well-known sites) are dens by their own name, for example `github.com`, as before.
- **Every other site** ("the deep wilds") is checked so that made-up sites cannot be used to farm the game: the Worker checks the name is a valid site name, resolves its biome (the bundled category table, a biome already stored for that den, a valid biome hint sent by your device, or the name rules), and asks a public DNS resolver (Cloudflare's DNS-over-HTTPS service, `cloudflare-dns.com`) whether the domain exists. That lookup comes from our server, not from your browser, so the resolver never sees your IP address or account. The Worker then turns the domain into a stable den key, `wilds:<code>` (ADR-0135), using a keyed hash (HMAC-SHA256) with a secret only the server holds, and **forgets the domain**. The den's biome is fixed when the den is first claimed and stored on the den row; a later action on the same site adopts that stored biome. The domain is never written to a log, a database, an error message or a response. The den key and its biome are sent back to your extension, which remembers "this site → this den key and biome" **on your device only** (`chrome.storage.local`, at most 500 sites, cleared when you sign out) so the badge and the map can show that den later. A wild action also carries the device's biome hint (a biome name only, never page metadata) so the first claim and the device agree.
- **What the server keeps.** Dens are public game places and are stored by their den key and biome. Because the key is made with a server secret, a copy of the database alone cannot be turned back into site names, and the extension cannot compute it either. Things you do on a den in the open game (posting a guard, fighting a battle) are linked to that den key, like any move on a game board. Things that are only about you are not: a catch attempt is remembered for 48 hours only as the biome plus a 16-bit bucket shared by thousands of sites (enough to stop catching the same creature twice, useless for saying where you were), and an egg found by scouting a wild site remembers only its biome. Honest caveat: whoever holds the server secret could, in principle, test a list of candidate sites against a den key; the code never does this and the secret is kept only in the Worker's secret store.

- **Wild encounters are computed locally.** Whether a creature appears on a site is worked out on your device from your player id, a site code computed on your device (a SHA-256 of the domain with a public value; never sent) and the current hour (ADR-0030, ADR-0043); seeing one sends nothing. A creature only shows on a site after a real visit: the page finished loading and stayed in front of you for about 20 seconds. Only pressing **Catch** sends the site's domain (and the hour the creature appeared), handled as above. The server keeps that catch attempt, linked to your account but not to the site (biome and a 16-bit bucket only), for at most 48 hours to enforce one attempt per creature and the daily limit, then deletes it; your dex keeps only which species you have seen and caught, not where.
- **Real visits and the daily count stay on your device.** To know whether a site has had a real visit today and how many new deep-wilds sites you explored today, the extension keeps a small ledger in `chrome.storage.local`: each site as a 64-bit salted hash (the random salt is made on your device and never sent), the days it was first and last visited, and its number in the day's count. No domains or addresses are stored; entries are forgotten after 30 days without a visit. It is never sent anywhere.
- **Domain-to-biome lookup is local.** The curated list (`data/domains.json`), the weekly category table (`site-table.bin`) and the page-signal model (`page-nb.bin`) ship inside the extension bundle; lookups happen on your device. The category table is built from public sources (Cloudflare Radar, UT1 blacklists, Wikidata, Tranco) and holds only hashes of registrable domains plus a category and confidence. The extension never downloads a table with a query about your browsing; the bundled snapshot is used, and any table refresh is one fixed URL with no query parameters. The Worker uses the same table version. Votes on page-signal verdicts are kept on your device in `chrome.storage.local` as salted hashes of the domain (a per-install random salt, never sent), for up to 180 days and at most 3,000 sites; no domain or page metadata is written.
- **The toolbar badge** reads a cached den-owner snapshot that the extension fetches every ~10 minutes. That request does not include the current URL or domain; the cached snapshot (den keys, owning tribes, strength tiers and fixed biomes, only for dens that are currently held) is matched against the current site's den key from your device's own cache. The badge therefore lags the server by design.
- **The world clock and weather** come from a public "world pulse" the extension fetches about once an hour (`GET /world`). The request carries no URL, domain, account token or anything about you; it only returns the hour's random world seed and the shared Blight map. Time of day is computed on your device from the clock.
- **The Blight.** Whether the site you are on is Blighted is worked out on your device from the world pulse. Pressing **Cleanse** sends that site's domain (handled as above) and its map cell; striking a Blight Heart sends only the heart's number. The server keeps weekly totals of your cleanses and heart damage (not which sites) for eight weeks.
- **Game settings and notification bookkeeping stay on your device.** Your settings (including the Sharper sorting toggle), whether you have seen the intro, the recovery times of your resting creatures and the names of up to 20 sites where you guarded a den (so a notification can say which den was taken) are saved only in `chrome.storage.local`, never sent, cleared when you sign out (except settings and the intro flag) and deleted when you uninstall. Page metadata read under Sharper sorting is not saved anywhere.
- **The Hub map's fog of war stays on your device.** When you really visit a site (loaded page, about 20 seconds in front), the extension reveals a patch of the Hub's world map around that site's spot. Only the revealed map squares are saved, as a small fixed-size grid in `chrome.storage.local` (well under 1 KB): no addresses, domains, times or visit list. It is never sent anywhere, and uninstalling the extension deletes it.
- **The Hub map's search and "you are here" pin work on your device.** To show where you are, the Hub looks at your most recently used tab's address with the existing `tabs` permission, classifies and keys it on your device, and draws a pin; the address is not stored or sent. Typing a site in the map's search does the same lookup locally. The map also caches painted map pictures and the map's road and river layout in the extension's IndexedDB; these come only from the shared world seed and contain nothing about you.
- **Signing in sends no browsing data.** When you click a sign-in button, the extension opens Supabase Auth (Google or GitHub) and calls our Worker API with your account token to load your profile. It sends only what is needed for sign-in and game setup: no current URL, hostname or page content. Before you click anything on a fresh install, the side panel makes no network request at all.
- **Human verification at signup.** Turnstile runs on a small verification page served by our Worker and opened in Chrome's sign-in window; it loads Cloudflare's Turnstile widget on that web page, not inside the extension bundle, and no browsing data is passed to it.

## Extension permissions and why each is needed

The manifest requests exactly seven required permissions — `activeTab`, `tabs`, `identity`, `storage`, `sidePanel`, `alarms`, `notifications` — and no required host permissions. It also declares two **optional** permissions, `scripting` and `<all_urls>`, which are requested only when the player turns on the Sharper sorting toggle in Settings; turning it off removes them. The extension does not run in incognito windows. A manifest test fails if the required set changes or if `host_permissions`/`content_scripts` appear. The `identity` permission was added on 2026-12-30 (ADR-0020) for sign-in. The `tabs` permission was added on 2026-12-30 (ADR-0024) so any site can be part of the game: the extension reads the address of the tab you are on, works out its biome on your device and updates the toolbar badge. Addresses are never stored remotely or sent anywhere; only the site you act on is sent when you click an action.

| Permission | Why it is needed |
|---|---|
| `tabs` | See which site the current tab is on, to show its biome and den owner on the badge. Processed on your device only. |
| `activeTab` | Read the current tab's hostname while the side panel is open, to show the current site and to identify the site you clicked an action on. Grants access only to the active tab, only after you interact with the extension. |
| `identity` | Open Chrome's sign-in window for Supabase OAuth (Google or GitHub) and the Turnstile verification page. It does not read your Chrome profile or browsing data. |
| `storage` | Save your game sign-in state (the short-lived access token in `chrome.storage.session`, the refresh token in `chrome.storage.local`), the cached den-owner snapshot, the current hour's world pulse, the Hub map's revealed squares (a fixed-size grid with no site names), the real-visit ledger (salted hashes and counts, no site names), the on-device biome vote book (salted hashes and counts, no site names), the den keys and fixed biomes of up to 500 deep-wilds sites you acted on (kept on your device only), your settings, and the page you are on while it is being timed for a real visit (`chrome.storage.session`, cleared when the browser closes). |
| `sidePanel` | Open the game in Chrome's side panel. |
| `alarms` | Run the service worker's 15-minute heartbeat to refresh the badge and later to check server state. |
| `notifications` | Send the welcome notification on install and, if you leave them on in Settings, a few game notifications (a den you guarded was taken, a creature has recovered). They are worked out on your device from the public den list and your own creatures' recovery times; no extra data is sent. |

There is no required `<all_urls>`, no `host_permissions`, and no content scripts in v0.1. The optional `scripting` and `<all_urls>` permissions are used only for the opt-in Sharper sorting toggle, to read page metadata on the device; page metadata is read on the device and discarded, and turning the toggle off removes both permissions.

Site sorting credits (shown in the About panel): Site categories: Cloudflare Radar (CC BY-NC 4.0), UT1 blacklists by Université Toulouse Capitole (CC BY-SA 4.0), Wikidata (CC0), ranks from the Tranco list. The site table is shared under CC BY-SA 4.0.

### Firefox

The Firefox version (ADR-0032) runs the same code with the same permissions except `sidePanel`, which Firefox does not have: the game opens in Firefox's sidebar instead, which needs no permission. It carries the same optional Sharper sorting permissions, requested only when the player opts in. It does not run in private windows. Firefox shows the data the add-on transmits at install time, from the manifest's data collection declaration: **authentication information** (your game account sign-in), **personally identifying information** (the account email address Supabase Auth stores) and **browsing activity** (the domain of a site you press an action on, used for that request only and never stored, as described in "The one thing that is sent"). All three are required to play; nothing else is collected. In Firefox, sign-in and the Turnstile check open in Firefox's sign-in window, at an `extensions.allizom.org` address Firefox reserves for the add-on.

## No remote code

All game logic ships in the extension bundle. Remote data is limited to JSON content such as the den-owner snapshot and the public world pulse (plus the fixed-URL bustle sites table); the site category table and page model ship inside the bundle; the build-safety test checks the built `dist/` for inline scripts, `eval`, `new Function` and remote script URLs. The Turnstile widget script runs only on the Worker-hosted verification page opened in Chrome's sign-in window, never inside the extension.

## Who receives data

- **Supabase** hosts authentication (including Google and GitHub OAuth sign-in) and the Postgres database.
- **Cloudflare Workers** hosts our API; **Cloudflare Turnstile** serves the human-verification challenge at signup; **Cloudflare's public DNS resolver** (DNS-over-HTTPS) is asked by our server whether a deep-wilds site you act on exists. The query carries only the domain, comes from our server rather than your browser, and is not linked to you. The site category table is built offline from public lists (Cloudflare Radar, UT1, Wikidata, Tranco) and ships in the extension; it is not a service that receives your browsing.
- **No analytics, advertising or tracking services.** We do not sell or share data with third parties.

## Retention and deletion

- Game data is kept for as long as your account exists. Your profile and creatures are linked to your Supabase Auth user with `on delete cascade`, so deleting the account removes them.
- Rate-limit counters expire after roughly one minute.
- **Account deletion:** v0.1 has no self-service delete button yet. To delete your account and game data, contact the project operator through the support contact listed on the store listing (Microsoft Edge Add-ons or Chrome Web Store). A self-service deletion flow is planned before launch; this section must be updated when it ships.
- Choosing to uninstall the extension removes its local storage from your browser; nothing about your browsing was stored on our servers to delete.

## Changes to this policy

We will update this draft alongside any change to the extension's permissions or to what the server stores, and call out the change in the release notes.
