# Microsoft Edge Add-ons listing draft (v0.1 closed alpha)

Draft text for Partner Center. Nothing here has been submitted; submitting is Mikey's call (ADR-0026). Field names follow Microsoft's "Publish a Microsoft Edge extension" guide (checked 2026-12-30: <https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension>). Every privacy answer below must stay consistent with `docs/privacy-policy-draft.md` and with the code on `main`; change all three together.

Before you submit, do DEPLOY.md steps 1 to 8 so sign-in works for the reviewers.

## Package

- Upload: `dist/wildweb-extension-v<version>.zip` from `pnpm package:extension` (not the `-chrome-testers` zip, and never an `-unconfigured` zip).
- **Extension name** and **Short description** come from `extension/public/manifest.json` and are read-only in Partner Center. To change them, edit the manifest, bump the version, re-package and re-upload.
  - Name: `Wildweb`
  - Short description (manifest `description`, 76 characters): `The internet has gone wild. Claim dens across the web with your creatures.`

## Availability

- **Visibility**: **Hidden** for the closed alpha. Hidden extensions do not appear in search or browsing; share the listing URL from the Overview page with testers. Switch to Public at launch.
- **Markets**: all markets (default).

## Properties

- **Category**: Entertainment. (Pick from Partner Center's dropdown; if the list differs, choose the closest games or entertainment category.)
- **Website**: optional. Leave empty unless there is a public Wildweb page (the GitHub repo is private).
- **Support contact detail**: a support address Mikey reads (placeholder, ADR-0602; Mikey decided not to publish a personal address, so fill this in once a dedicated support address exists. Required in practice: the privacy policy sends deletion requests to it).
- **Mature content**: unticked. No mature content; players fight with KO only, never death.

## Privacy

### Single purpose

> Wildweb is a browser game played in the side panel: each website you visit belongs to one of six biomes, and you raise creatures and hold game "dens" on sites together with your tribe.

### Permission justification

| Permission | Justification to paste |
|---|---|
| `tabs` | Reads the address of the active tab so the game can show which biome the current site belongs to and set the toolbar badge to the tribe that holds that site's den. The address is processed on the device only; it is never uploaded in the background or stored remotely. |
| `activeTab` | Identifies the current site when the player opens the side panel and presses an action (Scout, Guard, Catch, Challenge or Cleanse) on it, so the server knows which site the action is for. Only that one site's domain is sent, and only on that click. |
| `identity` | Opens the browser's sign-in window for GitHub or Google sign-in (OAuth via Supabase Auth) and for the one-time Cloudflare Turnstile human check at signup. It does not read the browser profile or browsing data. |
| `storage` | Keeps the player's game sign-in session (a short-lived access token and a refresh token), settings, the local map cache and fog of war and the cached public den snapshot, locally in the extension's storage. |
| `sidePanel` | The whole game interface runs in the side panel. |
| `alarms` | Runs a periodic background refresh of public map files and the den snapshot so badges stay current without sending any browsing data. |
| `notifications` | Shows game notifications the player opts into in Settings (for example, a den you guarded was taken, an egg is ready to hatch). |

There are no required host permissions and no content scripts, and the extension is set to not run in InPrivate windows (`incognito: not_allowed`). Two **optional** permissions, `scripting` and `<all_urls>`, are requested only when the player turns on the optional Sharper sorting setting, to read page metadata on the device (it is scored and discarded, never sent or stored); turning the setting off removes them.

### Are you using remote code?

**No, I am not using remote code.** All JavaScript ships in the package (Manifest V3). Only JSON data is fetched from the game API. The Turnstile widget script runs on a web page hosted by our server that opens in the browser's sign-in window, never inside the extension. A build-safety test checks the package for remote scripts, `eval` and inline scripts.

### Data usage

What the extension collects (tick these):

| Category | Tick? | Why, matching the privacy policy |
|---|---|---|
| Personally identifiable information | **Yes** | Sign-in through Supabase Auth stores the account email address and the provider identity link; the profile stores a display name. |
| Authentication information | **Yes** | The extension stores the player's game session tokens locally to keep them signed in. Passwords are never seen; sign-in happens at GitHub or Google. |
| Web history | **Yes (conservative, Mikey to confirm)** | When the player presses an action on a site, that site's domain is sent and the den (keyed by domain) records which player's creature guards it. No list of visited pages is collected. Ticking this over-discloses slightly; leaving it unticked risks a rejection for under-disclosure. |
| Website content | No | By default the extension cannot read page text, images, forms or the DOM. With the optional Sharper sorting setting it reads page metadata on the device and discards it; nothing is sent or stored. |
| User activity | No | No clicks, keystrokes, scrolling or mouse movement on web pages are recorded. |
| Location | No | Not collected. |
| Health, financial and payment, personal communications | No | Not collected. Sites in these areas are excluded from the game on the device. |

Certify all three statements: data is not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used to determine creditworthiness or for lending.

### Privacy policy URL

Edge needs a public URL. The repo is private, so publish `docs/privacy-policy-draft.md` somewhere public and free first, for example a public GitHub Gist (Mikey clicks), and paste its URL. Update the published copy whenever the policy changes. Remove "draft" from its title once Mikey approves it.

## Store listing (English)

### Description (Partner Center limit 250 to 10,000 characters; this draft is about 1,830)

```
The internet has gone wild. Every website now belongs to one of six biomes (Swamp, Bazaar, Caverns, Reef, Jungle and Highlands) and creatures roam all of them. Wildweb turns the sites you already visit into a shared game world that you play from the side panel.

HOW IT WORKS
• Sign in with GitHub or Google and join one of three tribes: Mossborn, Emberclaw or Tidewalkers.
• Hatch your starter creature. Each species is native to a biome and has its own seven stats, from Vigor and Bite to Spark, Ward and Wits.
• Open the side panel on any site to see its biome. Scout a site to see who holds its den, and you may find an egg.
• Guard a den by posting one of your creatures there. Den strength fades over three days unless your tribe keeps it topped up.
• The toolbar badge shows which tribe holds the den of the site you are on.
• Actions use energy that refills over time, so a few minutes a day is enough.

NO PERMA-DEATH
Creatures are never killed, deleted or stolen. A creature that loses a fight is knocked out, goes home and recovers.

PRIVACY FIRST
• The address of the tab you are on is used only on your device, to work out the site's biome and the badge. It is never uploaded in the background.
• Only when you press an action button on a site is that one site's domain sent to the game server.
• Wildweb never reads your history, forms, passwords or full page text. Optional Sharper sorting reads page metadata on your device and discards it. It does not run in InPrivate windows.
• Sites about money, health, government, dating and similar topics are never part of the game.
• No ads, no analytics, no tracking, and we never sell data.

CLOSED ALPHA
This is an early test version for invited players. Expect missing features, balance changes and occasional resets. Wildweb is free: no purchases are offered while non-commercial data sources are part of the game, and Wildweb will never sell power.

Bugs and feedback: email a support address Mikey reads.
```

### Search terms (max 7 terms, 30 characters each, 21 words total; this draft: 7 terms, 20 words)

1. `browser game`
2. `creature collecting game`
3. `tribe strategy game`
4. `side panel game`
5. `idle browser game`
6. `multiplayer web game`
7. `pixel art game`

### Images

- **Extension logo** (required): 300×300 PNG, square: `docs/logo/store-300.png` (the Sprout emblem, 32 px art × 9, ADR-0081).
- **Screenshots** (optional, up to 6, 1280×800 or 640×480): the side panel signed out, tribe pick, starter hatch, scouting a den, the Hub map. The five 1280×800 files and their capture status are listed in `images/README.md`; they are captured from the built extension, never mockups.
- **Small promotional tile** 440×280 (`images/promo-small-440x280.png`) and **large tile** 1400×560 (`images/promo-marquee-1400x560.png`): done, composed from the banner parts (ADR-0603); optional for the alpha.

## Notes for certification (paste at submit time)

```
Wildweb is a browser game in the side panel. To test:
1. Click the toolbar icon to open the side panel.
2. Sign in with GitHub (any GitHub account works; Google sign-in may be limited to invited test users during the closed alpha).
3. Complete the one-time Cloudflare Turnstile check, pick a tribe and hatch a starter creature.
4. Visit a well-known site such as github.com or wikipedia.org and press Scout in the side panel.
The extension sends a site's domain only when an action button is pressed. It has no content scripts, no host permissions and no remote code.
```

## Before pressing Publish

- [ ] DEPLOY.md smoke test passes with the Edge id added to `EXTENSION_ORIGIN` and Supabase Redirect URLs.
- [ ] GitHub sign-in works for an account that is not Mikey's (reviewers use their own).
- [ ] Privacy policy is published at a public URL and matches this page.
- [ ] Version in the zip is higher than any version uploaded before.
