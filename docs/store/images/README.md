# Store images (ADR-0603, board task #74)

Exact-size assets for the Chrome Web Store, Edge Add-ons and AMO listings.
Nothing here is submitted anywhere by an agent; uploading stays Mikey's call.

## Promo tiles — done

Composed from the ADR-0081 banner parts (Sprout lockup, tagline, the six
founders, corner webs, stars, pixel frame) by `scripts/art/logo.ts` — re-run
`node scripts/art/logo.ts` after any logo change. Integer nearest-neighbour
scales only, no new art.

| File | Size | Used as |
|---|---|---|
| `promo-small-440x280.png` | 440×280 | Chrome small promotional tile; Edge small promotional tile |
| `promo-marquee-1400x560.png` | 1400×560 | Chrome marquee tile; Edge large tile |

`extension/test/store-listings.test.ts` pins both files to their exact pixel
sizes and checks the Chrome and Edge drafts reference them.

## Screenshots — still to capture (blocked on Chromium)

Five screenshots at 1280×800 (Chrome and Edge both take that size), captured
from the real built extension through the existing shots pipeline
(`extension/shots/capture.ts`, `pnpm shots`) — never mockups, never older
renders padded or cropped to size. They are not captured yet: the pipeline
needs Playwright's Chromium (`pnpm --filter @wildweb/extension exec
playwright install chromium`), which is not installed on the build VM and
whose download needs Mikey's approval. Once it is available, capture each
scene at a 1280×800 viewport and save it under exactly these names:

| File | Scene |
|---|---|
| `screenshot-1-signed-out-panel-1280x800.png` | Side panel signed out |
| `screenshot-2-tribe-pick-1280x800.png` | Tribe pick (first-run intro) |
| `screenshot-3-starter-hatch-1280x800.png` | Starter hatch (first-run intro) |
| `screenshot-4-scouting-a-den-1280x800.png` | Scouting a den in the side panel |
| `screenshot-5-hub-map-1280x800.png` | Hub map |

When the files land, extend the dimension test in
`extension/test/store-listings.test.ts` to pin all five at 1280×800, the same
way the tiles are pinned now.
