# Wildweb closed alpha: tester guide

Thanks for testing Wildweb. It is a game that lives in your browser's side panel: every website belongs to a biome, and you and your tribe hold dens on sites with your creatures. This is an early alpha, so expect rough edges and resets.

## Which browser?

- **Microsoft Edge**: install from the Edge Add-ons link Mikey sends you (once it is approved). It updates by itself.
- **Google Chrome**: follow the steps below. Chrome testers install the zip by hand until Wildweb is on the Chrome Web Store (planned for March 2027).

Use a normal window. Wildweb does not run in Incognito or InPrivate windows.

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

## What Wildweb can see

Wildweb looks at the address of the tab you are on to work out its biome and badge, on your computer only. It never reads page content or your history. The only thing it sends is the site you act on, when you press an action button such as Scout. The full privacy policy is linked from the store listing.

## Reporting bugs

Send bug reports to Mikey the way he asked you to (the alpha chat or email). A good report has:

1. **What you did**, step by step.
2. **What you expected** and **what happened instead**.
3. **When** it happened (date and time with your time zone).
4. **Your version and browser**: on `chrome://extensions` (or `edge://extensions`) the Wildweb card shows the version; your browser version is under **Help** → **About**.
5. **A screenshot** of the side panel if something looks wrong.
6. **Console errors**, if you are comfortable: right-click inside the side panel → **Inspect** → **Console** tab, and copy any red lines. For the background part, click **service worker** on the Wildweb card in `chrome://extensions` and copy red lines from its Console.

Before sending a screenshot or console text, check it does not show anything private from other tabs. Never send your password or any sign-in codes; nobody on the project will ask for them.

## Known alpha limits

- Sign-in uses GitHub or Google. If Google says the app is not available to you, ask Mikey to add your Gmail address to the tester list, or use GitHub.
- Game data may be reset between alpha versions.
- To delete your account and game data, ask Mikey; a self-service delete button comes later.
