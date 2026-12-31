import { PAGE_CLASSES, type PageClass, utcDay } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Per-domain biome vote on the device (site sorting v2, ADR-0131). Not wired up
// yet (S3).
//
// A page-signal verdict can differ from visit to visit (a shop's blog post, a news
// site's video page). So the device does not trust one page: it votes over the
// first BIOME_VOTE_VISITS counted visits of a site, a homepage visit counts double,
// and the first class to reach BIOME_VOTE_LOCK votes is locked for good. An
// abstaining scorer uses up a visit but casts no vote; a site that ends its three
// visits without a winner stays undecided and falls back to the name rules.
//
// Stored only in chrome.storage.local (pass the local store; never the sync area),
// keyed like the visit ledger: a 64-bit salted hash of the domain with a
// per-install random salt, so no domain is written in clear. Nothing here leaves
// the device. Entries untouched for BIOME_VOTE_KEEP_DAYS are forgotten and at most
// BIOME_VOTE_MAX are kept.

export const BIOME_VOTES_KEY = "wildweb.biomeVotes";
export const BIOME_VOTES_VERSION = 1;
export const BIOME_VOTE_VISITS = 3;
export const BIOME_VOTE_LOCK = 2;
export const BIOME_VOTE_KEEP_DAYS = 180;
export const BIOME_VOTE_MAX = 3000;

/** [votes per class in PAGE_CLASSES order, counted visits, locked class index or -1, last day] */
type VoteEntry = [number[], number, number, string];

interface VoteBook {
  v: number;
  salt: string;
  sites: Record<string, VoteEntry>;
}

export type BiomeVoteState = {
  /** The locked class, or null while voting or when undecided. */
  locked: PageClass | null;
  /** Counted visits so far (stops at BIOME_VOTE_VISITS). */
  visits: number;
  /** Votes per class. */
  votes: Record<PageClass, number>;
};

function randomSalt(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function decode(value: unknown): VoteBook {
  const s = (typeof value === "object" && value !== null ? value : {}) as Partial<VoteBook>;
  if (
    s.v !== BIOME_VOTES_VERSION ||
    typeof s.salt !== "string" ||
    !/^[0-9a-f]{32}$/.test(s.salt) ||
    typeof s.sites !== "object" ||
    s.sites === null
  ) {
    return { v: BIOME_VOTES_VERSION, salt: randomSalt(), sites: {} };
  }
  return s as VoteBook;
}

async function domainKey(salt: string, domain: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`wildweb:biome-vote:v1:${salt}:${domain}`),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function prune(book: VoteBook, today: string): void {
  for (const [k, e] of Object.entries(book.sites)) {
    if (daysBetween(e[3], today) > BIOME_VOTE_KEEP_DAYS) delete book.sites[k];
  }
  const keys = Object.keys(book.sites);
  if (keys.length > BIOME_VOTE_MAX) {
    keys
      .sort((a, b) => ((book.sites[a]?.[3] ?? "") < (book.sites[b]?.[3] ?? "") ? -1 : 1))
      .slice(0, keys.length - BIOME_VOTE_MAX)
      .forEach((k) => {
        delete book.sites[k];
      });
  }
}

function stateOf(e: VoteEntry | undefined): BiomeVoteState {
  const votes = Object.fromEntries(PAGE_CLASSES.map((c, i) => [c, e?.[0][i] ?? 0])) as Record<
    PageClass,
    number
  >;
  const lock = e?.[2] ?? -1;
  return { locked: lock >= 0 ? (PAGE_CLASSES[lock] ?? null) : null, visits: e?.[1] ?? 0, votes };
}

/** The current vote for a domain. Reads only. */
export async function biomeVoteState(
  store: KeyValueStore,
  domain: string,
): Promise<BiomeVoteState> {
  const book = decode(await store.get(BIOME_VOTES_KEY));
  return stateOf(book.sites[await domainKey(book.salt, domain)]);
}

/**
 * Records one counted visit's verdict (null = the scorer abstained). Once a class
 * is locked, or after BIOME_VOTE_VISITS visits, later calls change nothing but the
 * entry's last-seen day.
 */
export async function recordBiomeVote(
  store: KeyValueStore,
  domain: string,
  verdict: PageClass | null,
  opts: { homepage: boolean },
  nowMs: number,
): Promise<BiomeVoteState> {
  const book = decode(await store.get(BIOME_VOTES_KEY));
  const today = utcDay(nowMs);
  const key = await domainKey(book.salt, domain);
  const entry: VoteEntry = book.sites[key] ?? [PAGE_CLASSES.map(() => 0), 0, -1, today];
  entry[3] = today;
  if (entry[2] < 0 && entry[1] < BIOME_VOTE_VISITS) {
    entry[1] += 1;
    const c = verdict === null ? -1 : PAGE_CLASSES.indexOf(verdict);
    if (c >= 0) {
      const votes = (entry[0][c] ?? 0) + (opts.homepage ? 2 : 1);
      entry[0][c] = votes;
      if (votes >= BIOME_VOTE_LOCK) entry[2] = c;
    }
  }
  book.sites[key] = entry;
  prune(book, today);
  await store.set(BIOME_VOTES_KEY, book);
  return stateOf(entry);
}

/** True for a site's front page: path "/" (or empty) and no query. */
export function isHomepage(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.pathname === "/" || u.pathname === "") && u.search === "";
  } catch {
    return false;
  }
}
