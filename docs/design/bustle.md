# Bustle: real web traffic makes the world feel lived in (design, 2026-12-31)

Mikey (2026-12-31 12:06): population should reflect real internet traffic to each site that day. Mikey (12:10): the free Cloudflare Radar + Tranco route is fine (their CC BY-NC 4.0 / CC BY-SA 4.0 terms; credit both in the About panel; revisit before any paid feature — ADR-0702: no purchases while Radar data ships, bustle trending included).

## Privacy (ADR-0043)
Every client fetches **one fixed URL** (no domain, hash or query) and looks up its own current site **on the device**, like `classifySite`. Never use hash-prefix lookups or Tranco's per-domain rank endpoint for a player's site. Any in-game player counts mixed in are shown only with ≥ 10 distinct players per region.

## Sources
- **Tranco** top 10k, daily (`https://tranco-list.eu/download/{id}/10000`, ~187 KB CSV). No token.
- **Wikimedia pageviews** daily top articles (CC0, needs a User-Agent, 200 req/min) for day-over-day spikes. No token.
- **Cloudflare Radar** trending domains (`pct_rank_change`), free account token — **needs a Worker secret from Mikey** (`RADAR_API_TOKEN`); ship without it first and add it when set.

## Pipeline
No new cron (the Worker has 4 of the free plan's 5). The daily `0 0 * * *` tick fetches the lists (3–5 of 50 subrequests); the hourly tick processes ~420 domains per run within the 10 ms CPU budget (measure; fall back to a GitHub Action only with Mikey's OK, since workflows need his yes). Publish:
- `regions`: one byte of bustle per region + festival/quiet flags, a daily field on `GET /world`.
- `sites`: tier 0–7 per top-10k domain (~57 KB gzipped) at a fixed, long-cached URL, with a copy bundled in each release. No KV writes.
- Unranked sites take their region's bustle × 0.6.

## Score (0–1 per region per day)
- Site weight `w = 1 − log10(rank)/6`. Region base `S_r = Σ 1/rank`; `B_r = clamp((log10 S_r − P5)/(P95 − P5))` with that day's 5th/95th percentiles.
- Trend `T_r` = traffic-weighted z-score of today's log views vs 28-day median / MAD (Radar change converted the same way), capped ±3.
- `bustle = clamp(B_r · (1 + 0.3·tanh(T_r/2)))`, smoothed α = 0.5 day to day. Festival when `T_r ≥ 2` (max 3 regions/day); quiet when `T_r ≤ −1.5`. Client multiplies by the biome clock (ADR-0034), night × 0.7.

## Rendering (Hark, ADR-0073 living-world layer)
Bustle scales villagers on roads, lit windows at night, chimney smoke, market stalls at festival, trail darkness. Wandering creatures stay tied to abundance (busy places can look busy while their wildlife thins).
