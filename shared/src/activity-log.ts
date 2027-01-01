import { BIOMES, TRIBES } from "./constants";
import { type CreatureSpeciesId, speciesName } from "./creature-species";
import { heartCeremonyText } from "./heart-strike";
import { materialName } from "./materials";
import type { BiomeId, TribeId } from "./types";

// The activity Log feed model (ADR-0156, cohesion audit #9). One pure place
// turns what the server recorded (activity_events) and what the device knows
// (eggs ready, quests claimable, a streak at risk) into plain-words feed rows,
// each with exactly one action. The panel renders these rows; the notification
// helper only pushes the top three kinds.

export const ACTIVITY_KINDS = [
  "den_held",
  "den_taken",
  "den_yield",
  "heart_broken",
  "heart_ceremony",
  "control_changed",
  "event_start",
  "rumour",
] as const;

export type ActivityEventKind = (typeof ACTIVITY_KINDS)[number];

/** One server row from GET /activity (player-owned or world-wide). */
export interface ActivityEventRecord {
  id: number;
  kind: ActivityEventKind;
  tribe: TribeId | null;
  data: Record<string, unknown>;
  createdAt: number;
}

export type ActivityEntryKind =
  ActivityEventKind | "egg_ready" | "quest_claimable" | "streak_at_risk";

export type ActivityActionKind = "hatch" | "quests" | "map" | "events";

export interface ActivityAction {
  label: string;
  kind: ActivityActionKind;
}

export interface ActivityEntry {
  id: string;
  kind: ActivityEntryKind;
  /** Plain words for the player; never an id, a domain or a URL. */
  text: string;
  /** When it happened (ms); 0 for a state the device only knows now. */
  at: number;
  action: ActivityAction;
  /** Lower is more urgent; used to order entries that share a time. */
  priority: number;
}

export const ACTIVITY_EMPTY =
  "Nothing has happened yet. Guard a den or scout a site and what happens will show up here.";

/** The only kinds the system pushes as notifications (ADR-0156). */
export const ACTIVITY_NOTIFY_KINDS: readonly ActivityEntryKind[] = [
  "den_taken",
  "den_held",
  "egg_ready",
];

export interface ActivityEgg {
  id: string;
  speciesId: CreatureSpeciesId;
  hatchAt: string;
}

export interface ActivityQuests {
  /** How many quests are finished and waiting to be claimed. */
  claimable: number;
  /** True when a live streak ends today unless a quest is claimed. */
  streakAtRisk: boolean;
}

export interface ActivityFeedInput {
  now: number;
  events: readonly ActivityEventRecord[];
  eggs?: readonly ActivityEgg[];
  quests?: ActivityQuests | null;
  limit?: number;
}

/** Never speak a link or a domain from a rumour (ADR-0043). */
const URL_SHAPED = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|dev|app|gg)\b/i;

const PRIORITY: Record<ActivityEntryKind, number> = {
  den_taken: 1,
  den_held: 2,
  egg_ready: 3,
  quest_claimable: 4,
  streak_at_risk: 5,
  heart_broken: 6,
  heart_ceremony: 7,
  control_changed: 8,
  event_start: 9,
  den_yield: 10,
  rumour: 11,
};

const ACTIONS: Record<ActivityEntryKind, ActivityAction> = {
  den_taken: { label: "Scout and retake", kind: "map" },
  den_held: { label: "See your dens", kind: "map" },
  den_yield: { label: "See your dens", kind: "map" },
  heart_broken: { label: "See the Blight", kind: "map" },
  heart_ceremony: { label: "See the Blight", kind: "map" },
  control_changed: { label: "Open the map", kind: "map" },
  event_start: { label: "See the event", kind: "events" },
  rumour: { label: "Open the map", kind: "map" },
  egg_ready: { label: "Hatch", kind: "hatch" },
  quest_claimable: { label: "Claim", kind: "quests" },
  streak_at_risk: { label: "See quests", kind: "quests" },
};

function tribeName(tribe: TribeId | null): string {
  return tribe && Object.hasOwn(TRIBES, tribe) ? TRIBES[tribe].name : "Another tribe";
}

function biomeName(value: unknown): string {
  return typeof value === "string" && Object.hasOwn(BIOMES, value)
    ? BIOMES[value as BiomeId].name
    : "wilds";
}

function countOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Plain-words row for one server event, or null for an unknown shape. */
export function activityText(event: ActivityEventRecord): string | null {
  const data = event.data ?? {};
  switch (event.kind) {
    case "den_held":
      return `The ${tribeName(event.tribe)} tribe challenged your ${biomeName(data.biome)} den — your guards held.`;
    case "den_taken":
      return `The ${tribeName(event.tribe)} tribe took your ${biomeName(data.biome)} den.`;
    case "den_yield": {
      const shells = countOf(data.shells);
      const material = typeof data.material === "string" ? data.material : null;
      const count = countOf(data.materialCount);
      const parts = [
        shells > 0 ? `${shells} Shells` : null,
        material && count > 0 ? `${count} ${materialName(material)}` : null,
      ].filter((part): part is string => part !== null);
      const paid = parts.length > 0 ? parts.join(" and ") : "a little";
      return `Your ${biomeName(data.biome)} den paid ${paid}.`;
    }
    case "heart_broken":
      return `A Blight Heart in the ${biomeName(data.biome)} broke.`;
    case "heart_ceremony":
      return heartCeremonyText({
        biome: typeof data.biome === "string" ? data.biome : "",
        region: typeof data.region === "string" ? data.region : null,
        clanName: typeof data.clan === "string" ? data.clan : null,
        chapter: typeof data.chapter === "number" ? data.chapter : null,
      });
    case "control_changed":
      return event.tribe
        ? `${tribeName(event.tribe)} now controls the ${biomeName(data.biome)}.`
        : `Control of the ${biomeName(data.biome)} changed.`;
    case "event_start": {
      const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : null;
      return title ? `An event is starting: ${title}.` : "A real-world event is starting.";
    }
    case "rumour": {
      const text = typeof data.text === "string" ? data.text.trim() : "";
      if (!text || text.length > 200 || URL_SHAPED.test(text)) {
        return null;
      }
      return text.endsWith(".") ? text : `${text}.`;
    }
    default:
      return null;
  }
}

function rumourExpired(event: ActivityEventRecord, now: number): boolean {
  const until = Number(event.data?.until);
  return Number.isFinite(until) && until > 0 && until <= now;
}

/**
 * Builds the feed: device-known ready states first, then what the server
 * recorded, newest first, capped at `limit` (default 12).
 */
export function buildActivityFeed(input: ActivityFeedInput): ActivityEntry[] {
  const entries: ActivityEntry[] = [];

  for (const egg of input.eggs ?? []) {
    const readyAt = Date.parse(egg.hatchAt);
    if (Number.isFinite(readyAt) && readyAt <= input.now) {
      entries.push({
        id: `egg:${egg.id}`,
        kind: "egg_ready",
        text: `A ${speciesName(egg.speciesId)} egg is ready to hatch.`,
        at: readyAt,
        action: ACTIONS.egg_ready,
        priority: PRIORITY.egg_ready,
      });
    }
  }

  const quests = input.quests;
  if (quests) {
    if (quests.claimable > 0) {
      const n = Math.floor(quests.claimable);
      entries.push({
        id: "quests:claimable",
        kind: "quest_claimable",
        text: `${n} quest${n === 1 ? " is" : "s are"} ready to claim.`,
        at: input.now,
        action: ACTIONS.quest_claimable,
        priority: PRIORITY.quest_claimable,
      });
    }
    if (quests.streakAtRisk) {
      entries.push({
        id: "quests:streak",
        kind: "streak_at_risk",
        text: "Your quest streak ends today unless you claim a quest.",
        at: input.now,
        action: ACTIONS.streak_at_risk,
        priority: PRIORITY.streak_at_risk,
      });
    }
  }

  for (const event of input.events) {
    if (!(ACTIVITY_KINDS as readonly string[]).includes(event.kind)) {
      continue;
    }
    if (event.kind === "rumour" && rumourExpired(event, input.now)) {
      continue;
    }
    const text = activityText(event);
    if (!text) {
      continue;
    }
    entries.push({
      id: `event:${event.id}`,
      kind: event.kind,
      text,
      at: event.createdAt,
      action: ACTIONS[event.kind],
      priority: PRIORITY[event.kind],
    });
  }

  entries.sort((a, b) => b.at - a.at || a.priority - b.priority || a.id.localeCompare(b.id));
  const limit =
    input.limit !== undefined && Number.isFinite(input.limit)
      ? Math.max(1, Math.floor(input.limit))
      : 12;
  return entries.slice(0, limit);
}

/** The top-three kinds the system notifications are allowed to show. */
export function notifyableEntries(entries: readonly ActivityEntry[]): ActivityEntry[] {
  return entries.filter((entry) => ACTIVITY_NOTIFY_KINDS.includes(entry.kind));
}

/** Stable de-duplication key for one entry's notification. */
export function activityNotifyKey(entry: ActivityEntry): string {
  return `activity:${entry.id}`;
}
