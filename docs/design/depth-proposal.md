# Wildweb depth proposal (2026-12-30, Hark; awaiting Mikey)
Mikey asked: every site a game (not 1,000), dynamic events, variety, depth, guilds/clans, worldwide missions.
1. Whole web: local classifier (curated list + hostname/TLD keyword rules + page metadata only on click) assigns any site a biome; long tail = "wilds" with rarer spawns. Dens keyed by peppered SHA-256 of registrable domain so server never stores raw long-tail domains; badge snapshot by hash.
2. Browsing is play: with `tabs` permission (on-device only), visiting sites passively spawns encounters/resources computed locally from hash(domain, time window, server event seed); claiming one sends only the hash. Rule-3 change: needs Mikey's OK.
3. Dynamic events: server-published event seeds: Blight outbreaks on a biome, migrations, rare spawns, weather per site per day, world bosses, night/day.
4. Depth: creature dex (collection), resources + crafting, evolution, breeding (v0.2), traits, site "temperaments", den upgrades.
5. Clans: guilds inside tribes (5-50), clan hall, clan territories/strongholds, roles, clan wars, clan missions, shared vault.
6. World missions: global goal bars (e.g. purge 1M Blight), tiered rewards for all contributors, weekly rotation, contribution counts only.

## Purpose and co-op layer (Mikey 11:20: wants purpose, immersion, depth, reward; expand guilds/co-op)
- Story spine: the Blight is corrupting the web; seasons are chapters; world missions advance the story; the web visibly heals or rots.
- Clan expeditions (raids): timed pushes into a Blight zone or the deep wilds; roles (scout, guard, healer/carer, crafter); loot shared.
- Relay quests: a clan goal needing members to act in different biomes (one scouts news, one guards shopping...).
- Shared dens & reinforcement: clanmates stack guards; call for help; rescue/revive KO'd allies faster by caring for them.
- Clan projects: build a clan hall and world monuments with pooled resources; permanent clan perks (cosmetic + utility, never pay-to-win).
- Mentoring: veterans adopt newcomers; both rewarded.
- Rewards: clan levels, titles, banners, dex completion, rare species from co-op only.

## PvP and clan wars (Mikey 11:21: wants PvP and clan wars too)
- Den raids (async PvP): challenge any rival den; defenders' guards fight automatically; KO only, never loss of creatures.
- Duels: opt-in 1v1/3v3 with a friend or rival, ranked ladder per season, seeded battle replays.
- Clan wars: weekly declared wars between clans over a stronghold cluster; war score from den flips, defenses held, Blight cleansed; truce windows so nobody is farmed offline.
- Tribe fronts: biome-wide tribe battles during regional-war phase.
- Fairness: matchmaking by power band, newcomer shield, diminishing rewards for hitting the same player, rewards are titles/cosmetics/clan XP.

## World map design (Mikey 11:26: must scale to millions of sites/users, look like a real world map)
- Fixed procedural world: 6 biome continents; curated sites = hand-placed cities/landmarks; any other den = deterministic position from hash(den key) inside its biome's continent (villages, camps, ruins).
- Level of detail like a web map: zoomed out = tribe territory colours, Blight fog, clan banners (aggregated per tile); zoom in = regions -> settlements -> individual dens.
- Tiles: server pre-aggregates a quadtree of tiles every few minutes (Cloudflare KV/R2 cache); client loads only visible tiles; millions of dens fine.
- Privacy: long-tail dens shown with generated fantasy names; your own visited sites revealed only on your device (local reverse lookup).
- Fog of war: map is dark until you visit sites; browsing literally explores the map (personal layer stored locally).
- Rendering: PixiJS chunked pixel-art tilemap, pan/zoom, animated Blight, day/night.
