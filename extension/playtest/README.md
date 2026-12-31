# Playtest harness (ADR-0075)

`pnpm playtest` builds the extension and plays it in headless Chromium like a
player, with a fresh Playwright profile per run. Nothing reaches the network.

```sh
pnpm playtest                          # full: fresh + veteran -> /tmp/wildweb-playtest
pnpm playtest --quick                  # ~2 min subset (a local gate)
pnpm playtest --profile veteran --flicker-only --out /tmp/pt   # just the zoom-flicker probe
pnpm playtest --cpu                    # add the hottest functions per pan/zoom run
pnpm playtest --trace                  # add a Chrome trace of a wheel zoom
pnpm playtest --wait-load 6            # wait for the 1-min load average to drop first
```

Profiles: **fresh** (plain build, signed out, empty storage, DPR 1) and **veteran**
(a demo-API build, signed in via `shots/demo-api.ts`, map explored, 900 held dens,
a 12-creature roster, DPR 2).

Output in the out dir: `report.html` (thumbnail per step, flagged steps in red),
`report.md`, `metrics.json` (steps, frame stats, settle times, heap), PNGs, and
`<profile>-flicker-frames/` (CDP screencast JPEGs of the wheel-zoom flicker probe
over Canopy Throne, plus `probe.json`).

Exit code 1 when any step had a page error or a failed check (timed-out wait,
missing element, needed chunk dropped with nothing pending, pan past the world
edge, controls off-screen, wheel snap-back, a lair or keep drawn without its art).
Console noise alone does not fail it. Frame times on a software-rendered headless
box are a pessimistic floor; compare runs on the same machine. Not run in CI.
