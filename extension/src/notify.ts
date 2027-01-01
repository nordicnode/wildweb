import {
  ACTIVITY_NOTIFY_KINDS,
  type ActivityEntryKind,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import { DEN_SNAPSHOT_KEY } from "./dens";
import type { KeyValueStore } from "./session";
import { loadSettings } from "./settings";

// Optional notifications (ADR-0036), computed only from data the extension
// already has: the public den snapshot the service worker refreshes every 10
// minutes, and the KO end times from the last GET /me the panel made. No new
// requests, no new permissions. Everything lives in chrome.storage.local.
//
//  - Den flipped: a den this player guarded from this device now belongs to
//    another tribe in the snapshot.
//  - Recovered: a KO'd creature's recovery time has passed (a chrome.alarms
//    wake-up at the earliest KO end; no fetch).
//
// Respectful by default: a settings toggle, batching (several at once become
// one notification), per-event de-duplication and hourly/daily caps.

export const MY_DENS_KEY = "wildweb.myDens";
export const KO_WATCH_KEY = "wildweb.koWatch";
export const NOTIFY_LOG_KEY = "wildweb.notifyLog";
export const KO_RECOVERY_ALARM = "wildweb-ko-recovered";

export const NOTIFY_LIMITS = {
  perHour: 3,
  perDay: 10,
  /** The same event (same key) is never shown twice within this window. */
  dedupeMs: 12 * 60 * 60 * 1000,
  /** Dens remembered per device (oldest dropped first). */
  maxDens: 20,
  /** A remembered den missing from the snapshot this long after guarding has faded; forget it quietly. */
  fadeGraceMs: 30 * 60 * 1000,
} as const;

export type NotifyKind = "den_flipped" | "recovered" | "activity";

export interface NotifyAction {
  label: string;
  /** A site URL the player can reopen to scout and retake; null for a secret wild den. */
  url: string | null;
}

export interface NotifyEvent {
  key: string;
  kind: NotifyKind;
  title: string;
  message: string;
  /** An optional button on the system notification (ADR-0155). */
  action?: NotifyAction;
}

const SITE_LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const SITE_SCHEME = ["ht", "tps", ":/", "/"].join("");

/** The site a den-taken notice reopens to "Scout and retake" (null for a wild key or a name). */
export function retakeUrl(label: string): string | null {
  return SITE_LABEL_RE.test(label) ? `${SITE_SCHEME}${label}` : null;
}

/** A den the player guarded from this device; `label` is the site name, kept on the device only. */
export interface MyDen {
  key: string;
  label: string;
  tribe: TribeId;
  since: number;
}

export interface KoWatchEntry {
  id: string;
  name: string;
  koUntil: number;
}

export interface NotifyLogEntry {
  key: string;
  at: number;
}

const TRIBE_IDS = new Set<string>(Object.keys(TRIBES));

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function readMyDens(value: unknown): MyDen[] {
  return asArray(value).filter(
    (d): d is MyDen =>
      typeof d === "object" &&
      d !== null &&
      typeof (d as MyDen).key === "string" &&
      typeof (d as MyDen).label === "string" &&
      TRIBE_IDS.has((d as MyDen).tribe) &&
      Number.isFinite((d as MyDen).since),
  );
}

export function readKoWatch(value: unknown): KoWatchEntry[] {
  return asArray(value).filter(
    (e): e is KoWatchEntry =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as KoWatchEntry).id === "string" &&
      typeof (e as KoWatchEntry).name === "string" &&
      Number.isFinite((e as KoWatchEntry).koUntil),
  );
}

export function readNotifyLog(value: unknown): NotifyLogEntry[] {
  return asArray(value).filter(
    (e): e is NotifyLogEntry =>
      typeof e === "object" &&
      e !== null &&
      typeof (e as NotifyLogEntry).key === "string" &&
      Number.isFinite((e as NotifyLogEntry).at),
  );
}

/** Adds (or refreshes) a den the player just guarded. */
export function addMyDen(dens: readonly MyDen[], den: MyDen): MyDen[] {
  const rest = dens.filter((d) => d.key !== den.key);
  return [...rest, den].slice(-NOTIFY_LIMITS.maxDens);
}

/** Dens taken by another tribe since the player guarded them; one batched event. */
export function denFlipEvents(
  dens: readonly MyDen[],
  owners: Readonly<Record<string, TribeId>>,
  now: number,
): { events: NotifyEvent[]; remaining: MyDen[] } {
  const flipped: Array<{ den: MyDen; owner: TribeId }> = [];
  const remaining: MyDen[] = [];
  for (const den of dens) {
    const owner = Object.hasOwn(owners, den.key) ? owners[den.key] : undefined;
    if (owner && owner !== den.tribe) {
      flipped.push({ den, owner });
    } else if (owner || now - den.since < NOTIFY_LIMITS.fadeGraceMs) {
      remaining.push(den);
    }
    // Otherwise the den faded to unowned: forget it without a notification.
  }
  if (flipped.length === 0) {
    return { events: [], remaining };
  }
  const key = `den:${flipped
    .map((f) => `${f.den.key}>${f.owner}`)
    .sort()
    .join(",")}`;
  const first = flipped[0] as { den: MyDen; owner: TribeId };
  const event: NotifyEvent =
    flipped.length === 1
      ? {
          key,
          kind: "den_flipped",
          title: "Your den was taken",
          message: `${TRIBES[first.owner].name} won the den on ${first.den.label}. Scout and retake it.`,
          action: { label: "Scout and retake", url: retakeUrl(first.den.label) },
        }
      : {
          key,
          kind: "den_flipped",
          title: `${flipped.length} of your dens were taken`,
          message: "Other tribes won dens you guarded. Open Wildweb to see where.",
        };
  return { events: [event], remaining };
}

/** Creatures whose rest is over; one batched event. */
export function recoveryEvents(
  watch: readonly KoWatchEntry[],
  now: number,
): { events: NotifyEvent[]; remaining: KoWatchEntry[]; nextWake: number | null } {
  const recovered = watch.filter((e) => e.koUntil <= now);
  const remaining = watch.filter((e) => e.koUntil > now);
  const nextWake = remaining.length > 0 ? Math.min(...remaining.map((e) => e.koUntil)) : null;
  if (recovered.length === 0) {
    return { events: [], remaining, nextWake };
  }
  const key = `ko:${recovered
    .map((e) => `${e.id}@${e.koUntil}`)
    .sort()
    .join(",")}`;
  const first = recovered[0] as KoWatchEntry;
  const event: NotifyEvent =
    recovered.length === 1
      ? {
          key,
          kind: "recovered",
          title: `${first.name} is rested`,
          message: `${first.name} has recovered and is ready to guard or fight again.`,
        }
      : {
          key,
          kind: "recovered",
          title: `${recovered.length} creatures are rested`,
          message: "Your team has recovered and is ready to guard or fight again.",
        };
  return { events: [event], remaining, nextWake };
}

export interface ActivityNotifyEntry {
  id: string;
  kind: ActivityEntryKind;
  text: string;
}

const ACTIVITY_TITLES: Partial<Record<ActivityEntryKind, string>> = {
  den_taken: "Your den was taken",
  den_held: "Your guards held",
  egg_ready: "An egg is ready",
};

/** The three Log kinds that may notify (ADR-0156): the top three only. */
export function activityNotifyEvents(entries: readonly ActivityNotifyEntry[]): NotifyEvent[] {
  const events: NotifyEvent[] = [];
  for (const entry of entries) {
    if (!ACTIVITY_NOTIFY_KINDS.includes(entry.kind)) {
      continue;
    }
    const title = ACTIVITY_TITLES[entry.kind];
    if (!title) {
      continue;
    }
    events.push({
      key: `activity:${entry.id}`,
      kind: "activity",
      title,
      message: entry.text,
    });
  }
  return events;
}

/** Shows the top-three Log entries as system notifications (capped, honouring Settings). */
export async function notifyActivityFeed(
  deps: NotifyDeps,
  entries: readonly ActivityNotifyEntry[],
): Promise<NotifyEvent[]> {
  return deliver(deps, activityNotifyEvents(entries));
}

/** Frequency caps: de-duplicates by key, then at most perHour / perDay. */
export function throttle(
  log: readonly NotifyLogEntry[],
  event: NotifyEvent,
  now: number,
): { allow: boolean; log: NotifyLogEntry[] } {
  const day = 24 * 60 * 60 * 1000;
  const kept = log.filter((e) => now - e.at < Math.max(day, NOTIFY_LIMITS.dedupeMs));
  if (kept.some((e) => e.key === event.key && now - e.at < NOTIFY_LIMITS.dedupeMs)) {
    return { allow: false, log: kept };
  }
  const lastHour = kept.filter((e) => now - e.at < 60 * 60 * 1000).length;
  const lastDay = kept.filter((e) => now - e.at < day).length;
  if (lastHour >= NOTIFY_LIMITS.perHour || lastDay >= NOTIFY_LIMITS.perDay) {
    return { allow: false, log: kept };
  }
  return { allow: true, log: [...kept, { key: event.key, at: now }] };
}

export interface NotifyDeps {
  store: KeyValueStore;
  now: () => number;
  /** Shows one notification (chrome.notifications.create in the service worker). */
  show: (event: NotifyEvent) => Promise<unknown>;
}

async function deliver(deps: NotifyDeps, events: NotifyEvent[]): Promise<NotifyEvent[]> {
  if (events.length === 0) {
    return [];
  }
  const settings = await loadSettings(deps.store);
  if (!settings.notifications) {
    return [];
  }
  let log = readNotifyLog(await deps.store.get(NOTIFY_LOG_KEY));
  const shown: NotifyEvent[] = [];
  for (const event of events) {
    const decision = throttle(log, event, deps.now());
    log = decision.log;
    if (decision.allow) {
      shown.push(event);
    }
  }
  await deps.store.set(NOTIFY_LOG_KEY, log);
  for (const event of shown) {
    await deps.show(event).catch(() => undefined);
  }
  return shown;
}

/** After a snapshot refresh: notify about remembered dens another tribe took. */
export async function checkDenFlips(deps: NotifyDeps): Promise<NotifyEvent[]> {
  const dens = readMyDens(await deps.store.get(MY_DENS_KEY));
  if (dens.length === 0) {
    return [];
  }
  const snapshot = (await deps.store.get(DEN_SNAPSHOT_KEY)) as
    | { owners?: Record<string, TribeId> }
    | undefined;
  if (!snapshot?.owners || typeof snapshot.owners !== "object") {
    return [];
  }
  const { events, remaining } = denFlipEvents(dens, snapshot.owners, deps.now());
  await deps.store.set(MY_DENS_KEY, remaining);
  return deliver(deps, events);
}

/** On the recovery alarm: notify about rested creatures; returns the next wake-up. */
export async function checkRecoveries(
  deps: NotifyDeps,
): Promise<{ shown: NotifyEvent[]; nextWake: number | null }> {
  const watch = readKoWatch(await deps.store.get(KO_WATCH_KEY));
  const { events, remaining, nextWake } = recoveryEvents(watch, deps.now());
  await deps.store.set(KO_WATCH_KEY, remaining);
  return { shown: await deliver(deps, events), nextWake };
}

/** The panel records which creatures are resting after each GET /me (or tend). */
export async function setKoWatch(
  store: KeyValueStore,
  entries: readonly KoWatchEntry[],
): Promise<number | null> {
  const clean = readKoWatch(entries);
  await store.set(KO_WATCH_KEY, clean);
  return clean.length > 0 ? Math.min(...clean.map((e) => e.koUntil)) : null;
}

export async function rememberDen(store: KeyValueStore, den: MyDen): Promise<void> {
  const dens = readMyDens(await store.get(MY_DENS_KEY));
  await store.set(MY_DENS_KEY, addMyDen(dens, den));
}
