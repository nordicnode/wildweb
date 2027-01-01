import { utcDay, villageId } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Village memory on the device (living villages, reasons.md slice 3, ADR-0536).
//
// A village remembers a player locally so it can greet a regular and the Hub
// can show how many villages were met. Everything lives in
// chrome.storage.local["wildweb.villages"], keyed by the village token derived
// from the peppered den key (villageId): no domain, URL or rank is stored, and
// the memory never leaves the device (no message, no fetch). Familiarity counts
// DISTINCT UTC days, credited only after the same 20 s real-visit stay the
// visits ledger uses, so opening many tabs gains nothing. Tiers are cosmetic:
// they never feed the economy, which lives on the server.

export const VILLAGE_MEMORY_KEY = "wildweb.villages";
export const VILLAGE_MEMORY_VERSION = 1;
/** Hard cap on remembered villages; the least recently visited go first. */
export const VILLAGE_MEMORY_MAX = 1000;
/** How many Friend+ villages stay pinned past the cap. */
export const VILLAGE_FRIEND_MAX = 200;
/** Milliseconds a page must stay in the foreground to credit a village day. */
export const VILLAGE_VISIT_DWELL_MS = 20_000;

export type VillageTier = "met" | "visitor" | "regular" | "friend" | "kin";

/** f first day, l last credited day, d distinct days, a actions, r requests, k flags. */
export interface VillageMemory {
  f: string;
  l: string;
  d: number;
  a: number;
  r: number;
  k: number;
}

interface StoredVillages {
  v: number;
  villages: Record<string, VillageMemory>;
}

function emptyVillages(): StoredVillages {
  return { v: VILLAGE_MEMORY_VERSION, villages: {} };
}

function emptyMemory(day: string): VillageMemory {
  return { f: day, l: "", d: 0, a: 0, r: 0, k: 0 };
}

function validMemory(value: unknown): value is VillageMemory {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const entry = value as Partial<VillageMemory>;
  return (
    typeof entry.f === "string" &&
    typeof entry.l === "string" &&
    typeof entry.d === "number" &&
    typeof entry.a === "number" &&
    typeof entry.r === "number" &&
    typeof entry.k === "number"
  );
}

function decode(value: unknown): StoredVillages {
  if (typeof value !== "object" || value === null) {
    return emptyVillages();
  }
  const stored = value as Partial<StoredVillages>;
  if (stored.v !== VILLAGE_MEMORY_VERSION || typeof stored.villages !== "object") {
    return emptyVillages();
  }
  const villages: Record<string, VillageMemory> = {};
  for (const [id, entry] of Object.entries(stored.villages ?? {})) {
    if (validMemory(entry)) {
      villages[id] = entry;
    }
  }
  return { v: VILLAGE_MEMORY_VERSION, villages };
}

/** The familiarity tier a memory has earned, or null when the village is unmet. */
export function villageTier(memory: VillageMemory | null | undefined): VillageTier | null {
  if (!memory) {
    return null;
  }
  if (memory.d >= 30 && memory.r >= 10) {
    return "kin";
  }
  if (memory.d >= 12 && memory.r >= 3) {
    return "friend";
  }
  if (memory.d >= 5) {
    return "regular";
  }
  if (memory.d >= 2) {
    return "visitor";
  }
  if (memory.d >= 1 || memory.a >= 1 || memory.r >= 1) {
    return "met";
  }
  return null;
}

function isPinned(memory: VillageMemory): boolean {
  return memory.d >= 12 && memory.r >= 3;
}

function prune(villages: Record<string, VillageMemory>): void {
  const count = (): number => Object.keys(villages).length;
  if (count() <= VILLAGE_MEMORY_MAX) {
    return;
  }
  const seen = (id: string): string => {
    const entry = villages[id];
    return entry ? (entry.l > entry.f ? entry.l : entry.f) : "";
  };
  const byOldest = (a: string, b: string): number => seen(a).localeCompare(seen(b));
  const loose = Object.keys(villages)
    .filter((id) => !isPinned(villages[id] as VillageMemory))
    .sort(byOldest);
  for (const id of loose) {
    if (count() <= VILLAGE_MEMORY_MAX) {
      return;
    }
    delete villages[id];
  }
  if (count() <= VILLAGE_MEMORY_MAX) {
    return;
  }
  const pinned = Object.keys(villages).sort(byOldest);
  for (const id of pinned) {
    if (count() <= Math.min(VILLAGE_FRIEND_MAX, VILLAGE_MEMORY_MAX)) {
      return;
    }
    delete villages[id];
  }
}

export async function readVillageMemory(
  store: KeyValueStore,
  denKey: string,
): Promise<VillageMemory | null> {
  const stored = decode(await store.get(VILLAGE_MEMORY_KEY));
  return stored.villages[villageId(denKey)] ?? null;
}

export interface VillageVisitResult {
  credited: boolean;
  memory: VillageMemory | null;
  tier: VillageTier | null;
  reason?: "too_short" | "already_today";
}

/**
 * Credits a real visit to a village. A stay shorter than the 20 s rule earns
 * nothing; the first credit on a UTC day adds a distinct day, later stays the
 * same day change nothing. The key is a hash of the den key, never the domain.
 */
export async function creditVillageVisit(
  store: KeyValueStore,
  denKey: string,
  nowMs: number,
  stayedMs: number,
): Promise<VillageVisitResult> {
  const current = await readVillageMemory(store, denKey);
  if (stayedMs < VILLAGE_VISIT_DWELL_MS) {
    return { credited: false, memory: current, tier: villageTier(current), reason: "too_short" };
  }
  const stored = decode(await store.get(VILLAGE_MEMORY_KEY));
  const id = villageId(denKey);
  const today = utcDay(nowMs);
  const known = stored.villages[id];
  const entry = known ?? emptyMemory(today);
  // Only a credited day blocks: an entry created by an action (d = 0) has not
  // earned today yet, and a clock set backwards must not re-credit old days.
  if (known !== undefined && entry.d > 0 && today <= entry.l) {
    return { credited: false, memory: entry, tier: villageTier(entry), reason: "already_today" };
  }
  const first = entry.f === "" || today < entry.f ? today : entry.f;
  const next: VillageMemory = {
    ...entry,
    f: first,
    l: today,
    d: entry.d + 1,
  };
  stored.villages[id] = next;
  prune(stored.villages);
  await store.set(VILLAGE_MEMORY_KEY, stored);
  return { credited: true, memory: next, tier: villageTier(next) };
}

async function bumpMemory(
  store: KeyValueStore,
  denKey: string,
  nowMs: number,
  change: (entry: VillageMemory) => VillageMemory,
): Promise<VillageMemory> {
  const stored = decode(await store.get(VILLAGE_MEMORY_KEY));
  const id = villageId(denKey);
  const today = utcDay(nowMs);
  const entry = stored.villages[id] ?? emptyMemory(today);
  const next = change(entry);
  stored.villages[id] = next;
  prune(stored.villages);
  await store.set(VILLAGE_MEMORY_KEY, stored);
  return next;
}

/** Counts an action a player took at a village (scout, catch, forage, ...). */
export function noteVillageAction(
  store: KeyValueStore,
  denKey: string,
  nowMs: number,
): Promise<VillageMemory> {
  return bumpMemory(store, denKey, nowMs, (entry) => ({ ...entry, a: entry.a + 1 }));
}

/** Counts a finished village request (the server already paid it). */
export function noteVillageRequest(
  store: KeyValueStore,
  denKey: string,
  nowMs: number,
): Promise<VillageMemory> {
  return bumpMemory(store, denKey, nowMs, (entry) => ({
    ...entry,
    r: entry.r + 1,
    a: entry.a + 1,
  }));
}

/** Forgets every remembered village (sign-out). */
export function clearVillageMemory(store: KeyValueStore): Promise<void> {
  return store.remove(VILLAGE_MEMORY_KEY);
}
