# Wildweb: real-world data → dynamic in-game events (research, 2026-12-31)

Repo read at origin/main `d42623d` (bustle.md, clans.md, living-world.md, titans.md, ADR-0034/0037, scheduled.ts). No code changes.

## Ranked mappings (fun per effort)

| # | Real-world source (licence · limits · freshness) | In-game event | Rides on | Effort | Safety |
|---|---|---|---|---|---|
| 1 | **Sun/moon/eclipses/solstices**, computed in `shared/` (no API, no licence) | Full moon: nocturnal spawns ×2 world-wide for the night. New moon: Glowfall odds up. Eclipse (real date): a 3 h world-wide "Eclipse" signature weather, Titanborn odds up, banner days ahead. Solstice/equinox: one-day festival quest set. Spring/neap tides from moon phase raise Reef Riptide odds (replaces a NOAA tides feed) | weatherAt override, spawn multipliers, quests | S | none |
| 2 | **Meteor showers**, IMO calendar: free for any purpose incl. commercial, credit "Source: IMO – imo.net"; don't republish the whole dataset. Yearly; bundle ~10 peaks in `data/events/` | "Starfall" nights on peak dates: falling-star pickups in the Highlands (ADR-0073 particles), Starshard material, "catch during Starfall" quest | events data, materials, quests, ambient layer | S | none |
| 3 | **Aurora / geomagnetic Kp**, NOAA SWPC JSON (`noaa-planetary-k-index-forecast.json`, 3-hourly, with NOAA G-scale). US gov public domain (don't imply endorsement) | Kp ≥ 5 (G1+): Aurora forced in the Highlands for the next 3 h block. G3+: Glowfall in the Caverns too. Fits the existing 3 h weather block exactly | pulse.events → weatherAt | S | none |
| 4 | **Festivals calendar**: a curated, bundled yearly list (Lunar New Year, Holi, Nowruz, Halloween, Día de Muertos, Diwali, winter holidays…). Nager.Date API is free only for private/non-profit use, commercial use needs sponsorship, and it leaves out Islamic holidays, so bundle instead | Multi-day festivals: lanterns/market stalls in the Bazaar, themed quest chain, cosmetic reward, map banner | events data, quests, bustle festival flag | S–M | Neutral, inclusive framing. No religious mechanics |
| 5 | **Wikipedia attention spikes**: pageviews top list (Analytics API, CC0), already fetched daily by bustle. 200 req/min with a User-Agent | "News Storm": the Swamp gets Thunderhead when the day's total spike z-score passes a threshold. Release-day spikes for films and games spill a Canopy Storm into the Jungle | bustle pipeline (no extra fetch), weather override, rumours | S (after L1) | **Use numbers only, never titles.** On Dec 30 the #2 article was ".xxx". Deaths and disasters drive many spikes |
| 6 | **Hacker News front page**: official API is MIT with no rate limit, but gives story IDs only, so scores mean one call per item | "Launch Day" in the Caverns: when the front page runs hot (sum of top-30 points over a threshold), Glowfall plus Circuit-type spawns | weather override, abundance boost | S | Numbers only. No titles or users |
| 7 | **Real weather extremes**: Open-Meteo, CC BY 4.0, **non-commercial only**, under 10k calls/day (limited per Cloudflare user). One multi-coordinate call covers ~24 fixed anchor cities | The hottest anchor that day → "Ember Surge" (Swelter battle weather, Ember +) in a seeded biome. The coldest → Snow in the Highlands. The wettest → Downpour in the Jungle | weather override, battle v2 ambient weather | M | Skip anchors under official heat alerts? Never name cities. **Monetisation (cosmetics) would count as commercial → paid plan or switch source** |
| 8 | **Internet outages**: Cloudflare Radar API, CC BY-NC 4.0 (Mikey accepted), needs `RADAR_API_TOKEN` | "The web grows quiet": a global-only count of active outages gives a mild Blight spread +10% and doubled Cleanse rewards (a call to help, not a loss) | Blight adapt%, cleanse rewards | M | No country names. Cap the effect. Off during big humanitarian events (manual kill switch) |
| 9 | **Earthquakes**: USGS GeoJSON feeds, updated every minute, US public domain, credit "U.S. Geological Survey" | "Deep Tremor": M6+ events with PAGER `alert` null/green and `tsunami=0` only, shown 24 h later. Crystal seams open in the Caverns (+materials) | materials, rumours ("the Caverns rumble") | S | **Optional.** Skip yellow/orange/red alerts (they signal casualties or losses). No place names |
| 10 | **Air quality/pollen**: Open-Meteo air-quality API (same terms as #7) | Spring "Spore Drift" in the Jungle/Reef when anchor-city birch or grass pollen is high: Verdant spawns up | abundance, ambient | M | Low fun. Same commercial caveat |
| 11 | **Sports**: openfootball football.json (CC0) is fixtures/results only, not live. TheSportsDB and SportScore free tiers carry attribution or plan terms | "Derby Day" Bazaar crowds | bustle | M | Low value. **Skip for now** |
| 12 | **Steam top games**: Steam Web API, key required, 100k calls/day; data is Valve's property, licensed for display to end users | Jungle launch storms | n/a | M | **Skip.** #5 already catches release days without the brand/terms baggage |

GitHub trending has no official API. Search allows 10 unauthenticated requests/min and is a poor proxy, so I'd skip it and let #6 cover the Caverns.

## First slice (no keys, no paid licences, 1 extra subrequest/hour)

**#1 Sky calendar, #2 Starfall, #3 Aurora nights, #4 Festivals.** Three of them are pure functions over bundled data. Only Kp needs a fetch. Every one is a happy event (no tragedy risk). Next: #5 News Storms once the bustle L1 pipeline lands, then #6.

## Tiny generic "world events" pipeline

- **Data:** extend the `world_events` table that titans T1 already plans with `kind = 'real'`, `source`, `starts_at`, `ends_at`, `biome | null`, `intensity`, `effect jsonb` (weather override, spawn/material multipliers, quest tag) and `copy_key`. `copy_key` points at curated text in `data/events/copy.json`, never at free text from a feed.
- **Calendar events** (sky, meteors, festivals): `shared/src/world/calendar.ts` + `data/events/calendar-YYYY.json`, shipped each release. Zero fetches.
- **Fetched events:** fold the fetches into the existing crons, adding none. Daily `0 0 * * *` (season tick) takes Open-Meteo (1 call) and the Wikimedia stats bustle already has. The hourly `0 * * * *` tick takes SWPC Kp (1 call) and the HN top list (1 call + ~10 items/hour, rolling). Parse to numbers, apply thresholds, upsert rows. Well under 50 subrequests and 10 ms CPU, since the work is mostly I/O plus a few comparisons.
- **World pulse:** `world_tick()` copies active events into `pulse.events` (already in the pulse sketch). `weatherAt` / `rollWorldSpawn` read overrides from the pulse, so catch verification still re-derives exactly. A weather override is a rule input, so pin it with tests.
- **Client:** a side-panel/Hub banner ("Starfall tonight in the Highlands", countdown) and an `effects` hook into the ADR-0073 ambient layer (aurora ribbon, falling stars, lanterns). Quest templates gain an `event` condition. Rumour lines come from `copy_key`.
- **Privacy (ADR-0043):** every feed is fetched server-side. Clients only read `GET /world`. Nothing about a player's sites is involved.
- **Safety:** curated copy only. No real names, places, titles or casualties. Per-source kill switch (`EVENT_SOURCES_OFF`). Disaster-adjacent sources get the 24 h delay and gentle positive framing. Credits go in the About panel (IMO, NOAA SWPC, USGS, Open-Meteo, Wikimedia, Cloudflare Radar).

## Sources
- Open-Meteo terms: https://open-meteo.com/en/terms
- NOAA SWPC data: https://www.swpc.noaa.gov/content/data-access · NWS/NOAA public domain: https://www.weather.gov/disclaimer
- USGS feeds: https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php · USGS public domain: https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits
- IMO data use: https://www.imo.net/about/using-imo-data · calendar: https://www.imo.net/calendar
- Nager terms: https://nagerholidays.com/legal/termsofservice · repo: https://github.com/nager/Nager.Date
- Wikimedia rate limits: https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits · reuse: https://www.mediawiki.org/wiki/Wikimedia_APIs/Content_reuse
- HN API: https://github.com/HackerNews/API
- GitHub search limits: https://docs.github.com/en/rest/search/search
- Cloudflare Radar licensing: https://radar.cloudflare.com/about
- Steam Web API terms: https://steamcommunity.com/dev/apiterms
- openfootball: https://github.com/openfootball/football.json
