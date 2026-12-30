import { type SiteInfo, TRIBES, type TribeId } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Den-owner snapshot for the toolbar badge (ADR-0021). The snapshot is a public
// list of {domain, ownerTribe} fetched on a timer; fetching it never sends the
// current URL. The side panel and the service worker (on tab changes, ADR-0024)
// set each tab's badge; tab URLs are classified on the device and never sent.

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
 * Badge for a classified site given the snapshot: tribe initial for an owned den,
 * a grey dot for an unowned curated den, "~" for the deep wilds, empty for
 * sites outside the game (non-web, sensitive).
 */
export function badgeFor(site: SiteInfo | null, snapshot: StoredDenSnapshot | null): Badge {
  if (!site) {
    return UNTAMED_BADGE;
  }
  if (site.tier === "wilds") {
    return WILDS_BADGE;
  }
  const owner = snapshot?.owners[site.domain];
  if (!owner) {
    return UNOWNED_BADGE;
  }
  const tribe = TRIBES[owner];
  return { text: tribe.name.charAt(0).toUpperCase(), color: tribe.colour };
}
