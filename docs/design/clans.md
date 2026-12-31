# Clans (design, 2026-12-31)

Mikey (2026-12-31 12:08): "more ways to allow cooperative and competitive play, especially in regards to clans." Lead decisions below (Hark, lead dev); revisit as the player base grows.

## Today
Three tribes (mossborn, emberclaw, tidewalkers), picked at signup. Dens belong to the tribe; any tribemate can guard (3 posts each); battle v2 den fights already put creatures from different tribemates side by side (3 defenders). Blight Hearts are tribe-wide co-op with one HP pool. Everything else is solo.

## Decisions
- Clans live **inside one tribe**; no cross-tribe clans. Roster cap **12** to start (raise toward 30 later).
- Names are built from **curated word lists** (no free text, ~0 moderation). Banner = seeded procedural pixel parts (Hark draws the generator).
- Founding costs 0 energy. Leader + officers; leadership passes on after 14 days inactive.
- Anti-abuse: account 3+ days old to found/join; 24 h cooldown after leaving; contributions count after 24 h in the clan; per-member daily cap on goal contribution.
- Solo players keep a matching path to rewards (solo goals); nothing gameplay-critical is clan-only.
- Privacy (ADR-0043): clan views never show which sites a clanmate browses; wild-den clan presence is a count, never names; pings point only at curated landmarks or the clan's own dens.

## Phases
1. **Clans v0 (code agent, after B4):** `clans`, `clan_members` tables; `POST /clans`, `/clans/join`, `/clans/leave`, `GET /clans/:id`; clan in `/me`; text clan card. **Weekly clan goal** (one seeded goal from existing counters, 3 reward tiers in Shells/eggs; one `clan_week` row). **Clan credit on Blight Hearts** (group contributors by clan, rank per member in size brackets; top clan names the cleansed region from word lists → permanent map label, `landmark_names` table). Hark: banner generator, crest, label style.
2. **Next:** preset pings/emotes (`clan_pings` ring buffer of 50, ~12 icons); clan den network (banner on dens mostly guarded by clanmates; 3+ nearby = stronghold +10%); gifting eggs/materials to clanmates (1/day, 3-day account age, not in first 24 h). Hark: emote icons, lair banner pole.
3. **After doubles and materials:** async 3v3 ladder vs saved ghost squads (no KOs, weekly cosmetic rank); clan treasury (Task 15 materials); clan hall lair that grows with weekly activity.
4. **When ~6+ clans exist:** clan wars / territory seasons (weekly score from den flips and hold time per member, diminishing repeat flips, same-tribe clans can't score off each other, truce windows). Roaming titan raids wait on the titans brand policy.
