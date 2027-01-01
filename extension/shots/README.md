# Real-extension screenshots

`capture.ts` builds nothing itself; `pnpm shots` builds `extension/dist` with Vite
and then runs it. It loads the built, unpacked extension into headless Chromium
(Playwright, the same way `e2e/extension.spec.ts` does), seeds local demo data
(900 held wild dens, fog with a few unexplored patches, 12 seeded wild creatures
in the roster), and saves PNGs. Nothing reaches the network.

```sh
pnpm shots                                  # everything -> /tmp/wildweb-shots
pnpm shots /tmp/out world,region,den        # chosen views -> /tmp/out
```

Set `SHOTS_CLOCK` (an ISO time) to pin the device clock, e.g. a night hour for
the biome you want to review the living-world layer in:

```sh
SHOTS_CLOCK=2027-01-02T04:30:00Z pnpm shots /tmp/out region,close
```

Run from the repo root (a relative out dir is relative to where you ran it).
Needs Playwright's Chromium once: `pnpm --filter @wildweb/extension exec playwright install chromium`.

| View | Output | What |
|---|---|---|
| `world` | `hub-1-world.png` (1600x1048) | Hub map, World view (`wildwebMap.reset()`) |
| `region` | `hub-2-region.png` | Region view over the jungle (`flyTo(129, 117, 16)`) |
| `den` | `hub-3-den.png` | Close/Den view (`flyTo(131, 115.4, 80)`) with the nearest den card opened |
| `close` | `hub-close-<biome>.png` | Close/Den view (zoom 80) centred on one spot in each of the six biomes, no card open; use for lair/scenery review |
| `team` | `hub-team.png` | Map page Team tab, roster of `randomGenome("shots:0..11")` |
| `dex-empty` | `hub-dex-signed-out.png` | Map page Dex tab, signed out (local build) |
| `dex` | `hub-dex.png`, `hub-dex-detail.png`, `hub-dex-filtered.png` | Dex tab against the demo `/me/dex` (demo build, like `home`): grid, a caught kind's detail view, the "Caught" filter |
| `intro` | `panel-intro-<n>-<step>.png` (800x1440, 2x) | Side-panel first-run intro, one image per step |
| `panel` | `panel-after-intro.png` | Side panel after the intro (signed out in a local build) |
| `home` | `panel-home.png` (800 wide, full page, 2x) | Signed-in side panel (a second build in `dist-demo/` against the local demo API in `demo-api.ts`; ADR-0053) |
| `breed` | `panel-breed.png` | The breeding card from `home` with the picker open and two parents chosen |
| `tabs` | `panel-tab-<tab>-{full,empty}.png` (360 wide, 1x, full length), `-full@2x` set, `panel-tab-trader{,@2x}.png`, `panel-tab-<tab>-*-scrolled.png` (360x760) | Signed-in panel per bottom tab (Here/Team/Quests/Tribe) populated and empty, plus the Trader page. The `-scrolled` shots scroll a long tab to the end and check the tab bar is `position: fixed` at the bottom with the last card clear of it (prints `bar ok`/`BAR BROKEN`; a broken bar counts as a page error) |

The Hub exposes `window.wildwebMap` (`reset`, `flyTo(x, y, zoom)`, `stats`,
`markersOnScreen`) and the map host sets `data-map-state`, `data-atlas-ready` and
`data-chunks-pending`, which the script waits on so every chunk is painted.
Page console errors are printed at the end. These are the images to show Mikey
("finished product, never mockups") and to refresh `docs/screenshots/`.
