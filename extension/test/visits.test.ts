import { type SiteInfo, WILD_DAILY } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import {
  createDwellTracker,
  creditVisit,
  isErrorPageTitle,
  isLoadedPage,
  normalizeTitle,
  type TabSnapshot,
  VISITS_KEY,
  visitStatus,
} from "../src/visits";
import { MemoryKeyValueStore } from "./fakes";

const DAY = Date.UTC(2027, 0, 1, 10, 0);
const NEXT_DAY = DAY + 86_400_000;
const wild = (i: number): SiteInfo => ({
  domain: `small-site-${i}.example`,
  biome: "reef",
  tier: "wilds",
});
const CURATED: SiteInfo = { domain: "github.com", biome: "caverns", tier: "curated" };

function tab(overrides: Partial<TabSnapshot> = {}): TabSnapshot {
  return {
    tabId: 1,
    windowId: 1,
    url: "https://www.small-site-1.example/post/7",
    status: "complete",
    title: "A post about herons",
    active: true,
    incognito: false,
    ...overrides,
  };
}

describe("isLoadedPage (real visits, ADR-0043)", () => {
  it("accepts a fully loaded http(s) page with a real title", () => {
    expect(isLoadedPage(tab())).toBe(true);
    expect(isLoadedPage(tab({ url: "http://example.org/", title: "Example Domain" }))).toBe(true);
  });

  it("rejects pages still loading, inactive, incognito or not on the web", () => {
    expect(isLoadedPage(tab({ status: "loading" }))).toBe(false);
    expect(isLoadedPage(tab({ active: false }))).toBe(false);
    expect(isLoadedPage(tab({ incognito: true }))).toBe(false);
    expect(isLoadedPage(tab({ url: "chrome://newtab/" }))).toBe(false);
    expect(isLoadedPage(tab({ url: "chrome-error://chromewebdata/" }))).toBe(false);
    expect(isLoadedPage(tab({ url: undefined }))).toBe(false);
  });

  it("rejects browser error pages for made-up sites", () => {
    // Chrome/Edge keep the typed URL and title the error page with the host.
    expect(
      isLoadedPage(tab({ url: "https://made-up-farm-1.com/", title: "made-up-farm-1.com" })),
    ).toBe(false);
    expect(
      isLoadedPage(tab({ url: "https://made-up-farm-1.com/x", title: "made-up-farm-1.com/x" })),
    ).toBe(false);
    expect(isLoadedPage(tab({ title: "Problem loading page" }))).toBe(false);
    expect(isLoadedPage(tab({ title: "Server Not Found" }))).toBe(false);
    expect(isLoadedPage(tab({ title: "" }))).toBe(false);
  });
});

describe("error and interstitial pages never count (ADR-0126)", () => {
  const SITE = "https://shop.small-site-1.example/cart";

  it("rejects browser-owned schemes on the committed or pending URL", () => {
    for (const url of [
      "chrome-error://chromewebdata/",
      "edge-error://chromewebdata/",
      "about:blank",
      "about:neterror?e=dnsNotFound&u=https%3A//made-up.example/",
      "about:certerror?e=nssBadCert",
      "chrome://interstitials/ssl",
      "data:text/html,<title>Shop</title>",
      "file:///home/me/shop.html",
      "view-source:https://shop.example/",
      "not a url",
    ]) {
      expect(isLoadedPage(tab({ url, title: "Shop" })), url).toBe(false);
    }
    // The tab still shows the typed URL while Chrome commits its error page.
    expect(
      isLoadedPage(tab({ url: SITE, pendingUrl: "chrome-error://chromewebdata/", title: "Shop" })),
    ).toBe(false);
    // Any navigation still pending is not a finished load either.
    expect(isLoadedPage(tab({ url: SITE, pendingUrl: `${SITE}?step=2`, title: "Shop" }))).toBe(
      false,
    );
    // No pending URL, or a pending URL equal to the committed one, is fine.
    expect(isLoadedPage(tab({ url: SITE, pendingUrl: undefined, title: "Cart" }))).toBe(true);
    expect(isLoadedPage(tab({ url: SITE, pendingUrl: "", title: "Cart" }))).toBe(true);
    expect(isLoadedPage(tab({ url: SITE, pendingUrl: SITE, title: "Cart" }))).toBe(true);
  });

  it("rejects certificate, network and auth interstitials shown over the site's URL", () => {
    for (const title of [
      "Privacy error",
      "Your connection is not private",
      "Your connection isn\u2019t private",
      "This site can\u2019t be reached",
      "This site can't be reached",
      "This page isn\u2019t working",
      "This site can\u2019t provide a secure connection",
      "Can\u2019t reach this page",
      "Hmm\u2026 can't reach this page",
      "Secure Connection Failed",
      "Warning: Potential Security Risk Ahead",
      "Unable to connect",
      "Hmm. We\u2019re having trouble finding that site.",
      "Sign in to proxy",
      "Sign in to proxy.corp.example:8080",
      "Sign in to corp proxy",
      "Proxy Authentication Required",
      "HTTP ERROR 401",
      "Error 403",
      "401 Unauthorized",
      "401 Authorization Required",
      "403 - Forbidden: Access is denied.",
      "407 Proxy Authentication Required",
      "502 Bad Gateway",
      "503 Service Temporarily Unavailable",
      "404",
      "Just a moment...",
      "Attention Required! | Cloudflare",
      // Chrome's certificate interstitial in other locales
      "Datenschutzfehler",
      "Erreur de confidentialit\u00e9",
      "Error de privacidad",
      "\u30d7\u30e9\u30a4\u30d0\u30b7\u30fc \u30a8\u30e9\u30fc",
    ]) {
      expect(isErrorPageTitle(title), title).toBe(true);
      expect(isLoadedPage(tab({ url: SITE, title })), title).toBe(false);
    }
  });

  it("is not fooled by case, spacing or apostrophe style", () => {
    expect(normalizeTitle("  PRIVACY\u00a0  ERROR ")).toBe("privacy error");
    expect(normalizeTitle("Can\u2019t reach this page")).toBe("can't reach this page");
    expect(isLoadedPage(tab({ url: SITE, title: "\tprivacy   ERROR\n" }))).toBe(false);
  });

  it("rejects Chrome's host-titled network-error pages, with or without www.", () => {
    const url = "https://www.made-up-farm-3.com/barn";
    for (const title of [
      "www.made-up-farm-3.com",
      "made-up-farm-3.com",
      "made-up-farm-3.com/",
      "made-up-farm-3.com/barn",
      "MADE-UP-FARM-3.COM/barn",
      "https://www.made-up-farm-3.com/barn",
    ]) {
      expect(isLoadedPage(tab({ url, title })), title).toBe(false);
    }
  });

  it("still counts real pages whose titles only look a bit like errors", () => {
    for (const title of [
      "500 Days of Summer (2009) - Reviews",
      "404 Media: independent tech journalism",
      "Privacy error codes explained | Dev blog",
      "How to fix \u201cYour connection is not private\u201d",
      "Sign in to your account",
      "Sign in to Proxyman",
      "Error handling in Rust",
      "made-up-farm-3.com \u2013 Fresh eggs daily",
    ]) {
      expect(isErrorPageTitle(title), title).toBe(false);
      expect(isLoadedPage(tab({ url: "https://www.made-up-farm-3.com/", title })), title).toBe(
        true,
      );
    }
  });

  it("drops a stay that turns into an error page before the dwell time", () => {
    let now = DAY;
    const credits: string[] = [];
    const timers: Array<{ fn: () => void; at: number; live: boolean }> = [];
    const tracker = createDwellTracker({
      now: () => now,
      onCredit: (url) => {
        credits.push(url);
      },
      setTimer: (fn, ms) => {
        const timer = { fn, at: now + ms, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        (handle as { live: boolean }).live = false;
      },
    });
    const advance = (ms: number) => {
      now += ms;
      for (const timer of timers) {
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.fn();
        }
      }
    };
    tracker.focus(tab({ url: SITE, title: "Cart" }));
    advance(10_000);
    // Reload hits an expired certificate: same tab, same URL, interstitial title.
    tracker.focus(tab({ url: SITE, title: "Privacy error" }));
    expect(tracker.current()).toBeNull();
    advance(120_000);
    expect(credits).toEqual([]);
    // The DNS error page Chrome commits under chrome-error:// never starts a stay.
    tracker.focus(
      tab({ url: "chrome-error://chromewebdata/", title: "shop.small-site-1.example" }),
    );
    advance(120_000);
    expect(credits).toEqual([]);
  });

  it("keeps the check on the device: no network, storage or messaging in the classifier", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/visits.ts", import.meta.url), "utf8");
    const start = source.indexOf("// Error and interstitial pages (ADR-0126)");
    const end = source.indexOf("export interface DwellTrackerOptions");
    expect(start).toBeGreaterThan(0);
    const classifier = source.slice(start, end);
    expect(classifier).not.toMatch(/fetch\(|XMLHttpRequest|sendMessage|chrome\.|store\.|\.set\(/);
  });
});

describe("createDwellTracker", () => {
  function harness() {
    let now = DAY;
    const timers: Array<{ fn: () => void; at: number; live: boolean }> = [];
    const credits: string[] = [];
    const tracker = createDwellTracker({
      now: () => now,
      onCredit: (url) => {
        credits.push(url);
      },
      setTimer: (fn, ms) => {
        const timer = { fn, at: now + ms, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        (handle as { live: boolean }).live = false;
      },
    });
    const advance = (ms: number) => {
      now += ms;
      for (const timer of timers) {
        if (timer.live && timer.at <= now) {
          timer.live = false;
          timer.fn();
        }
      }
    };
    return { tracker, credits, advance };
  }

  it("credits a loaded page after 20 s in the foreground, once", () => {
    const { tracker, credits, advance } = harness();
    tracker.focus(tab());
    advance(WILD_DAILY.dwellSeconds * 1000 - 1);
    expect(credits).toEqual([]);
    advance(1);
    expect(credits).toEqual(["https://www.small-site-1.example/post/7"]);
    tracker.focus(tab());
    advance(60_000);
    expect(credits).toHaveLength(1);
  });

  it("restarts the clock when the tab or URL changes, and stops when focus leaves", () => {
    const { tracker, credits, advance } = harness();
    tracker.focus(tab());
    advance(15_000);
    tracker.focus(tab({ url: "https://www.small-site-1.example/other" }));
    advance(15_000);
    expect(credits).toEqual([]);
    tracker.focus(null);
    advance(60_000);
    expect(credits).toEqual([]);
    tracker.focus(tab({ tabId: 2 }));
    advance(20_000);
    expect(credits).toHaveLength(1);
  });

  it("never credits an error page however long it stays open", () => {
    const { tracker, credits, advance } = harness();
    tracker.focus(tab({ url: "https://made-up-farm-2.com/", title: "made-up-farm-2.com" }));
    advance(120_000);
    expect(credits).toEqual([]);
  });

  it("finishes a stay restored after a service-worker restart", () => {
    const { tracker, credits, advance } = harness();
    tracker.restore({ tabId: 1, url: "https://a.example/", since: DAY - 25_000, credited: false });
    expect(credits).toEqual(["https://a.example/"]);
    tracker.restore({ tabId: 1, url: "https://b.example/", since: DAY - 5_000, credited: false });
    advance(15_000);
    expect(credits).toEqual(["https://a.example/", "https://b.example/"]);
    expect(tracker.current()?.credited).toBe(true);
  });
});

describe("visit ledger and the on-device soft cap (ADR-0043)", () => {
  it("does not count a site until it has had a real visit today", async () => {
    const store = new MemoryKeyValueStore();
    expect(await visitStatus(store, wild(1), DAY)).toEqual({
      creditedToday: false,
      factor: 1,
      newWildToday: 0,
    });
    await creditVisit(store, wild(1), DAY);
    expect(await visitStatus(store, wild(1), DAY)).toMatchObject({
      creditedToday: true,
      factor: 1,
    });
    // A new UTC day needs a new real visit.
    expect((await visitStatus(store, wild(1), NEXT_DAY)).creditedToday).toBe(false);
  });

  it("gives the first 60 new wild sites full odds, then tapers, never to zero", async () => {
    const store = new MemoryKeyValueStore();
    const factors: number[] = [];
    for (let i = 0; i < WILD_DAILY.fullOddsSites + 40; i++) {
      factors.push((await creditVisit(store, wild(i), DAY)).factor);
    }
    expect(factors.slice(0, WILD_DAILY.fullOddsSites).every((f) => f === 1)).toBe(true);
    expect(factors[WILD_DAILY.fullOddsSites]).toBeLessThan(1);
    expect(Math.min(...factors)).toBeGreaterThan(0);
    expect((await visitStatus(store, wild(0), DAY)).newWildToday).toBe(
      WILD_DAILY.fullOddsSites + 40,
    );
  });

  it("does not count curated sites or revisits, and revisits keep full odds", async () => {
    const store = new MemoryKeyValueStore();
    for (let i = 0; i < WILD_DAILY.fullOddsSites + 10; i++) {
      await creditVisit(store, wild(i), DAY);
    }
    const late = wild(WILD_DAILY.fullOddsSites + 9);
    expect((await visitStatus(store, late, DAY)).factor).toBeLessThan(1);
    // Revisiting today changes nothing and uses no slot.
    const again = await creditVisit(store, wild(0), DAY);
    expect(again).toMatchObject({ firstToday: false, factor: 1 });
    // Curated sites are uncapped and not counted.
    expect(await creditVisit(store, CURATED, DAY)).toMatchObject({ factor: 1, firstToday: true });
    expect((await visitStatus(store, CURATED, DAY)).newWildToday).toBe(
      WILD_DAILY.fullOddsSites + 10,
    );
    // Tomorrow the count restarts, and yesterday's late site is a full-odds revisit.
    const revisit = await creditVisit(store, late, NEXT_DAY);
    expect(revisit).toMatchObject({ factor: 1, newWildToday: 0 });
    expect((await creditVisit(store, wild(999), NEXT_DAY)).newWildToday).toBe(1);
  });

  it("stores no domain: salted 64-bit hashes, days and a count only", async () => {
    const store = new MemoryKeyValueStore();
    await creditVisit(store, wild(1), DAY);
    await creditVisit(store, CURATED, DAY);
    const json = JSON.stringify(store.data.get(VISITS_KEY));
    expect(json).not.toContain("small-site");
    expect(json).not.toContain("github");
    const ledger = store.data.get(VISITS_KEY) as { sites: Record<string, unknown>; salt: string };
    expect(Object.keys(ledger.sites).every((h) => /^[0-9a-f]{16}$/.test(h))).toBe(true);
    expect(ledger.salt).toMatch(/^[0-9a-f]{32}$/);
  });

  it("forgets sites not visited for 30 days", async () => {
    const store = new MemoryKeyValueStore();
    await creditVisit(store, wild(1), DAY);
    await creditVisit(store, wild(2), DAY + 31 * 86_400_000);
    const ledger = store.data.get(VISITS_KEY) as { sites: Record<string, unknown> };
    expect(Object.keys(ledger.sites)).toHaveLength(1);
  });
});
