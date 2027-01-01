# Onboarding v2: a guided first session and a calmer side panel

Status: proposed (design only, no feature code). ADR-0123. Owner of the design calls: Hark (lead developer). Anything the player sees still needs Mikey's yes on real screenshots before it merges (HANDOFF rule 2).

Mikey, 2026-12-31: *"I want a much better tutorial / guided welcome, and a more intuitive feel. Things seem a little scattered right now, and for a new player it might be hard to work out what's going on."*

This doc is the audit behind that, and the plan to fix it in small PRs that start once the visual PRs now in flight (#99, #101, #110, #111, #113, #114, #115, #117, #118, #121) have merged.

---

## 1. How this audit was done

- Read the code that makes up the first hour: `extension/src/onboarding.ts`, `flow.ts`, `sidepanel.ts` (3,130 lines, every panel screen), `panel-state.ts`, `encounter.ts`, `quests.ts`, `background.ts`, `auth.ts`/`session.ts`, `hub.html`, `hub/main.ts`, `hub/den-card.ts`, plus `shared/src/encounter.ts` and `shared/src/constants.ts` for the numbers a new player runs into. Read README, HANDOFF, AGENTS, ART, PLAN and ADR-0036 / ADR-0043.
- Built the extension on `main` (`b67de6a`) and took real screenshots of the unpacked build in headless Chromium with a fresh profile, using the existing `extension/shots/capture.ts` (`intro`, `panel`, `home` views; `home` runs against the local demo API). Three of them are committed next to this doc as evidence of today's state, not as designs:
  - `onboarding-v2/today-intro-over-signin.png`: the intro overlay, drawn on top of the signed-out screen.
  - `onboarding-v2/today-signed-out.png`: what is left after the intro.
  - `onboarding-v2/today-panel-home.png`: the signed-in Home screen with 4 creatures. **It is about 4,000 CSS px tall**: roughly nine side-panel screens of scrolling.

## 2. Every surface a player can reach today, and how they find it

| Surface | Where | How a player discovers it |
|---|---|---|
| Install notification "Wildweb is ready. Open the side panel from the toolbar" | `background.ts` `onInstalled` | Pops once. Chrome hides new extensions under the puzzle-piece menu, so "the toolbar" has no Wildweb icon until the player pins it. |
| Toolbar badge (tribe colour of this site's holder) | `background.ts` | Never explained anywhere. |
| Intro overlay, 5 steps (world, tribe, starter, dens, Hub) | `onboarding.ts`, `renderOnboarding` | Shown on first open, **on top of the sign-in screen**, before the player has anything. Re-opened by `?` or Settings. |
| Signed out: "Sign in with Google / GitHub" | `renderSignedOut` | After the intro. |
| Signup: "Verify and finish signup" (Turnstile) | `renderSignup` | An extra screen and click after OAuth. |
| Tribe pick | `renderTribe` | Three rows of emblem + name + "Join X". No personality, no reason to pick one. "The smallest-tribe nudge is revealed after you pick." |
| Hatch | `renderHatch` | "Hatch my starter" button, then the reveal screen listing four old stats (Vigor, Bite, Guard, Wits) and "Care", while the game now has seven stats. |
| Home (one long scroll) | `renderHome` | Status line, energy pips, site card (biome banner, sky line, Blight row with Cleanse/Strike, den line, "Spar scouted den (free, local)", Scout, up to five "Guard with X" buttons, Challenge + picker), wild encounter card, Quests, Eggs, Breeding, Clan (found / browse / roster / hall), then one full card per creature (sprite, types, Care, blight trait, 7-stat panel with + buttons, **plain-text Loadout editor, Held item editor and Orders JSON textarea**, Tend), roster count, and the **Dex, collapsed, at the very bottom**. |
| Battle screen | `renderBattle` | After Challenge. |
| "Your team is resting" + "While they rest" list | `renderResting` | Only when every creature is KO'd. |
| Settings + About | header "Settings" button | Notifications, Reduce motion, Sharper sorting, Show the tutorial again, Sign out, credits, version. |
| Hub (new tab): Map, Creatures, Dex, Clan, Blight tabs | `hub.html`, `hub/main.ts` | Only through "Open the Hub" in the panel header. The word "Hub" is never explained except in intro step 5. |
| Hub Map: search, crumbs, layer chips (Territory, Roads, Fog, Blight, Weather), World / Region / Den zoom rail, ◎, legend, world clock, minimap, den card | `hub.html` | Opens at World (ADR-0132), mostly under fog for a new player; "you are here" needs ◎. |
| Hub Creatures | `hub/main.ts` | Read-only copy of the roster the panel cached. |
| Hub Dex | `hub.html` | **Placeholder: "Coming soon."** The real dex is at the bottom of the side panel. |
| Hub Clan | `hub.html` | **Placeholder: "Manage your clan … in the side panel's Clan card."** |
| Hub Blight | `hub/main.ts` | This week's Hearts and your part. |
| Notifications: den taken, creature rested | `notify.ts` | Arrive unannounced. |

## 3. The first-run journey, step by step

What a brand-new player sees, what they are expected to understand, and where they stall.

1. **Install.** They get a notification pointing at "the toolbar", but the icon is hidden under the puzzle menu. *Stall risk: high.* Nothing shows them where to click.
2. **First panel open.** The panel opens on whatever tab they are on. Right after install that is usually the store page or a new tab, so the first line is "No website open in this tab." A five-card modal covers the screen and explains tribes, starters, dens and the Hub before they have any of them. Most people press Skip. The last card says "Tap ? any time", but the `?` is a small button among three.
3. **Sign-in.** Two provider buttons, then a second screen, "Almost there. Complete the human check", with one more button. This is an extra step that can be automatic.
4. **Tribe.** Three names and three emblems, a permanent choice ("locked for the season"), no flavour and no hint of what a tribe does. The smallest-tribe bonus is hidden until after the pick, so it cannot nudge anyone.
5. **Hatch.** One button, then a reveal with four of the seven stats and a "Care" number that nothing in the game raises. No feeling of "this is my creature, here is what it is good at."
6. **Home, first look.** If they are on a real site, they get a site card and maybe a line of text. What they do not get is a wild creature: spawns need a **real visit** (page loaded and focused for about 20 s, ADR-0043), and then only **30% of sites have a spawn in a given hour** (`ENCOUNTER.spawnChance`). The likely first message is "Look around this page for a moment…" and then "No wild creature here right now. A new one may wander in at the top of the hour." **The core "catch creatures as you browse" promise often fails in the first five minutes.**
7. **First encounter.** When one appears, a catch can fail ("The X got away. Another may appear next hour."). There is one try per spawn per hour.
8. **Dex.** The dex is a collapsed line at the bottom of a very long page. The Hub's Dex tab says "Coming soon." The player never sees their first catch fill a slot.
9. **Dens.** The site card offers Scout (1 energy), up to five "Guard with X (2 energy)" buttons and Challenge (3 energy) at once, with no explanation of what a den is, why to guard, or what energy is. "Spar scouted den (free, local)" is developer language.
10. **Challenge, KO, Tend.** The first challenge can knock out the whole team for 8 hours. The resting card explains well, but it arrives as a shock. Tend is good; it just comes out of nowhere.
11. **Hub map.** It opens at World, under fog, with five layer chips, three zoom names (World / Region / Den, with "Close" in the code and docs) and no sign of the player's own place until they find ◎. If they open the Hub within 20 s of arriving on a site, the visit is not credited and nothing lifts (the cause #113 found).
12. **Blight and clans.** The Blight shows up as a row inside the site card on some sites, and as a Hub tab. Clans are a big card in the middle of Home from minute one, for a player with one creature.
13. **Quests.** A day-one player gets random dailies such as "Guard the Jungle" or "Push back the Blight", which may need systems they have not met, in a biome they are not browsing.
14. **Creature cards.** Every creature shows a full 7-stat training grid, a text box for technique ids, a text box for item ids and a JSON textarea for battle orders. These are power-user tools sitting in the default view.

## 4. Problems, ranked

1. **No guaranteed first catch.** The central promise ("catch creatures as you browse") depends on a 20 s wait, a 30% roll and then a catch roll. Many first sessions end without a single wild creature. This is the most important thing to fix.
2. **Everything is on one screen at once.** Home is a single scroll of about 4,000 px with 8+ systems (site, wild, quests, eggs, breeding, clan, per-creature training, loadout, items, orders, dex) and no navigation. There is no sense of "where am I, what is this for."
3. **No "what do I do next".** Nothing on screen ever says what the single best action is. The intro is front-loaded text, skipped, and gone.
4. **Inconsistent map of the game.** The side panel and the Hub overlap and contradict each other: Dex lives in the panel while the Hub's Dex tab says "Coming soon"; Clan is managed in the panel while the Hub's Clan tab points back; "Hub" is a word players never use; the Den/Close zoom is named two ways.
5. **Developer-grade controls in the default view.** Text-box loadouts, item ids, an orders JSON textarea and "(free, local)" labels appear on every creature card from day one.
6. **Permanent choices made blind.** Tribe (locked for a season) is chosen with no flavour, and the smallest-tribe bonus is revealed only after the pick.
7. **Jargon and internal terms in copy.** World Pulse, UTC, slot, deep wilds, spar, Care (a stat nothing raises), "Outside the game. Nothing to claim here."
8. **Getting into the game is fiddly.** Hidden toolbar icon, the intro modal over the sign-in screen, a separate Turnstile click, and a first tab that is usually not a website.
9. **Day-one systems arrive unannounced.** Challenge can KO the whole team on the first try; quests ask for systems not yet met; the clan card, breeding and Blight all compete for attention on day one.
10. **No measurement.** We cannot tell where new players drop out.

## 5. Design principles

1. **One clear next step at all times.** There is always one highlighted action, in one place, in plain words.
2. **Learn by doing.** No slideshow. Each idea is taught by the action that uses it, on the real site the player is on, with a reward at the end.
3. **Progressive disclosure.** A system appears when the player first needs it, and stays once it has appeared. Gating is presentation only: the server still allows everything, and veterans see everything.
4. **One name per thing, one home per thing.** Each system lives in exactly one tab, with the same name in the panel, the Hub, quests and notifications.
5. **Short words on screen.** At most two short sentences per card. Buttons are verbs. Costs are pips, not parenthesised text.
6. **The guide is your own creature.** The starter speaks the tutorial lines. No new mascot, no new art style, and the bond starts at minute one.
7. **Pixel art per `docs/ART.md`.** Silkscreen for headings and buttons, Jersey 10 for sentences (ADR-0064), code-drawn 16 px icons in the status/item icon style, four-tone ramps, `#1a1626` outlines, CSS `steps()` animation only and honouring Reduce motion (ADR-0036). Real renders in PRs, never mockups.
8. **Privacy is unchanged.** Nothing new leaves the device except a tutorial step number tied to the account (§9). No domains, no URLs, no page data.

## 6. The new guided welcome: "First Trail"

A short playable first session, about three minutes, on whatever site the player is already on. The intro overlay (`ONBOARDING_STEPS`) is retired; its pictures reappear inside the steps below.

### 6.1 Before the panel opens
- `onInstalled` opens one welcome page, `hub.html#welcome`, with no new permission. It is a single pixel-art screen: the Wildweb emblem, one line ("Every website is a wild place"), and an animated pixel arrow to the browser's extensions button: "Pin Wildweb, then click it." On Firefox it points to the sidebar instead (`panelKind`). Below that is a "Pick a site to start" row of three well-known curated sites, one per biome (Wikipedia, a news site, YouTube), so the first panel opens on a real website. The install notification stays as a backup.

### 6.2 The first session, in 8 steps
1. **Hello.** The panel opens on an inline welcome card, not a modal: one biome banner for the current site, "This site is a wild place: the {Biome}." and one button, **Start**, which leads straight to sign-in. Turnstile runs automatically right after OAuth returns; the "Verify and finish signup" button appears only if that check fails.
2. **Pick your tribe.** Three big cards, each with its emblem, one line of personality (Mossborn "patient, holds ground"; Emberclaw "bold, strikes first"; Tidewalkers "quick, goes everywhere"; flavour only, since tribes play the same) and the smallest-tribe bonus shown on its card *before* the pick. Button: "Join Mossborn". One small line: "You stay in a tribe for the whole season."
3. **Hatch.** The player taps the egg itself, which shakes and cracks in three taps (egg art from ADR-0055). The reveal shows the creature, its name, its type chips and **one** strength line ("Strong bite, steady guard"), not a stats table. The starter then says its first line in a speech bubble: "Hi! I'm {name}. Let's see what lives here."
4. **Something's rustling.** On a real site, the 20 s real-visit rule (ADR-0043) stays, but it becomes visible: a footprint meter fills ("Something is rustling…") instead of a paragraph. If the tab is not a website, the guide says "Open any website you like. I'll wait here." and nothing else.
5. **First catch.** A wild creature always appears for the first visit after hatching. It is an easy-tier species of the site's biome, and the catch always succeeds (the server guarantees this; see PR O3). The button is **Catch** with one energy pip. On success: a catch burst and "{Name} joined your team!"
6. **Your dex.** The Dex tab (see §8) gets a one-time pulse and the guide says "That's 2 of 50 kinds. Every biome has its own." Tapping it shows the two filled slots, then returns.
7. **Your first den.** "Every site has a den. Let's see who holds this one." → **Scout** (one pip). If the den is unclaimed or held by their tribe: "Guard it with {name}" (two pips), which claims it and shows the tribe colour on the toolbar badge: "See the badge? That's your tribe's colour here now." If an enemy holds it, the guide says "Mossborn can't guard here. We'll take it back later," skips guarding and points to the next step. Challenge is not taught in the first session.
8. **See it on the map.** "Your den is on the map." → opens the Hub Map already centred on the "you are here" pin at Den zoom, with the player's den highlighted. This step only unlocks after the real visit is credited, which fixes the 20 s fog trap. Finishing the trail pays a small reward (Shells plus an egg that hatches in 24 h: a reason to come back tomorrow), and the Next step bar takes over with day-one quests.

Skipping: a small "Skip tutorial" link is on every step. Skipping unlocks every system at once (as for veterans) and still counts in the funnel.

### 6.3 After the first session: short trails unlock the rest
Each trail is 2–4 steps, started by the Next step bar when its trigger happens, and rewarded with a few Shells. Hidden cards and tabs appear when their trail starts.

| Trail | Trigger | Teaches | Unlocks in the UI |
|---|---|---|---|
| 1 First steps | hatch | catch, dex, scout, guard, map | Here tab, Dex, Map |
| 2 Your team | second creature caught | creature detail, spend a training point, types | Team tab |
| 3 Daily quests | end of trail 1 | claim a quest, streak, reroll | Quests tab |
| 4 Rivals | first enemy-held den scouted, or day 2 | practice fight (spar), challenge, KO, Tend | Challenge button, Practice fight |
| 5 Eggs | first egg owned | incubation, hatching | Eggs section in Quests |
| 6 The Blight | first Blighted site or spawn | cleanse, Blighted creatures, Hearts | Blight row, Hub Blight tab |
| 7 Battle prep | after the first challenge | techniques, held items, orders presets | Battle prep fold in creature detail |
| 8 Breeding | 2+ healthy creatures at level 5+ | pairs, cooldown | Breed in Team |
| 9 Clans | day 3, or first den flip | what a clan is, browse or found | Tribe tab clan section |

Day-one quests are drawn only from systems the player has unlocked (catch, scout, guard, dex). This is a client filter on reroll suggestions plus a server rule for the first 3 days, in PR O4.

## 7. The persistent "Next step" element

- A one-line bar pinned under the panel header: a small pixel icon, one sentence, one button. Example: `▸ A wild Glowmoth is here  [Catch]`. Tapping the sentence expands it into the guide bubble with one more line of context. The bar is never empty: when nothing is urgent it shows a gentle ambient suggestion.
- It is driven by a pure, tested function `nextStep(state)` in a new `extension/src/next-step.ts`, which picks the first match in this priority order:
  1. Blocking: sign in → pick tribe → hatch.
  2. The active trail's current step.
  3. Urgent: a den you guarded was taken, a creature can be tended now, a quest can be claimed, an egg is ready.
  4. Here: a wild creature on this site, an unscouted den here, Blight here.
  5. Ambient: the nearest daily quest, "Visit a {Biome} site to find {type} creatures", or "Your team is resting: back in 2h 10m".
- The same model feeds the Hub header (a smaller copy, so the Map is not a dead end) and replaces the "While they rest" list, which becomes ambient suggestions.
- The `?` button becomes **Guide**: a list of trails with checkmarks, where any trail can be replayed.

## 8. Navigation and naming cleanup

### 8.1 Side panel: four tabs instead of one scroll
A bottom tab bar with 16 px code-drawn icons, remembered per device. Each tab appears when its trail unlocks it.

| Tab | Contains (moved from today's Home) |
|---|---|
| **Here** (default) | Site card (biome, weather line), wild creature, den (Scout / Guard / Challenge), Blight on this site. Guard becomes one button that opens a creature picker, instead of up to five "Guard with X" buttons. |
| **Team** | A compact roster list (sprite, name, level, status chip, KO timer, Tend) → tap for creature detail: stats and training, blight care, and a **Battle prep** fold holding the loadout, item and orders editors (presets first, the JSON editor behind "Advanced"). Breed lives here. |
| **Quests** | Daily and weekly quests, streak, Eggs. |
| **Tribe** | Tribe standing, your clan (found, browse, roster, hall), tribe bonus. |

The header keeps: the Wildweb wordmark, **Map** (renamed from "Open the Hub"), **Guide** (was `?`) and the Settings gear. The energy pips move into the header so they are visible on every tab. The duplicate "Current site: x" line goes, because the site card already names the site. The legacy "Care" number is hidden from cards and the reveal until care actions exist (it stays in data).

### 8.2 Hub
- Product name: stop saying "Hub" in the UI. The tab title and button become **Map** ("Wildweb Map" in the page title); `hub.html` keeps its file name.
- Tabs: **Map · Team · Dex · Blight**. Creatures is renamed Team to match the panel. **Dex becomes real**: the dex grid moves here from the bottom of the side panel, and the panel's Team tab links to it. **Clan is removed from the Hub** until it has a real view, because a tab that only points somewhere else is worse than no tab.
- The Map opens on "you are here" at Den zoom when opened from the panel (`hub.html#here`), and at World otherwise. This is still local only and fetches nothing extra (ADR-0132).
- Zoom names everywhere: **World / Region / Den**. Player copy stops saying "Close"; code identifiers can stay.

### 8.3 Glossary (one word per idea)
| Say | Don't say |
|---|---|
| wild creature | spawn |
| this hour's wildlife | World Pulse, slot |
| practice fight (free) | spar scouted den (free, local) |
| Map | Hub |
| Den (zoom) | Close |
| the wilds (a site not on the curated list) | deep wilds, untamed wilds |
| rest / resting | KO (except in the battle log) |
| Tend | heal, care (when meaning Tend) |
| energy (shown as pips) | "(2 energy)" in button text |
| times in the player's own clock ("tomorrow morning", "at 4 pm") | UTC |

## 9. Copy guidelines
- At most two sentences per card, and no sentence over about 20 words. Move detail to the guide bubble or the Guide page.
- Buttons are verbs with an object: "Catch", "Scout this den", "Guard with Bognewt", "Tend". Costs are pips drawn after the label, never text in brackets.
- Speak to the player ("you", "your team"). The guide speaks as the starter, in the first person, warmly and briefly.
- Every empty state says what to do next, never only why there is nothing ("No wild creature here this hour. Try another site, or come back at 3 pm.").
- No internal names, ids or units: no ADR terms, UTC, JSON, ids, "local". Privacy lines stay, in plain words.
- Rewrite `settlingText`, `noSpawnText`, `quietWildsText`, `pulseWaitingText`, `WHILE_THEY_REST` and the `error-copy.ts` entries to these rules in one copy PR (O12).

## 10. Measuring it

Privacy first, per ADR-0043: no domains, URLs, den keys, page data or timings tied to a site are ever sent or stored for this.

- **Server-side milestones we already have.** Signup, tribe, hatch, first catch, first scout, first guard, first challenge, first tend and first quest claim are all rows with timestamps in tables the server already keeps. A service-role-only SQL view `onboarding_funnel_daily` aggregates them by signup day as **counts and median minutes only** (no per-player export), read by a local script `scripts/funnel-report.ts`.
- **Trail progress.** `profiles.trail_done` (finished trails as a 9-bit record, since trails finish out of order), `trail_steps` (the First Trail's five steps as bits), `trail_skipped_at` and `trail_show_everything`, set by `POST /me/trail` under the normal rate limit (bits only add). This also lets trails follow the player across devices. It is the only new data, and it holds no browsing information. Built in O4 (ADR-0128, migration 0061), with the count-only `onboarding_funnel` function and `pnpm funnel`.
- **On-device only.** Panel opened, welcome page seen and "Skip tutorial" pressed are kept in `chrome.storage.local["wildweb.funnel"]` as counters, and shown to testers under Settings → About → "Tutorial stats" so they can paste them into feedback. They are never sent.
- **Targets for the alpha** (about 100 players): signed in → hatched ≥ 90%; hatched → first catch ≥ 85%, with a median under 2 minutes; First Trail finished ≥ 60%; back the next day ≥ 40%.

## 11. Implementation plan (small PRs, ordered to avoid conflicts)

In-flight PRs and the files they hold: #110 `sidepanel.ts` (a Settings button), `hub/main.ts`, atlas; #118 `art.ts`, `creature-art.ts`; #99, #101, #113, #114, #115 `hub/main.ts`, `atlas-view.ts`, `hub.css`, `den-card.ts`; #111, #117 atlas only; #121 `visits.ts`, `background.ts`. Rule: **no onboarding PR touches `sidepanel.ts`, `hub/main.ts`, `hub.html`, `hub.css` or `background.ts` until the PRs holding them have merged.** O2–O4 touch none of those and can start at once.

| # | Branch | What | Files | Can start |
|---|---|---|---|---|
| O1 | `design/onboarding-v2` | This doc + ADR-0123 | `docs/` | now (this PR) |
| O2 | `feat/next-step-model` | Pure `next-step.ts` (priority rules), `trail.ts` (trail steps, triggers, unlock set, `wildweb.trail` storage, veteran/skip handling), glossary constants; unit tests only, no UI | new `extension/src/next-step.ts`, `trail.ts`, `test/next-step.test.ts`, `test/trail.test.ts` | now |
| O3 | `feat/first-wild` | Guaranteed first wild: `rollWorldSpawn` gets `firstWild` (chance 1, easy tier, biome species) when the player has 0 catches and is past hatch; `attempt_catch` treats it as a sure catch; server re-derives from its own catch count, so the client can't forge it | `shared/src/encounter.ts`, `server/src/encounters.ts`, migration **0043** if the SQL checks the chance, tests | now |
| O4 | `feat/onboarding-progress` | `profiles.trail_done` (9-bit) / `trail_steps` / `trail_skipped_at` / `trail_show_everything`, `POST /me/trail`, `/me` exposes them; day-1–3 quest pool limited to unlocked systems (pinned per day/week); count-only `onboarding_funnel(p_from, p_to)` (service role only) + `scripts/funnel-report.ts` (ADR-0128) | migration **0061**, `server/src/app.ts` (routes), `shared/src/quests*`, `supabase/test/`, `server/test/` | now |
| O5 | `refactor/panel-split` | Mechanical split of `sidepanel.ts` into `extension/src/panel/{here,team,quests,tribe,settings,shell}.ts`, no behaviour change, e2e unchanged | `sidepanel.ts`, new `panel/` | after #110, #118 |
| O6 | `feat/panel-tabs` | Bottom tab bar, header (Map, Guide, gear, energy pips), Dex link, duplicate site line removed, Care hidden; e2e selectors | `panel/shell.ts`, `sidepanel.css`, `e2e/extension.spec.ts` | after O5 |
| O7 | `feat/team-tab` | Compact roster + creature detail, Battle prep fold (presets first, JSON under Advanced), single Guard button + picker | `panel/team.ts`, `panel/here.ts`, `flow.ts` | after O6 |
| O8 | `feat/welcome-flow` | Welcome page `hub.html#welcome`, inline hello card, auto-Turnstile, tribe cards with bonus shown first, tap-to-hatch, new reveal, starter speech bubble; retire `ONBOARDING_STEPS` (new version key) | `background.ts` (onInstalled), `hub.html`/`hub/welcome.ts`, `onboarding.ts`, `panel/shell.ts`, `auth.ts`, e2e | after #121 and the hub PRs (#99, #110, #113, #114, #115) |
| O9 | `feat/next-step-bar` | Next step bar + guide bubble wired to O2; First Trail end to end, including "see it on the map" (`hub.html#here`, centred on the pin, den highlighted) and the trail reward | `panel/shell.ts`, `panel/here.ts`, `hub/main.ts` (small hook), `sidepanel.css` | after O3, O4, O8 |
| O10 | `feat/trails` | Trails 2–9 and their unlocks, Guide page, "Show everything" setting, veterans (hatched before release) auto-unlocked | `trail.ts`, `panel/*`, `settings.ts` | after O9 |
| O11 | `feat/hub-tabs` | Hub tabs Map · Team · Dex · Blight; real Dex grid (moved from the panel); Clan tab removed; "Map" naming; World/Region/Den copy | `hub.html`, `hub/main.ts`, `hub/dex.ts` (new), `hub.css` | after the hub PRs merge; parallel to O7 |
| O12 | `copy/plain-words` | Copy pass per §8.3 and §9: panel-state, encounter, quests, error-copy, notify; local times instead of UTC | those files + tests | after O6 |
| O13 | `feat/tutorial-stats` | On-device funnel counters + Settings → About "Tutorial stats" | `trail.ts`, `panel/settings.ts` | after O10 |
| G1 | `graphics/onboarding-ui` | Guide speech-bubble frame, tab icons (Here, Team, Quests, Tribe), footprint meter, egg tap frames, toolbar arrow, trail badges, Next step bar frame, code-drawn per ART.md; preview sheet for Mikey | `extension/src/pixel-icons.ts`/new icon module, `*.css` | after #118; needed by O6, O8, O9 |

Each PR adds its own ADR (code ADRs below 0130 from 0124 on) and real screenshots via `pnpm shots` (new `welcome`, `trail-<n>` and `tabs` views added in O8/O9). Player-visible PRs (O6–O11, G1) wait for Mikey's yes on the screenshots.

## 12. Risks and open questions
- **The guaranteed first catch and the economy.** It gives out one extra common creature per account. This is harmless, but it must not be farmable: it keys on the server-side catch count, so new accounts gain nothing that signup (Turnstile) doesn't already limit.
- **Hiding systems from returning alpha testers.** Handled by auto-unlocking everything for anyone who hatched before the release, plus the "Show everything" setting.
- **Side-panel width.** Four tabs fit at the minimum side-panel width with 16 px icons and short labels. This gets checked on real 320 px screenshots in O6.
- **Firefox.** Its sidebar has no pinning step, so the welcome page shows the Firefox variant. This needs a real Firefox smoke test, which is still owed (DEPLOY.md).
