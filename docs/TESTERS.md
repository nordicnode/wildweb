# Wildweb closed alpha: tester guide

Thanks for testing Wildweb. It is a game that lives in your browser's side panel (the sidebar, in Firefox): every website belongs to a biome, and you and your tribe hold dens on sites with your creatures. This is an early alpha, so expect rough edges and resets.

## Which browser?

- **Microsoft Edge**: install from the Edge Add-ons link Mikey sends you (once it is approved). It updates by itself.
- **Google Chrome**: follow the steps below. Chrome testers install the zip by hand until Wildweb is on the Chrome Web Store (planned for March 2027).
- **Firefox** (desktop, version 140 or newer): install the signed `.xpi` Mikey sends you, or, before that is ready, load the zip temporarily as described in [Install in Firefox](#install-in-firefox).

Use a normal window. Wildweb does not run in Incognito, InPrivate or Private Browsing windows.

## Install in Chrome (Load unpacked)

You will get a file named like `wildweb-extension-v0.1.0-chrome-testers.zip`.

1. **Unzip it into a folder you will keep**, for example `Documents/Wildweb`. Chrome runs the extension from that folder, so do not delete or move it afterwards.
   - Windows: right-click the zip → **Extract All**.
   - macOS: double-click the zip.
   - The folder you choose must directly contain `manifest.json`.
2. Open a new tab and go to `chrome://extensions`.
3. Turn on **Developer mode** (switch in the top-right corner).
4. Click **Load unpacked** and select the folder from step 1 (the one containing `manifest.json`).
5. The **Wildweb** card appears. Click the puzzle-piece icon in the toolbar and pin Wildweb so its icon stays visible.
6. Click the Wildweb icon to open the side panel, then **Sign in with GitHub** or **Sign in with Google**.

Chrome may show a banner about developer-mode extensions when it starts. That is expected for hand-installed extensions; you can close it.

### Updating to a new version

When you get a new zip, unzip it **over the same folder** (replace the old files), then on `chrome://extensions` click the **reload** arrow on the Wildweb card. Your game progress is on the server, so you keep it. If you load it from a different folder instead, remove the old Wildweb card first.

### Removing it

On `chrome://extensions`, click **Remove** on the Wildweb card, then delete the folder.

## Install in Firefox

**Signed `.xpi` (preferred).** Open the `wildweb-...xpi` file Mikey sends you in Firefox (drag it onto a Firefox window, or open the download), then click **Add**. Firefox lists what Wildweb needs and the data it sends (your account sign-in, your email address held by the sign-in service, and the site you act on). It stays installed and keeps your progress.

**Temporary install (before the signed file exists).** You will get a file named like `wildweb-extension-v0.1.0-firefox.zip`.

1. Unzip it into a folder you will keep (the folder must directly contain `manifest.json`).
2. Open a new tab and go to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select the `manifest.json` file inside that folder.
4. Wildweb's sidebar opens by itself. Later, click the Wildweb button in the toolbar to show or hide it (if it is hidden, open the puzzle-piece **Extensions** menu and pin Wildweb).
5. Click **Sign in with GitHub** or **Sign in with Google**.

A temporary add-on is removed when Firefox restarts; load it again the same way (your game progress is on the server). To update, unzip the new version over the same folder and click **Reload** on the Wildweb card in `about:debugging`. For console errors, click **Inspect** on that card.

## What Wildweb can see

Wildweb looks at the address of the tab you are on to work out its biome and badge, on your computer only. It never reads your history, forms, passwords or full page text. By default it reads the site's name and the page title; if you turn on the optional **Sharper sorting** setting in Settings it also reads page metadata on your device and discards it, never sending or storing it. The only thing it sends is the site you act on, when you press an action button such as Scout. The full privacy policy is linked from the store listing.

## Playing the game

- **Browse as usual.** Each site you spend a little time on is a place in one of six biomes. Open the side panel to see what lives there, scout it, and catch wild creatures.
- **Pick a tribe and hold dens** on the sites you love. Guard them with your creatures, challenge dens held by other tribes, and watch the last battle at a den replay on its card. A creature that loses rests for 8 hours and heals at home; nothing ever dies and nothing can be stolen.
- **Train, bond and evolve.** Creatures gain levels and bond with you as you play. Spend training points where you want them, set techniques, a held item and battle orders, and take practice fights to test your team. A grown, bonded creature can evolve along one of four paths, by weather, time of day, biome or held item.
- **Quests, Shells and the Trader.** Daily and weekly quests pay Shells and more, with a streak bonus and a swap when a quest does not suit you. Spend Shells at the Trader, forage once a day at a site for materials, and hatch and breed eggs.
- **Villages, seasons and the Blight.** Busy dens grow into villages on the Map that remember regular visitors. A four-week season clock ranks every tribe by Renown. Cleanse the Blight in the biomes you visit and join the strikes on its Hearts; the Chronicle and your Log tell you what happened while you were away.

## Reporting bugs

Send bug reports to Mikey the way he asked you to (the alpha chat or email). A good report has:

1. **What you did**, step by step.
2. **What you expected** and **what happened instead**.
3. **When** it happened (date and time with your time zone).
4. **Your version and browser**: on `chrome://extensions` (or `edge://extensions`, or `about:addons` in Firefox) the Wildweb card shows the version; your browser version is under **Help** → **About**.
5. **A screenshot** of the side panel if something looks wrong.
6. **Console errors**, if you are comfortable: right-click inside the side panel → **Inspect** → **Console** tab, and copy any red lines. For the background part, click **service worker** on the Wildweb card in `chrome://extensions` and copy red lines from its Console.

Before sending a screenshot or console text, check it does not show anything private from other tabs. Never send your password or any sign-in codes; nobody on the project will ask for them.

## Known alpha limits

- Sign-in uses the button shown in the panel (GitHub, Google, or both, depending on the build). If a sign-in window closes or says the app is not available to you, use the other button if there is one, or ask Mikey.
- Game data may be reset between alpha versions.
- To delete your account and game data, ask Mikey; a self-service delete button comes later.
