import { ACTION_COSTS } from "./constants";
import { WILDS_KEY_PREFIX } from "./den-key";
import { type Quest, type QuestCounters, questProgress } from "./quests";
import type { BiomeId, TribeId } from "./types";
import {
  activeEventsAt,
  type BlightHeart,
  BLIGHT,
  BLIGHT_CELL_TILES,
  BLIGHT_COLS,
  cellBiome,
  eventCopy,
  type WorldPulse,
} from "./world";
import { CONTINENTS, landmarkFor, WORLD_HEIGHT, WORLD_WIDTH } from "./worldmap";

// The map you can act from (ADR-0221, audit #12): the intents a map selection
// offers and the markers it shows. Everything here is a pure payload: the
// client sends only an intent and the Worker decides every number (ADR-0043
// still holds: a wild den's site is never named, and only curated landmark
// sites are linked).

export type MapActionKind = "scout" | "guard" | "strike-heart" | "go-here";

export interface MapActionRequest {
  method: "POST";
  path: "/scout" | "/guard" | "/cleanse";
  body: Record<string, unknown>;
}

export interface MapAction {
  kind: MapActionKind;
  /** Plain-words button label. */
  label: string;
  /** Energy the Worker charges for the action (0 for a link). */
  cost: number;
  enabled: boolean;
  /** Why the action is off, in plain words; null when it can be taken. */
  reason: string | null;
  /** The intent to post; present even when the action is off so the UI can show it. */
  request: MapActionRequest | null;
  /** An outbound curated-site link ("go here"), for landmarks only. */
  link: { label: string; url: string } | null;
}

/** What the map knows about a selected den. */
export interface MapDenTarget {
  key: string;
  biome: BiomeId;
  /** Who holds the den now; null when nobody does. */
  owner: TribeId | null;
  /**
   * The site an action names: a curated domain, or the player's own current
   * site. Null for a wild den of another player, whose site stays secret.
   */
  site: string | null;
  myTribe: TribeId | null;
  signedIn: boolean;
  energy: number;
  /** Creatures that can stand guard now (healthy, not posted). */
  guardCandidates: readonly string[];
}

const SIGN_IN_REASON = "Sign in from the side panel to act on the map.";
const SECRET_SITE_REASON = "A wild den. Its site stays secret: visit it to act on it.";

function siteReason(target: MapDenTarget): string | null {
  if (target.site === null) {
    return SECRET_SITE_REASON;
  }
  if (!target.signedIn) {
    return SIGN_IN_REASON;
  }
  return null;
}

/** "Scout this den": one energy, names the site. */
export function scoutAction(target: MapDenTarget): MapAction {
  const cost = ACTION_COSTS.scout;
  const reason = siteReason(target) ?? (target.energy < cost ? "Not enough energy." : null);
  return {
    kind: "scout",
    label: "Scout",
    cost,
    enabled: reason === null,
    reason,
    request: target.site
      ? { method: "POST", path: "/scout", body: { site: target.site } }
      : null,
    link: null,
  };
}

/** "Queue a guard": post one of your creatures to stand guard on this den. */
export function guardAction(target: MapDenTarget, creatureId: string | null): MapAction {
  const cost = ACTION_COSTS.guard;
  let reason = siteReason(target);
  if (reason === null && target.myTribe === null) {
    reason = "Pick a tribe in the side panel first.";
  }
  if (reason === null && target.owner !== null && target.owner !== target.myTribe) {
    reason = "Another tribe holds this den; challenge it instead of guarding.";
  }
  if (reason === null && target.guardCandidates.length === 0) {
    reason = "No creature can stand guard right now. Tend an injured one first.";
  }
  if (reason === null && creatureId === null) {
    reason = "Choose a creature to guard.";
  }
  if (reason === null && creatureId !== null && !target.guardCandidates.includes(creatureId)) {
    reason = "That creature can't stand guard right now.";
  }
  if (reason === null && target.energy < cost) {
    reason = "Not enough energy.";
  }
  return {
    kind: "guard",
    label: "Queue a guard",
    cost,
    enabled: reason === null,
    reason,
    request:
      target.site && creatureId
        ? { method: "POST", path: "/guard", body: { site: target.site, creatureId } }
        : null,
    link: null,
  };
}

/**
 * "Go here": open the site behind a curated landmark. Wild dens are never
 * linked, and no other site is either: the link is built only from the
 * allowlist of curated landmarks in `worldmap.ts` (ADR-0043).
 */
export function goHereAction(key: string): MapAction | null {
  if (key.startsWith(WILDS_KEY_PREFIX)) {
    return null;
  }
  const landmark = landmarkFor(key);
  if (!landmark) {
    return null;
  }
  const scheme = ["https", "://"].join("");
  return {
    kind: "go-here",
    label: `Go to ${landmark.name}`,
    cost: 0,
    enabled: true,
    reason: null,
    request: null,
    link: { label: landmark.domain, url: `${scheme}${landmark.domain}` },
  };
}

export interface HeartMarker {
  id: number;
  cell: number;
  biome: BiomeId | null;
  /** Tile position (centre of the heart's cell) for the map. */
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  broken: boolean;
}

/** Map markers for the week's Blight Hearts, at the centre of their grid cell. */
export function heartMapMarkers(hearts: readonly BlightHeart[]): HeartMarker[] {
  return hearts.map((heart) => {
    const col = heart.cell % BLIGHT_COLS;
    const row = Math.floor(heart.cell / BLIGHT_COLS);
    return {
      id: heart.id,
      cell: heart.cell,
      biome: cellBiome(heart.cell),
      x: col * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
      y: row * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
      hp: heart.hp,
      maxHp: heart.maxHp,
      broken: heart.hp <= 0,
    };
  });
}

/** "Strike this Heart": damage the shared Heart HP from the map. */
export function heartStrikeAction(
  heart: Pick<HeartMarker, "id" | "hp" | "broken">,
  state: { signedIn: boolean; energy: number },
): MapAction {
  const cost = BLIGHT.cleanseCost;
  let reason: string | null = null;
  if (!state.signedIn) {
    reason = SIGN_IN_REASON;
  } else if (heart.broken || heart.hp <= 0) {
    reason = "This Heart is already broken.";
  } else if (state.energy < cost) {
    reason = "Not enough energy.";
  }
  return {
    kind: "strike-heart",
    label: "Strike this Heart",
    cost,
    enabled: reason === null,
    reason,
    request: { method: "POST", path: "/cleanse", body: { heart: heart.id } },
    link: null,
  };
}

export interface QuestMarker {
  id: string;
  title: string;
  /** The biome the quest names, or null for a quest that fits anywhere. */
  biome: BiomeId | null;
  /** A weather id the quest names (e.g. "rain"), or null. */
  weather: string | null;
  x: number;
  y: number;
  progress: number;
  goal: number;
  done: boolean;
}

const WORLD_CENTRE = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };

function isBiome(value: string): value is BiomeId {
  return Object.hasOwn(CONTINENTS, value);
}

/**
 * Quest markers for the map: one pin per active quest that names a biome,
 * placed at that continent's centre (or the world's centre for a quest that
 * fits anywhere). The returned progress is what the player has done today.
 */
export function questMarkers(
  quests: readonly Quest[],
  counters: QuestCounters = {},
): QuestMarker[] {
  return quests.map((quest) => {
    const parts = (quest.param ?? "").split(".");
    const biome = parts[0] && isBiome(parts[0]) ? parts[0] : null;
    const weather = biome && parts[1] ? parts[1] : null;
    const centre = biome ? { x: CONTINENTS[biome].cx, y: CONTINENTS[biome].cy } : WORLD_CENTRE;
    const progress = questProgress(quest, counters);
    return {
      id: quest.id,
      title: quest.title,
      biome,
      weather,
      x: centre.x,
      y: centre.y,
      progress,
      goal: quest.goal,
      done: progress >= quest.goal,
    };
  });
}

export interface EventMarker {
  id: string;
  title: string;
  biome: BiomeId | null;
  x: number;
  y: number;
  endsAt: number;
}

/** Markers for the real-world events active now (ADR-0122), from the pulse. */
export function eventMarkers(pulse: WorldPulse | null, nowMs: number): EventMarker[] {
  return activeEventsAt(pulse?.state.events, nowMs).map((event) => {
    const copy = eventCopy(event.copyKey);
    const centre = event.biome
      ? { x: CONTINENTS[event.biome].cx, y: CONTINENTS[event.biome].cy }
      : WORLD_CENTRE;
    return {
      id: event.id,
      title: copy?.title ?? "World event",
      biome: event.biome,
      x: centre.x,
      y: centre.y,
      endsAt: event.endsAt,
    };
  });
}
