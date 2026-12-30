import { denKeyFor, type SiteInfo, TRIBES, type TribeId } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Den-owner snapshot for the toolbar badge (ADR-0021). The snapshot is a public
// list of {domain, ownerTribe} fetched on a timer, where `domain` is the den key:
// a curated domain or a hashed `wilds:` key (ADR-0027). Fetching it never sends the
// current URL. The side panel and the service worker (on tab changes, ADR-0024)
// set each tab's badge; tab URLs are classified and hashed on the device and
// looked up in the local snapshot, never sent.

export const DEN_SNAPSHOT_KEY = "wildweb.denSnapshot";
export const DEN_SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;

export interface DenSnapshotEntry {
  domain: string;
  ownerTribe: TribeId;
}

export interface StoredDenSnapshot {
  fetchedAt: number;
  owners: Record<string, TribeId>;
}

export interface Badge {
  text: string;
  color: string;
}

const TRIBE_SET = new Set<string>(Object.keys(TRIBES));
const UNOWNED_BADGE: Badge = { text: "·", color: "#6b7280" };
const UNTAMED_BADGE: Badge = { text: "", color: "#4b5563" };
const WILDS_BADGE: Badge = { text: "~", color: "#7c6f4f" };

export function toStoredSnapshot(
  dens: readonly DenSnapshotEntry[],
  fetchedAt: number,
): StoredDenSnapshot {
  const owners: Record<string, TribeId> = {};
  for (const den of dens) {
    if (
      typeof den?.domain === "string" &&
      typeof den.ownerTribe === "string" &&
      TRIBE_SET.has(den.ownerTribe)
    ) {
      owners[den.domain] = den.ownerTribe;
    }
  }
  return { fetchedAt, owners };
}

export function isSnapshotFresh(snapshot: StoredDenSnapshot | null, now: number): boolean {
  return (
    snapshot !== null &&
    now - snapshot.fetchedAt >= 0 &&
    now - snapshot.fetchedAt < DEN_SNAPSHOT_MAX_AGE_MS
  );
}

function isStoredSnapshot(value: unknown): value is StoredDenSnapshot {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<StoredDenSnapshot>;
  return (
    typeof candidate.fetchedAt === "number" &&
    typeof candidate.owners === "object" &&
    candidate.owners !== null
  );
}

export async function readStoredSnapshot(store: KeyValueStore): Promise<StoredDenSnapshot | null> {
  const value = await store.get(DEN_SNAPSHOT_KEY);
  return isStoredSnapshot(value) ? value : null;
}

/** Returns the cached snapshot, refreshing it first when it is missing or older than 10 minutes. */
export async function loadDenSnapshot(options: {
  store: KeyValueStore;
  fetchSnapshot: () => Promise<DenSnapshotEntry[]>;
  now: () => number;
  force?: boolean;
}): Promise<StoredDenSnapshot | null> {
  const cached = await readStoredSnapshot(options.store);
  if (!options.force && isSnapshotFresh(cached, options.now())) {
    return cached;
  }
  try {
    const fresh = toStoredSnapshot(await options.fetchSnapshot(), options.now());
    await options.store.set(DEN_SNAPSHOT_KEY, fresh);
    return fresh;
  } catch {
    return cached;
  }
}

/**
 * Badge for a classified site given its den key and the snapshot: the owning
 * tribe's initial for an owned den (curated or wild), a grey dot for an unowned
 * curated den, "~" for an unclaimed deep-wilds site, empty for sites outside the
 * game (non-web, sensitive). `denKey` must come from `denKeyFor(site)`.
 */
export function badgeFor(
  site: SiteInfo | null,
  denKey: string | null,
  snapshot: StoredDenSnapshot | null,
): Badge {
  if (!site || denKey === null) {
    return UNTAMED_BADGE;
  }
  const owner = Object.hasOwn(snapshot?.owners ?? {}, denKey)
    ? snapshot?.owners[denKey]
    : undefined;
  if (!owner) {
    return site.tier === "wilds" ? WILDS_BADGE : UNOWNED_BADGE;
  }
  const tribe = TRIBES[owner];
  return { text: tribe.name.charAt(0).toUpperCase(), color: tribe.colour };
}

/** Computes the site's den key on the device (hashing wild domains) and its badge. */
export async function siteBadge(
  site: SiteInfo | null,
  snapshot: StoredDenSnapshot | null,
): Promise<Badge> {
  return badgeFor(site, site ? await denKeyFor(site) : null, snapshot);
}
