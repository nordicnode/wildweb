import { type SiteInfo, utcDay, WILD_DAILY, wildOddsFactor } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Real visits and the on-device half of the soft daily cap (ADR-0043).
//
// A site only counts (a spawn can show there, the fog lifts around it) after a
// REAL visit: the page finished loading over http(s), it is not a browser error
// page, and it stayed the active tab of a focused window for WILD_DAILY.dwellSeconds
// (about 20 s). Typing a made-up address therefore lands on an error page and
// earns nothing, and flicking through tabs earns nothing either.
//
// Credited visits are kept in chrome.storage.local as a small ledger. It stores
// no domain: each site is a 64-bit salted hash with a per-install random salt
// (never sent anywhere), the UTC day it was first and last credited, and its
// ordinal among the day's NEW wild sites. From it the device knows whether a site
// counts today and with what spawn odds: the first WILD_DAILY.fullOddsSites new
// wild sites of a UTC day get full odds, later ones taper (never zero); curated
// sites and revisits from earlier days keep full odds and do not use up the count.

export const VISITS_KEY = "wildweb.visits";
export const VISITS_VERSION = 1;
/** Entries not credited for this many days are forgotten. */
export const VISITS_KEEP_DAYS = 30;
/** Hard cap on remembered sites; the least recently credited go first. */
export const VISITS_MAX = 3000;

/** [first credited day, ordinal among that day's new wild sites (0 = curated), last credited day] */
type LedgerEntry = [string, number, string];

interface Ledger {
  v: number;
  salt: string;
  /** The UTC day `newWild` counts. */
  day: string;
  /** New wild sites credited on `day`: a number, not a list. */
  newWild: number;
  sites: Record<string, LedgerEntry>;
}

function randomSalt(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeLedger(value: unknown): Ledger {
  const stored = (typeof value === "object" && value !== null ? value : {}) as Partial<Ledger>;
  if (
    stored.v !== VISITS_VERSION ||
    typeof stored.salt !== "string" ||
    !/^[0-9a-f]{32}$/.test(stored.salt) ||
    typeof stored.day !== "string" ||
    typeof stored.newWild !== "number" ||
    typeof stored.sites !== "object" ||
    stored.sites === null
  ) {
    return { v: VISITS_VERSION, salt: randomSalt(), day: "", newWild: 0, sites: {} };
  }
  return stored as Ledger;
}

async function siteHash(salt: string, domain: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`wildweb:visit:v1:${salt}:${domain}`),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function prune(ledger: Ledger, today: string): void {
  for (const [hash, entry] of Object.entries(ledger.sites)) {
    if (daysBetween(entry[2], today) > VISITS_KEEP_DAYS) {
      delete ledger.sites[hash];
    }
  }
  const hashes = Object.keys(ledger.sites);
  if (hashes.length > VISITS_MAX) {
    hashes
      .sort((a, b) => ((ledger.sites[a]?.[2] ?? "") < (ledger.sites[b]?.[2] ?? "") ? -1 : 1))
      .slice(0, hashes.length - VISITS_MAX)
      .forEach((hash) => {
        delete ledger.sites[hash];
      });
  }
}

export interface VisitStatus {
  /** A real visit to this site was credited today (UTC). */
  creditedToday: boolean;
  /** Spawn odds factor for this site today: 1, or tapered past the daily cap. */
  factor: number;
  /** New wild sites credited today on this device (the count, nothing else). */
  newWildToday: number;
}

function statusOf(ledger: Ledger, entry: LedgerEntry | undefined, today: string): VisitStatus {
  const newWildToday = ledger.day === today ? ledger.newWild : 0;
  if (!entry || entry[2] !== today) {
    return { creditedToday: false, factor: 1, newWildToday };
  }
  // Only a site first credited today as a new wild site is subject to the taper.
  const factor = entry[0] === today && entry[1] > 0 ? wildOddsFactor(entry[1]) : 1;
  return { creditedToday: true, factor, newWildToday };
}

/** Whether (and with what odds) a site counts today. Reads only. */
export async function visitStatus(
  store: KeyValueStore,
  site: SiteInfo,
  nowMs: number,
): Promise<VisitStatus> {
  const raw = await store.get(VISITS_KEY);
  const ledger = decodeLedger(raw);
  const today = utcDay(nowMs);
  if (raw === undefined) {
    return statusOf(ledger, undefined, today);
  }
  return statusOf(ledger, ledger.sites[await siteHash(ledger.salt, site.domain)], today);
}

/**
 * Credits a real visit. A site's first credit of the day counts it; a new wild
 * site also takes the next ordinal of the day's count. Returns the site's status.
 */
export async function creditVisit(
  store: KeyValueStore,
  site: SiteInfo,
  nowMs: number,
): Promise<VisitStatus & { firstToday: boolean }> {
  const ledger = decodeLedger(await store.get(VISITS_KEY));
  const today = utcDay(nowMs);
  if (ledger.day !== today) {
    ledger.day = today;
    ledger.newWild = 0;
  }
  const hash = await siteHash(ledger.salt, site.domain);
  const existing = ledger.sites[hash];
  if (existing && existing[2] === today) {
    return { ...statusOf(ledger, existing, today), firstToday: false };
  }
  let entry: LedgerEntry;
  if (existing) {
    // A revisit from an earlier day: counts again today, full odds, no slot used.
    entry = [existing[0], existing[1], today];
  } else if (site.tier === "wilds") {
    ledger.newWild += 1;
    entry = [today, ledger.newWild, today];
  } else {
    entry = [today, 0, today];
  }
  ledger.sites[hash] = entry;
  prune(ledger, today);
  await store.set(VISITS_KEY, ledger);
  return { ...statusOf(ledger, entry, today), firstToday: true };
}

// --- Real-visit detection --------------------------------------------------

export interface TabSnapshot {
  tabId: number;
  windowId: number;
  url: string | undefined;
  status: string | undefined;
  title: string | undefined;
  active: boolean;
  incognito: boolean;
}

/** Titles browsers give their own network-error pages (the URL stays the site's). */
const ERROR_PAGE_TITLES = new Set([
  "problem loading page",
  "server not found",
  "hmm. we’re having trouble finding that site.",
  "hmm. we're having trouble finding that site.",
  "this site can’t be reached",
  "this site can't be reached",
  "this page isn’t working",
  "this page isn't working",
]);

/**
 * True when the tab shows a page that really loaded: http(s), loading complete,
 * and not a browser error page. Chrome and Edge keep the typed URL on an error
 * page and title it with the bare host (or the URL); Firefox uses its own error
 * titles. A real page without a <title> looks the same and is not counted, which
 * only costs that page its spawn.
 */
export function isLoadedPage(tab: TabSnapshot): boolean {
  if (tab.incognito || !tab.active || tab.status !== "complete" || !tab.url) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(tab.url);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return false;
  }
  const title = (tab.title ?? "").trim().toLowerCase();
  if (title.length === 0 || ERROR_PAGE_TITLES.has(title)) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const bare = `${host}${url.pathname === "/" ? "" : url.pathname}`;
  const href = url.href.toLowerCase();
  return ![host, `${host}/`, bare, href, href.replace(/^https?:\/\//, "")].includes(title);
}

export interface DwellTrackerOptions {
  dwellMs?: number;
  now: () => number;
  /** Called once per continuous foreground stay that reaches the dwell time. */
  onCredit: (url: string) => void | Promise<void>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface DwellTracker {
  /** The active tab of the focused window changed or updated; null when no window has focus. */
  focus(tab: TabSnapshot | null): void;
  /** Re-checks the current stay (from an alarm or any event). */
  check(): void;
  /** The current stay, for persisting across a service-worker restart. */
  current(): { tabId: number; url: string; since: number; credited: boolean } | null;
  /** Restores a persisted stay (same shape as `current`). */
  restore(stay: { tabId: number; url: string; since: number; credited: boolean } | null): void;
}

/**
 * Times continuous foreground stays on loaded pages. A stay starts when a loaded
 * page becomes the focused active tab, restarts when its tab or URL changes, and
 * is dropped when focus leaves the browser or the page stops being a loaded page.
 * Pure (timers and clock injected), so the service worker's logic is testable.
 */
export function createDwellTracker(options: DwellTrackerOptions): DwellTracker {
  const dwellMs = options.dwellMs ?? WILD_DAILY.dwellSeconds * 1000;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let stay: { tabId: number; url: string; since: number; credited: boolean } | null = null;
  let timer: unknown = null;

  const stop = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const check = () => {
    if (!stay || stay.credited) {
      return;
    }
    const elapsed = options.now() - stay.since;
    if (elapsed >= dwellMs) {
      stay.credited = true;
      stop();
      void Promise.resolve(options.onCredit(stay.url)).catch(() => undefined);
      return;
    }
    stop();
    timer = setTimer(check, dwellMs - elapsed);
  };

  return {
    focus(tab) {
      if (!tab || !isLoadedPage(tab)) {
        stay = null;
        stop();
        return;
      }
      const url = tab.url as string;
      if (stay && stay.tabId === tab.tabId && stay.url === url) {
        check();
        return;
      }
      stay = { tabId: tab.tabId, url, since: options.now(), credited: false };
      check();
    },
    check,
    current: () => (stay ? { ...stay } : null),
    restore(saved) {
      stay = saved ? { ...saved } : null;
      check();
    },
  };
}
