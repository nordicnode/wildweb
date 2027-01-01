import { type SiteInfo, utcDay, WILD_DAILY, wildOddsFactor } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Real visits and the on-device half of the soft daily cap (ADR-0043).
//
// A site only counts (a spawn can show there, the fog lifts around it) after a
// REAL visit: the page finished loading over http(s), it is not a browser error
// or interstitial page (ADR-0126), and it stayed the active tab of a focused window for WILD_DAILY.dwellSeconds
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
  /** The URL the tab is navigating to, before it commits (Chrome `tab.pendingUrl`). */
  pendingUrl?: string | undefined;
  status: string | undefined;
  title: string | undefined;
  active: boolean;
  incognito: boolean;
}

// Error and interstitial pages (ADR-0126). Browsers show their own page for a
// failed load (DNS, connection, certificate, proxy/HTTP auth) and usually keep
// the site's URL in the tab, so the strongest signals come first: the scheme of
// the committed and pending URL (chrome-error://, about:, ...), then a title the
// browser writes from the host, then known error titles. Titles are the last
// resort because they are localised; the list covers English plus the
// certificate interstitial in the biggest Chrome locales. Everything here runs on
// the device on the tab the browser already gave us: nothing is sent or stored.

/** Only pages on the open web can be real visits. */
const WEB_PROTOCOLS = new Set(["http:", "https:"]);

/** Titles browsers give their own error and interstitial pages, normalised. */
const ERROR_PAGE_TITLES = new Set([
  // Chrome / Chromium (certificate interstitial, network errors, HTTP errors)
  "privacy error",
  "your connection is not private",
  "this site can't be reached",
  "this page isn't working",
  "this site can't provide a secure connection",
  "your connection was interrupted",
  "no internet",
  "you are offline",
  "access to this site is blocked",
  "this page has been blocked",
  "proxy authentication required",
  "sign in to proxy",
  // Chrome's certificate interstitial title in other big locales
  "datenschutzfehler",
  "erreur de confidentialité",
  "error de privacidad",
  "errore di privacy",
  "erro de privacidade",
  "privacyfout",
  "błąd prywatności",
  "ошибка конфиденциальности",
  "プライバシー エラー",
  "隐私设置错误",
  // Edge
  "can't reach this page",
  "hmm... can't reach this page",
  "your connection isn't private",
  "this page isn't working right now",
  // Firefox
  "problem loading page",
  "server not found",
  "hmm. we're having trouble finding that site.",
  "unable to connect",
  "secure connection failed",
  "warning: potential security risk ahead",
  "did not connect: potential security issue",
  "the connection has timed out",
  // Challenge and block pages that stand in front of the real page
  "just a moment...",
  "attention required! | cloudflare",
]);

/** Reason phrases of HTTP 4xx/5xx responses that servers put in bare error pages. */
const HTTP_REASONS = [
  "bad request",
  "unauthorized",
  "authorization required",
  "authentication required",
  "proxy authentication required",
  "forbidden",
  "access denied",
  "not found",
  "method not allowed",
  "request timeout",
  "gone",
  "too many requests",
  "internal server error",
  "bad gateway",
  "service unavailable",
  "service temporarily unavailable",
  "gateway timeout",
  "gateway time-out",
];

/** Title shapes of browser auth prompts and bare HTTP error pages. */
const ERROR_TITLE_PATTERNS: RegExp[] = [
  // "Sign in to proxy.corp:8080" / "Sign in to <host> proxy" (proxy auth prompt).
  /^sign in to\b.*\bproxy\b/,
  /^(?:http )?error:? [45]\d\d$/, // "HTTP ERROR 401", "Error 403"
  // "401", "401 Unauthorized", "502 - Bad Gateway", "403 Forbidden: Access is denied."
  new RegExp(`^(?:error )?[45]\\d\\d(?:[ :|-]+(?:${HTTP_REASONS.join("|")})\\b.*)?$`),
];

/** Lower-case, one kind of apostrophe and ellipsis, single spaces. */
export function normalizeTitle(title: string | undefined): string {
  return (title ?? "")
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when a title is one a browser gives its own error or interstitial page. */
export function isErrorPageTitle(title: string | undefined): boolean {
  const t = normalizeTitle(title);
  return ERROR_PAGE_TITLES.has(t) || ERROR_TITLE_PATTERNS.some((re) => re.test(t));
}

function webUrl(raw: string | undefined): URL | null {
  if (!raw) {
    return null;
  }
  try {
    const url = new URL(raw);
    return WEB_PROTOCOLS.has(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** Chrome and Edge title a network-error page with the bare host or the URL. */
function isHostTitle(title: string, url: URL): boolean {
  const host = url.hostname.toLowerCase();
  const hosts = host.startsWith("www.") ? [host, host.slice(4)] : [host];
  const path = url.pathname === "/" ? "" : url.pathname.toLowerCase();
  const href = url.href.toLowerCase();
  const candidates = new Set([href, href.replace(/^https?:\/\//, "")]);
  for (const h of hosts) {
    candidates.add(h);
    candidates.add(`${h}/`);
    candidates.add(`${h}${path}`);
  }
  return candidates.has(title);
}

/**
 * True when the tab shows a page that really loaded: http(s), loading complete,
 * nothing pending, and not a browser error or interstitial page (ADR-0043,
 * ADR-0126). A real page without a <title> looks like an error page and is not
 * counted, which only costs that page its spawn.
 */
export function isLoadedPage(tab: TabSnapshot): boolean {
  if (tab.incognito || !tab.active || tab.status !== "complete") {
    return false;
  }
  const url = webUrl(tab.url);
  if (!url) {
    return false; // chrome-error://, chrome://, about:, data:, file:, ... or no URL
  }
  // A pending navigation has not committed yet; a pending error page never will.
  if (tab.pendingUrl !== undefined && tab.pendingUrl !== "" && tab.pendingUrl !== tab.url) {
    return false;
  }
  const title = normalizeTitle(tab.title);
  if (title.length === 0 || isErrorPageTitle(title)) {
    return false;
  }
  return !isHostTitle(title, url);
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
