# Chrome Web Store listing draft (v0.1 closed alpha)

Draft text for the Chrome Web Store Developer Dashboard. Nothing here has been submitted; submitting is Mikey's call, and the store account plus the one-time $5 developer registration fee are planned for March 2027 (ADR-0026). Field names follow the dashboard's Store listing, Privacy practices and Distribution tabs and Google's Limited Use policy (checked 2027-01-01: <https://developer.chrome.com/docs/webstore/program-policies/limited-use>). Every privacy answer below must stay consistent with `docs/privacy-policy-draft.md`, `extension/public/manifest.json` and the code on `main`; change all of them together. `extension/test/store-listings.test.ts` pins that consistency (ADR-0601).

Before you submit, do DEPLOY.md steps 1 to 8 so sign-in works for the reviewers, with the Chrome Web Store extension id added wherever the Edge id goes.

## Package

- Upload: `dist/wildweb-extension-v<version>.zip` from `pnpm package:extension` (never an `-unconfigured` zip). The store assigns the extension id, so the uploaded manifest must not carry a `key`.
- **Pinned tester key question (ADR-0026, open):** Chrome testers currently load the `-chrome-testers` zip, whose manifest `key` pins the id sign-in depends on. At submission, check whether the store will accept that same tester key so testers keep their id; if not, the store build gets a new id, which means one more `EXTENSION_ORIGIN` entry and Supabase redirect URL, and testers reinstall from the store. Do not upload the `-chrome-testers` zip unless the dashboard confirms the key is accepted.
- **Name** and **Summary** come from `extension/public/manifest.json`.
  - Name: `Wildweb`
  - Summary (manifest `description`, 74 of 132 characters): `The internet has gone wild. Claim dens across the web with your creatures.`

## Distribution

- **Visibility**: **Unlisted** for the closed alpha. Unlisted items do not appear in search or browsing; share the listing URL with testers. Switch to Public at launch. (Private, limited to named testers or a Google Group, is the alternative if Mikey wants the alpha invite-only in the dashboard itself.)
- **Regions**: all regions (default).
- **Pricing**: free. No in-app purchases in v0.1; cosmetic-only purchases may come later and would need this section and the listing text updated first.

## Store listing fields

- **Category**: Games. If the dashboard's category list differs at submission time, choose the closest games or entertainment category.
- **Language**: English.
- **Homepage URL**: optional. Leave empty unless there is a public Wildweb page (the GitHub repo is private).
- **Support URL / support email**: a support address Mikey reads (placeholder, ADR-0602, board task #69; Mikey decided not to publish a personal address, so fill this in once a dedicated support address exists — never invent one here. The privacy policy sends deletion requests to it).
- **Mature content**: unticked. No mature content; players fight with KO only, never death.

### Detailed description

Reuse the Edge description from `docs/store/edge-listing.md` unchanged, except "It does not run in InPrivate windows" becomes "It does not run in Incognito windows". Add the standing line from `docs/design/titans-brand-policy.md`: "Wildweb is not affiliated with, endorsed or sponsored by any website shown. Site names identify locations only."

### Images

- **Store icon** (required): 128×128 PNG, the bundled manifest icon.
- **Screenshots** (at least one, 1280×800 or 640×400): the side panel signed out, tribe pick, starter hatch, scouting a den, the Hub map. The five 1280×800 files and their capture status are listed in `images/README.md`; they are captured from the built extension, never mockups.
- **Small promotional tile** 440×280 (`images/promo-small-440x280.png`) and **marquee tile** 1400×560 (`images/promo-marquee-1400x560.png`): done, composed from the banner parts (ADR-0603); optional for the alpha.

## Privacy practices tab

### Single purpose

> Wildweb is a browser game played in the side panel: each website you visit belongs to one of six biomes, and you raise creatures and hold game "dens" on sites together with your tribe. Browsing activity is used only for that user-facing feature, which is described prominently here and in the side panel: the current site's biome and den are shown on the device, and a site's domain is sent only when the player presses an action button on that site.

### Permission justifications

One justification per permission in the manifest, required and optional:

| Permission | Justification to paste |
|---|---|
| `tabs` | Reads the address of the active tab so the game can show which biome the current site belongs to and set the toolbar badge to the tribe that holds that site's den. The address is processed on the device only; it is never uploaded in the background or stored remotely. |
| `activeTab` | Identifies the current site when the player opens the side panel and presses an action (Scout, Guard, Catch, Challenge or Cleanse) on it, so the server knows which site the action is for. Only that one site's domain is sent, and only on that click. |
| `identity` | Opens Chrome's sign-in window for GitHub or Google sign-in (OAuth via Supabase Auth) and for the one-time Cloudflare Turnstile human check at signup. It does not read the Chrome profile or browsing data. |
| `storage` | Keeps the player's game sign-in session (a short-lived access token and a refresh token), settings, the local map cache and fog of war and the cached public den snapshot, locally in the extension's storage. |
| `sidePanel` | The whole game interface runs in the side panel. |
| `alarms` | Runs a periodic background refresh of public map files and the den snapshot so badges stay current without sending any browsing data. |
| `notifications` | Shows game notifications the player opts into in Settings (for example, a den you guarded was taken, an egg is ready to hatch). |
| `scripting` (optional) | Requested only when the player turns on the optional Sharper sorting setting, to read page metadata on the device so long-tail sites sort into the right biome. The metadata is scored and discarded, never sent or stored; turning the setting off removes the permission. |
| `<all_urls>` (optional host permission) | Requested together with `scripting`, only for the same opt-in Sharper sorting setting, because the player may be on any site when they turn it on. There are no required host permissions and no content scripts, and the extension is set to not run in Incognito windows (`incognito: not_allowed`). |

### Remote code

**No, I am not using remote code.** All JavaScript ships in the package (Manifest V3). Only JSON data is fetched from the game API. The Turnstile widget script runs on a web page hosted by our server that opens in Chrome's sign-in window, never inside the extension. A build-safety test checks the package for remote scripts, `eval` and inline scripts.

### Data usage

What the extension collects (tick these):

| Category | Tick? | Why, matching the privacy policy |
|---|---|---|
| Personally identifiable information | **Yes** | Sign-in through Supabase Auth stores the account email address and the provider identity link; the profile stores a display name. |
| Health information | No | Not collected. Sites in this area are excluded from the game on the device. |
| Financial and payment information | No | Not collected. Sites in this area are excluded from the game on the device. |
| Authentication information | **Yes** | The extension stores the player's game session tokens locally to keep them signed in. Passwords are never seen; sign-in happens at GitHub or Google. |
| Personal communications | No | Not collected. |
| Location | No | Not collected. |
| Web history | **Yes (conservative, Mikey to confirm)** | When the player presses an action on a site, that site's domain is sent and the den (keyed by domain) records which player's creature guards it. No list of visited pages is collected. Ticking this over-discloses slightly; leaving it unticked risks a rejection for under-disclosure. |
| User activity | No | No clicks, keystrokes, scrolling or mouse movement on web pages are recorded. |
| Website content | No | By default the extension cannot read page text, images, forms or the DOM. With the optional Sharper sorting setting it reads page metadata on the device and discards it; nothing is sent or stored. |

### Limited Use certifications

Certify all three statements in the dashboard:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

The privacy policy carries the matching affirmation sentence: "The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements."

### Privacy policy URL

The dashboard needs a public URL. The repo is private, so publish `docs/privacy-policy-draft.md` somewhere public and free first, for example a public GitHub Gist (Mikey clicks), and paste its URL. Update the published copy whenever the policy changes. Remove "draft" from its title once Mikey approves it. The same published copy serves the Edge listing.

## Notes for the reviewer (paste at submit time)

```
Wildweb is a browser game in the side panel. To test:
1. Click the toolbar icon to open the side panel.
2. Sign in with GitHub (any GitHub account works; Google sign-in may be limited to invited test users during the closed alpha).
3. Complete the one-time Cloudflare Turnstile check, pick a tribe and hatch a starter creature.
4. Visit a well-known site and press Scout in the side panel.
The extension sends a site's domain only when an action button is pressed. It has no content scripts, no required host permissions and no remote code. The optional scripting and <all_urls> permissions are requested only if the player turns on Sharper sorting in Settings.
```

## Before pressing Submit for review

- [ ] Mikey has the Chrome Web Store developer account ($5 one-time fee, planned March 2027) and has approved submitting.
- [ ] Support email published (a support address Mikey reads — placeholder until a dedicated address exists, ADR-0602) and entered in the dashboard and the privacy policy.
- [ ] Pinned tester key question answered (see Package above); `EXTENSION_ORIGIN` and Supabase Redirect URLs carry the store id.
- [ ] DEPLOY.md smoke test passes with the store id; GitHub sign-in works for an account that is not Mikey's (reviewers use their own).
- [ ] Privacy policy is published at a public URL, carries the Limited Use affirmation, and matches this page.
- [ ] Version in the zip is higher than any version uploaded before.
