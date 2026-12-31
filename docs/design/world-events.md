# Real-world events (design, 2026-12-31)

Mikey (2026-12-31 13:35): bring real-world data and events in automatically to create dynamic in-game events. Lead decision (Hark): ship the four zero-risk, zero-key sources first. Full research with sources and licences: `docs/design/world-events-research.md`.

## First slice (E1)
1. **Sky calendar** — pure functions in `shared/` (no API): full moon doubles night spawns; new moon raises Glowfall odds; real eclipses bring a 3-hour world-wide Eclipse weather with better Titanborn odds, announced days ahead; solstices/equinoxes get a quest set; spring/neap tides raise Reef Riptide odds (call it "moon swell" in copy; "tide" is already the weekly season).
2. **Starfall nights** — the ~10 yearly meteor shower peaks bundled from the IMO calendar (credit "Source: IMO – imo.net"; do not republish the dataset): falling-star pickups in the Highlands, a Starshard material, a Starfall quest.
3. **Aurora nights** — NOAA SWPC planetary Kp JSON (public domain, every 3 h; no implied endorsement): G1+ forces Aurora weather in the Highlands for the next 3-hour block; G3+ adds Glowfall to the Caverns.
4. **Festivals** — our own curated, bundled calendar (Lunar New Year, Holi, Diwali, Eid, Halloween, Día de Muertos, …; avoid Nager.Date's non-commercial terms): Bazaar lanterns, a quest chain, a cosmetic reward.

## Next
- **News Storms** (after L1 bustle): Wikimedia pageview spike *numbers only* → Swamp Thunderhead; release-day spikes → Jungle Canopy Storm. Never show article titles.
- **Launch Day**: Hacker News front-page heat (numbers only) → Caverns event, spread over the hourly tick.
- Later / optional: Open-Meteo extremes (CC BY 4.0 free tier is non-commercial — revisit before cosmetics), Cloudflare Radar global outage count → gentle "help cleanse" Blight push with a manual off switch, USGS M6+ (green/blank alert only, 24 h delay, no places). Skip sports, Steam, GitHub trending.

## Pipeline
- Extend the planned `world_events` table: `kind='real'`, `source`, `starts_at`/`ends_at`, `biome`, `intensity`, `effect` (weather override, spawn/material boost, quest tag), `copy_key` (curated text only; feed text is never shown).
- Calendar events are pure functions over bundled `data/events/calendar-YYYY.json` (no fetches). Fetched events fold into the existing daily and hourly crons (no new cron slot): Kp hourly; later Wikimedia (from bustle) and HN.
- `world_tick()` copies active events into `pulse.events`; weather and spawn functions read overrides from the pulse so the server re-checks catches exactly.
- Client: banner with countdown in side panel and Hub; effect hooks in the ADR-0073 ambient layer (aurora curtains, falling stars, lanterns — Hark draws these); `event` condition for quest templates; curated rumour lines.
- Privacy (ADR-0043): every feed is fetched server-side; players only read `GET /world`. Safety: curated wording only; no real names, places, titles or casualties; per-source off switch; disaster sources delayed 24 h. Credits in the About panel (IMO, NOAA, later USGS/Open-Meteo/Wikimedia/Cloudflare).
