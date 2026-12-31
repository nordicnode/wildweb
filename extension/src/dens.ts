import {
  type BiomeId,
  type DenTier,
  isBiomeId,
  isDenTier,
  type SiteInfo,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import type { KeyValueStore } from "./session";
import { cachedDenKey } from "./wild-keys";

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
  /** Strength tier 0-3 (ADR-0104); absent from older servers. */
  tier?: DenTier;
  /** Fixed biome (ADR-0135); absent from older servers. */
  biome?: BiomeId;
}

export interface StoredDenSnapshot {
  fetchedAt: number;
  owners: Record<string, TribeId>;
  /** Strength tier per den key (ADR-0104); absent in snapshots cached before it. */
  tiers?: Record<string, DenTier>;
  /** Fixed biome per den key (ADR-0135); absent in snapshots cached before it. */
  biomes?: Record<string, BiomeId>;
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
  const tiers: Record<string, DenTier> = {};
  const biomes: Record<string, BiomeId> = {};
  for (const den of dens) {
    if (
      typeof den?.domain === "string" &&
      typeof den.ownerTribe === "string" &&
      TRIBE_SET.has(den.ownerTribe)
    ) {
      owners[den.domain] = den.ownerTribe;
      if (isDenTier(den.tier)) {
        tiers[den.domain] = den.tier;
      }
      if (isBiomeId(den.biome)) {
        biomes[den.domain] = den.biome;
      }
    }
  }
  return { fetchedAt, owners, tiers, biomes };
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
    candidate.owners !== null &&
    // Snapshots cached before ADR-0104 have no tiers and still read.
    (candidate.tiers === undefined ||
      (typeof candidate.tiers === "object" && candidate.tiers !== null)) &&
    (candidate.biomes === undefined ||
      (typeof candidate.biomes === "object" && candidate.biomes !== null))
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
 * game (non-web, sensitive). `denKey` is the site's den key as far as the device
 * knows it (`cachedDenKey`): null for a wild site never acted on (ADR-0043).
 */
export function badgeFor(
  site: SiteInfo | null,
  denKey: string | null,
  snapshot: StoredDenSnapshot | null,
): Badge {
  if (!site) {
    return UNTAMED_BADGE;
  }
  if (denKey === null) {
    // A wild site the player has not acted on yet: its den key is unknown here.
    return site.tier === "wilds" ? WILDS_BADGE : UNOWNED_BADGE;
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

/** Looks up the site's den key on the device (cached for wild sites) and its badge. */
export async function siteBadge(
  store: KeyValueStore,
  site: SiteInfo | null,
  snapshot: StoredDenSnapshot | null,
): Promise<Badge> {
  return badgeFor(site, await cachedDenKey(store, site), snapshot);
}
