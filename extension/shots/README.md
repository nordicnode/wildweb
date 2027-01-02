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
| `welcome` | `hub-welcome-1366.png`, `panel-welcome-{hello,signin,tribe,egg,egg-cracked,reveal,home}-{360,400@2x}.png` | First run end to end (O8): Hub welcome page, hello card, Start, sign-in, automatic human check, tribe cards, tap-to-hatch egg, reveal, home |
| `panel` | `panel-after-hello.png` | Side panel after Start on the hello card (signed out in a local build) |
| `home` | `panel-home.png` (800 wide, full page, 2x) | Signed-in side panel (a second build in `dist-demo/` against the local demo API in `demo-api.ts`; ADR-0053) |
| `breed` | `panel-breed.png` | The breeding card from `home` with the picker open and two parents chosen |
| `tabs` | `panel-tab-<tab>-{full,empty}.png` (360 wide, 1x, full length), `-full@2x` set, `panel-tab-trader{,@2x}.png`, `panel-tab-<tab>-*-scrolled.png` (360x760) | Signed-in panel per bottom tab (Here/Team/Quests/Tribe) populated and empty, plus the Trader page. The `-scrolled` shots scroll a long tab to the end and check the tab bar is `position: fixed` at the bottom with the last card clear of it (prints `bar ok`/`BAR BROKEN`; a broken bar counts as a page error) |
| `battle` | `hub-den-battle-<hub1366\|360\|400>-<mid\|final>.png` (+ `-card` clips), `hub-den-battle-reduced400-static.png` | Den card's animated battle replay (ADR-0069), signed in against the demo API (`dist-demo/`): mid-fight and after Skip at 1366x768 DPR1, 360px DPR1 and 400px DPR2, plus the reduced-motion static card at 400px DPR2 |
| `favour` | `hub-den-favour-<hub1366\|360\|400>.png` (+ `-card` clips) | Den card's village favour line (task #30, ADR-0606), signed in against the demo API: curated den card with the leader tribe colour chip at 1366x768 DPR1, 360px DPR1 and 400px DPR2 |
| `narrow` | `hub-den-narrow-<hub1366\|560\|360\|400\|fresh-hub1366\|fresh-360\|fresh-400>.png` (+ `-card` clips) | Den card stays on screen at narrow widths (task #124, ADR-0610): veteran profile with formation picker + battle replay open together at 1366x768 DPR1, 560px DPR1 (clamped beside the den), 360px DPR1 and 400px DPR2 (bottom sheet), plus a fresh signed-out profile at Hub/360/400; prints `narrow ok` with the card box, or `NARROW BROKEN` as a page error |
| `evolve` | `panel-evolve-{picker,confirm,reveal,reveal-mid,branch-looks}-{360,400@2x}.png`, `hub-evolve-team-1366.png` | Evolution (task #33, ADR-0565): the demo ibex (a genome of its own species) is ready down its item path; walks prompt → branch picker → one-way confirm → before→after reveal (mid-transition and landed) → roster with all four branch looks (weather/phase/biome demo copies beside the item path just walked) in the signed-in panel at 360px DPR1 and 400px DPR2, plus the Hub Team card at 1366x768 |
