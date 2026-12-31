# Clans (design, 2026-12-31)

Mikey (2026-12-31 12:08): "more ways to allow cooperative and competitive play, especially in regards to clans." Lead decisions below (Hark, lead dev); revisit as the player base grows.

## Today
Three tribes (mossborn, emberclaw, tidewalkers), picked at signup. Dens belong to the tribe; any tribemate can guard (3 posts each); battle v2 den fights already put creatures from different tribemates side by side (3 defenders). Blight Hearts are tribe-wide co-op with one HP pool. Everything else is solo.

## Decisions
- Clans live **inside one tribe**; no cross-tribe clans.
- **Clans must scale to thousands of members** (Mikey, 2026-12-31 12:12). No small roster cap; a soft cap (e.g. 5,000) only as an abuse guard. Design for it from v0:
  - **Warbands:** a clan is split into warbands of up to ~12 for day-to-day coordination (pings, den rosters, small goals). Members auto-join an open warband; officers can move people. Big clans feel like a nation, warbands feel like a crew.
  - **Ranks:** leader, officers (cap ~1 per 50 members), warband captains, members. Leadership passes on after 14 days inactive.
  - **Scale-safe data:** goals and scores are aggregate counters updated by increments (no per-member fan-out, no N+1); rosters are paginated and searchable; `GET /clans/:id` returns summary + top contributors, never the full roster; clan totals cached per hour in `world_tick()`.
  - **Fair competition across sizes:** clan rankings use per-active-member rates and size brackets, and weekly goals scale with active members (log-scaled), so a 30-player clan can still win its bracket; huge clans score on totals in their own bracket.
  - **Contribution caps** per member per day so alts or bots can't carry a clan.
- Names are built from **curated word lists** (no free text, ~0 moderation). Banner = seeded procedural pixel parts (Hark draws the generator).
- Founding costs 0 energy. Roles as above.
- Anti-abuse: account 3+ days old to found/join; 24 h cooldown after leaving; contributions count after 24 h in the clan; per-member daily cap on goal contribution.
- Solo players keep a matching path to rewards (solo goals); nothing gameplay-critical is clan-only.
- Privacy (ADR-0043): clan views never show which sites a clanmate browses; wild-den clan presence is a count, never names; pings point only at curated landmarks or the clan's own dens.

## Phases
1. **Clans v0 (code agent, after B4):** `clans`, `clan_members` tables; `POST /clans`, `/clans/join`, `/clans/leave`, `GET /clans/:id`; clan in `/me`; text clan card. **Weekly clan goal** (one seeded goal from existing counters, 3 reward tiers in Shells/eggs; one `clan_week` row). **Clan credit on Blight Hearts** (group contributors by clan, rank per active member in size brackets; top clan names the cleansed region from word lists → permanent map label, `landmark_names` table). Hark: banner generator, crest, label style.
2. **Next:** preset pings/emotes (`clan_pings` ring buffer of 50, ~12 icons); clan den network (banner on dens mostly guarded by clanmates; 3+ nearby = stronghold +10%); gifting eggs/materials to clanmates (1/day, 3-day account age, not in first 24 h). Hark: emote icons, lair banner pole.
3. **After doubles and materials:** async 3v3 ladder vs saved ghost squads (no KOs, weekly cosmetic rank); clan treasury (Task 15 materials); clan hall lair that grows with weekly activity.
4. **When ~6+ clans exist:** clan wars / territory seasons (weekly score from den flips and hold time per member, diminishing repeat flips, same-tribe clans can't score off each other, truce windows). Roaming titan raids wait on the titans brand policy.
