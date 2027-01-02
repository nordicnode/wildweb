import { BLIGHT, ENCOUNTER, ENERGY, TEND } from "@wildweb/shared";
import { ApiError, NETWORK_ERROR_STATUS } from "./api";
import { AuthError } from "./auth";

// Player-facing copy for every error the side panel can hit (ADR-0036). A raw
// server code or message never reaches the player: unknown codes fall back to a
// friendly generic line. DOM-free so it is unit-tested.

export type ErrorKind = "auth" | "network" | "rate" | "server" | "game";

export interface FriendlyError {
  text: string;
  kind: ErrorKind;
  /** Show a Retry button (the action can simply be tried again). */
  retry: boolean;
}

const REFILL_MIN = Math.round(ENERGY.regenMs / 60_000);

/** Copy for known game refusals, by server error code. */
export const GAME_ERROR_COPY: Readonly<Record<string, string>> = {
  already_hatched: "Your starter has already hatched.",
  account_too_new: "Your account needs to be 3 days old to found or join a clan.",
  already_in_clan: "You're already in a clan.",
  captain_taken: "That warband already has a captain.",
  clan_full: "That clan is full.",
  clan_goal_incomplete: "That clan goal tier isn't reached yet.",
  clan_not_found: "That clan doesn't exist any more. Reopen the panel.",
  forbidden: "Only the clan leader can do that.",
  invalid_clan_tier: "Pick a clan goal reward tier.",
  invalid_name: "Pick a clan name from the list.",
  invalid_rank: "Pick officer, captain or member.",
  leader_locked: "The leader's rank can't be changed here.",
  leave_cooldown: "You can join another clan 24 hours after leaving one.",
  member_not_found: "That member isn't in your clan any more.",
  name_taken: "That clan name is already taken in your tribe.",
  not_in_clan: "You're not in a clan.",
  not_member: "Join the clan to see its members.",
  officer_cap: "All officer places in this clan are filled.",
  too_new: "Contributions and rewards start 24 hours after joining.",
  warband_full: "That warband is full (12).",
  wrong_tribe: "Clans live inside one tribe.",
  breed_cap: "You've bred 2 eggs today. More tomorrow.",
  breed_cooldown: "Those creatures need rest before breeding again.",
  egg_hatched: "That egg has already hatched.",
  egg_not_found: "That egg isn't with you any more. Reopen the panel.",
  egg_not_ready: "That egg isn't ready to hatch yet.",
  same_parent: "Pick two different creatures.",
  tribe_locked: "Your tribe is locked in for the season.",
  tribe_required: "Pick a tribe first.",
  profile_required: "Finish signing up first.",
  title_owned: "You already own that title.",
  invalid_tribe: "That tribe doesn't exist. Pick one of the three.",
  insufficient_energy: `Not enough energy yet. You get 1 back every ${REFILL_MIN} minutes.`,
  post_cap: "You already have 3 creatures guarding. Wait for one to come home first.",
  creature_ko: "That creature is resting and can't fight or guard yet.",
  creature_posted: "That creature is already guarding another den.",
  last_of_species: "Keep at least one of every species.",
  starter_protected: "Your first partner stays with you.",
  release_cap: "You've released as many creatures as you can today. More tomorrow.",
  creature_not_found: "That creature isn't on your team any more. Reopen the panel.",
  own_den: "Your tribe already holds this den.",
  den_unowned: "Nobody holds this den yet. Guard it to claim it.",
  enemy_den: "Another tribe holds this den. Challenge it to take it over.",
  den_cooldown: "This den just changed hands. It can be challenged again in a few minutes.",
  conflict: "The den changed while you attacked. Nothing was spent. Try again.",
  throttled: "Catch your breath. You can challenge again in a few seconds.",
  invalid_domain: "This site can't hold a den.",
  no_battle: "No battle has been fought here yet.",
  no_spawn: "The creature has wandered off. Try another site, or come back next hour.",
  already_attempted: "You already tried for this one. New wildlife turns up each hour.",
  first_wild_claimed: "Your first creature is already on your team. Keep exploring for more.",
  catch_cap: `You've used today's ${ENCOUNTER.dailyAttemptCap} catch attempts. More tomorrow.`,
  roster_full: `Your team is full (${ENCOUNTER.rosterCap} creatures).`,
  not_ko: "That creature is already up and about.",
  tend_cap: `You've tended that creature as much as you can this rest (${TEND.maxPerKo} times).`,
  tend_cooldown: "You tended that creature recently. You can tend it again in a bit.",
  turnstile_failed: "The human check didn't go through. Try again.",
  world_unavailable: "Wild creatures are on their way. Check back in a minute.",
  turnstile_unavailable: "The human check is unavailable right now. Try again soon.",
  not_blighted: "The Blight has already left this spot. Nothing was spent.",
  wrong_biome: "Cleanse this land from a site like this one.",
  heart_cell: "A Blight Heart holds this spot. Strike the Heart instead.",
  insufficient_materials: "You don't have the materials for that recipe yet.",
  creature_not_blighted: "That creature isn't Blighted, so it needs no cure.",
  den_not_owned: "Your tribe must hold that den before a ward stone will stand there.",
  lure_active: "A stronger lure is already pulling creatures to this site.",
  egg_already_warmed: "That egg has already had a warm nest.",
  heart_gone: "That Blight Heart is already broken. Nothing was spent.",
  cell_cleansing: "This spot is fully cleansed. The Blight lifts at the top of the next hour.",
  cleanse_cap: `You've cleansed ${BLIGHT.dailyCleanseCap} times today. More tomorrow.`,
  cleanse_throttled: "Catch your breath. You can cleanse again in a few seconds.",
  strike_cap: `You've struck Hearts ${BLIGHT.dailyCleanseCap} times today. More tomorrow.`,
  strike_throttled: "Catch your breath. You can strike again in a few seconds.",
  no_training_points: "No training points left. Battles earn more.",
  training_stat_cap: "That strength is fully trained (40 points).",
  training_total_cap: "All 120 training points are assigned.",
  invalid_stat: "That isn't something you can train.",
  invalid_loadout: "Pick 1 to 4 different techniques this creature knows.",
  invalid_scroll: "That scroll does not match this creature's types.",
  scroll_missing: "You do not own that scroll yet.",
  invalid_item: "Pick a held item that exists.",
  item_not_owned: "You don't own that item yet. Earn Shells from quests and buy it at the Trader.",
  insufficient_shells:
    "Not enough Shells. Earn Shells by completing quests and claiming clan goals.",
  invalid_sku: "The Trader doesn't sell that.",
  invalid_trainer_name: "Pick a name of 1 to 20 characters.",
  egg_ready: "That egg is ready to hatch already.",
  tp_full: "That creature already has all 120 training points.",
  invalid_orders: "Check those battle orders, then try again.",
  site_unverified: "This site couldn't be found on the web, so it isn't part of the wilds.",
  site_not_playable: "This site isn't part of the game.",
  wild_site_required: "Wildweb needs an update to act on this site. Update it, then try again.",
  wilds_unavailable: "The wilds are closed for maintenance right now. Popular sites still work.",
  site_check_unavailable: "Couldn't check this site just now. Try again in a moment.",
  quest_incomplete: "That quest isn't finished yet.",
  quest_claimed: "That quest is already claimed.",
  quest_reroll_used: "You already swapped a quest today. More tomorrow.",
  quest_not_found: "That quest is no longer available. Reopen the panel.",
  evolution_unmet: "That form isn't open yet. Its path line says what it still needs.",
  already_evolved: "That creature has already evolved — reopen to see its new form.",
  invalid_branch: "That form isn't one this creature can take.",
};

function waitText(seconds: number | null): string {
  if (seconds === null || seconds <= 0) {
    return "in a moment";
  }
  if (seconds < 60) {
    return `in ${seconds}s`;
  }
  return `in ${Math.ceil(seconds / 60)} min`;
}

export function friendlyError(error: unknown): FriendlyError {
  if (error instanceof ApiError) {
    if (error.status === NETWORK_ERROR_STATUS || error.code === "network_error") {
      return {
        text: "Can't reach the Wildweb server. Check your connection, then try again.",
        kind: "network",
        retry: true,
      };
    }
    if (error.status === 401 || error.code === "unauthorized") {
      return {
        text: "Your sign-in has expired. Please sign in again.",
        kind: "auth",
        retry: false,
      };
    }
    if (error.status === 429 || error.code === "rate_limited") {
      return {
        text: `Whoa, that's a lot of clicks. Try again ${waitText(error.retryAfterSeconds)}.`,
        kind: "rate",
        retry: true,
      };
    }
    if (error.code === "tend_cooldown") {
      return {
        text: `You tended that creature recently. Try again ${waitText(error.retryAfterSeconds)}.`,
        kind: "game",
        retry: false,
      };
    }
    if (error.code === "leave_cooldown") {
      return {
        text: `You can join another clan ${waitText(error.retryAfterSeconds)}.`,
        kind: "game",
        retry: false,
      };
    }
    if (error.code === "site_check_unavailable") {
      // The site check (ADR-0043) failed closed; trying again usually works.
      return {
        text: GAME_ERROR_COPY.site_check_unavailable as string,
        kind: "server",
        retry: true,
      };
    }
    const copy = Object.hasOwn(GAME_ERROR_COPY, error.code) ? GAME_ERROR_COPY[error.code] : null;
    if (copy) {
      return { text: copy, kind: "game", retry: false };
    }
    if (error.status >= 500) {
      return {
        text: "Wildweb's server hit a snag. Give it a moment and try again.",
        kind: "server",
        retry: true,
      };
    }
    return { text: "That didn't work. Try again in a moment.", kind: "server", retry: true };
  }
  if (error instanceof AuthError) {
    if (error.provider && error.failure) {
      // Task #87: a closed or denied popup usually means that provider is
      // not open to this player yet. Name the other button, never the raw
      // provider error.
      const name = (provider: string) => (provider === "google" ? "Google" : "GitHub");
      return {
        text: error.fallback
          ? `${name(error.provider)} sign-in isn't open to you yet. Try ${name(error.fallback)}.`
          : `${name(error.provider)} sign-in isn't open to you yet. Try again later.`,
        kind: "auth",
        retry: false,
      };
    }
    if (/verification/i.test(error.message)) {
      return {
        text: "The human check was cancelled. Try again when you're ready.",
        kind: "auth",
        retry: false,
      };
    }
    if (/cancel/i.test(error.message)) {
      return {
        text: "Sign-in was cancelled. Try again when you're ready.",
        kind: "auth",
        retry: false,
      };
    }
    return { text: "Sign-in didn't finish. Please try again.", kind: "auth", retry: false };
  }
  if (error instanceof TypeError) {
    // fetch() rejects with a TypeError when the network is down.
    return {
      text: "Can't reach the Wildweb server. Check your connection, then try again.",
      kind: "network",
      retry: true,
    };
  }
  return { text: "Something went wrong. Try again in a moment.", kind: "server", retry: true };
}
