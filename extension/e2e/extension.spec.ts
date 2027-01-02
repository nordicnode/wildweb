import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test } from "@playwright/test";

const extensionPath = fileURLToPath(new URL("../dist", import.meta.url));
const ALLOWED_PERMISSIONS = [
  "activeTab",
  "tabs",
  "identity",
  "storage",
  "sidePanel",
  "alarms",
  "notifications",
];

test("unpacked extension loads, serves the side panel and Hub, and makes no network requests", async () => {
  // A real visit takes ~20 s in the foreground before it counts (ADR-0043).
  test.setTimeout(150_000);
  const userDataDir = mkdtempSync(path.join(tmpdir(), "wildweb-e2e-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });

  try {
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
    }
    expect(serviceWorker.url()).toMatch(/^chrome-extension:\/\/[a-z]+\/background\.js$/);

    const manifest = await serviceWorker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.manifest_version).toBe(3);
    expect([...(manifest.permissions ?? [])].sort()).toEqual([...ALLOWED_PERMISSIONS].sort());
    expect(manifest.host_permissions ?? []).toEqual([]);
    expect(manifest.optional_permissions).toEqual(["scripting"]);
    expect(manifest.optional_host_permissions).toEqual(["<all_urls>"]);
    expect(manifest.content_scripts ?? []).toEqual([]);
    expect(manifest.side_panel?.default_path).toBe("sidepanel.html");
    const background = manifest.background as { service_worker?: string } | undefined;
    expect(background?.service_worker).toBe("background.js");
    expect(manifest.minimum_chrome_version).toBeTruthy();

    await expect
      .poll(() =>
        serviceWorker.evaluate(
          async () => (await chrome.alarms.get("wildweb-heartbeat"))?.periodInMinutes,
        ),
      )
      .toBe(15);
    await expect
      .poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({})))
      .toBe("WW");
    await expect
      .poll(() =>
        serviceWorker.evaluate(async () =>
          Object.keys(await chrome.notifications.getAll()).includes("wildweb-welcome"),
        ),
      )
      .toBe(true);

    // Fog of war (ADR-0028): a REAL visit reveals map cells, recorded on the
    // device by the service worker. Since ADR-0043 a visit counts only once the
    // page has loaded and stayed in the foreground for ~20 s, so this waits. The
    // site is served locally by a route, so nothing reaches the network.
    await context.route("https://github.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>local</title>" }),
    );
    const visit = await context.newPage();
    await visit.goto("https://github.com/nordicnode");
    await expect
      .poll(
        () =>
          serviceWorker.evaluate(async () => {
            const stored = (await chrome.storage.local.get("wildweb.fog"))["wildweb.fog"] as
              | { cells?: string }
              | undefined;
            return stored?.cells ? atob(stored.cells).replace(/\0/g, "").length : 0;
          }),
        { timeout: 60_000, intervals: [1_000] },
      )
      .toBeGreaterThan(0);
    const fogRecord = await serviceWorker.evaluate(
      async () => (await chrome.storage.local.get("wildweb.fog"))["wildweb.fog"],
    );
    expect(JSON.stringify(fogRecord)).not.toContain("github");
    // The real-visit ledger keeps salted hashes and counts, never a domain.
    const visitLedger = await serviceWorker.evaluate(
      async () => (await chrome.storage.local.get("wildweb.visits"))["wildweb.visits"],
    );
    expect(visitLedger).toBeTruthy();
    expect(JSON.stringify(visitLedger)).not.toContain("github");
    await visit.close();
    await context.unroute("https://github.com/**");

    const extensionId = new URL(serviceWorker.url()).host;
    const networkRequests: string[] = [];
    context.on("request", (request) => networkRequests.push(request.url()));

    const page = await context.newPage();
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    // First run (ADR-0036): a short, skippable intro opens once over the panel.
    const intro = page.locator("[data-onboarding]");
    await expect(intro).toHaveAttribute("data-onboarding", "world");
    await expect(intro.locator("img.pixel-art").first()).toBeVisible();
    await page.locator("[data-onboarding-action='next']").click();
    await expect(intro).toHaveAttribute("data-onboarding", "tribe");
    await page.locator("[data-onboarding-action='back']").click();
    await expect(intro).toHaveAttribute("data-onboarding", "world");
    for (const id of ["tribe", "starter", "dens", "hub"]) {
      await page.locator("[data-onboarding-action='next']").click();
      await expect(intro).toHaveAttribute("data-onboarding", id);
    }
    await page.locator("[data-onboarding-action='done']").click();
    await expect(intro).toHaveCount(0);
    await expect(page.locator("[data-state='signed-out']")).toBeVisible();
    await expect(page.locator("[data-status]")).toContainText("Signed out");
    await expect(page.locator("[data-status]")).toContainText("not configured");
    await expect(page.locator("[data-signin='google']")).toBeVisible();
    await expect(page.locator("[data-signin='google']")).toBeDisabled();
    await expect(page.locator("[data-signin='github']")).toBeVisible();
    await expect(page.locator("[data-signin='github']")).toBeDisabled();
    await expect(page.locator("[data-note='unconfigured']")).toBeVisible();
    // Header (onboarding-v2 O6): Map, Guide and the gear; no duplicate site line,
    // and the tab bar only appears once the player is in the game.
    await expect(page.locator("[data-open-hub]")).toHaveText("Map");
    await expect(page.locator("[data-action='help']")).toHaveText("Guide");
    await expect(page.locator("[data-action='settings'] canvas.art-gear")).toBeVisible();
    await expect(page.locator("[data-site]")).toHaveCount(0);
    await expect(page.locator("[data-tab-bar]")).toHaveCount(0);
    // O7 surfaces are signed-in only: the single Guard button + picker on
    // Here, and the roster / Battle prep fold on Team (clicked for real in
    // the shots harness against the demo API).
    await expect(page.locator("[data-action='guard-open']")).toHaveCount(0);
    await expect(page.locator("[data-guard-picker]")).toHaveCount(0);
    await expect(page.locator("[data-creature-toggle]")).toHaveCount(0);
    await expect(page.locator("[data-battle-prep]")).toHaveCount(0);

    await page.reload();
    await expect(page.locator("[data-state='signed-out']")).toBeVisible();
    await expect(page.locator("[data-signin='google']")).toBeVisible();
    // Seen once: no intro after a reload, but "?" re-opens it and Skip closes it.
    await expect(page.locator("[data-onboarding]")).toHaveCount(0);
    await page.locator("[data-action='help']").click();
    await expect(page.locator("[data-onboarding='world']")).toBeVisible();
    await page.locator("[data-onboarding-action='skip']").click();
    await expect(page.locator("[data-onboarding]")).toHaveCount(0);

    // Settings and About: toggles persist on the device; the disclaimer and version show.
    await page.locator("[data-action='settings']").click();
    await expect(page.locator("[data-state='settings']")).toBeVisible();
    await expect(page.locator("[data-disclaimer]")).toContainText("not affiliated");
    await expect(page.locator("[data-traffic-credits]")).toContainText("Tranco");
    await expect(page.locator("[data-traffic-credits]")).toContainText("Wikimedia");
    await expect(page.locator("[data-page-metadata]")).toHaveText(
      "Page metadata is read on the device and discarded.",
    );
    await expect(page.locator("[data-site-credits]")).toContainText("Cloudflare Radar");
    await expect(page.locator("[data-site-credits]")).toContainText("UT1 blacklists");
    await expect(page.locator("[data-site-credits]")).toContainText("Wikidata");
    await expect(page.locator("[data-site-credits]")).toContainText("CC BY-SA 4.0");
    await expect(page.locator("[data-setting='sharperSorting']")).toBeVisible();
    await expect(page.locator("[data-version]")).toContainText(manifest.version);
    await page.locator("[data-setting='reduceMotion'] input").check();
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await chrome.storage.local.get("wildweb.settings"))["wildweb.settings"],
        ),
      )
      .toEqual({ notifications: true, reduceMotion: true, sharperSorting: false });
    await expect(page.locator("html")).toHaveClass(/reduce-motion/);
    await page.locator("[data-action='settings']").click();
    await expect(page.locator("[data-state='signed-out']")).toBeVisible();

    // The Hub opens from the side panel in a new tab and draws the map with
    // PixiJS under the extension CSP, which blocks eval.
    const [hub] = await Promise.all([
      context.waitForEvent("page"),
      page.locator("[data-open-hub]").click(),
    ]);
    hub.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(`hub: ${message.text()}`);
      }
    });
    hub.on("pageerror", (error) => consoleErrors.push(`hub: ${error.message}`));
    await hub.waitForLoadState();
    expect(hub.url()).toBe(`chrome-extension://${extensionId}/hub.html`);
    // The extension CSP is enforced on the Hub and forbids eval, so the map
    // below proves PixiJS runs without it. DevTools evaluation is exempt from
    // CSP, so probe with an inline script, which the same script-src blocks.
    const violation = await hub.evaluate(
      () =>
        new Promise<{ directive: string; policy: string; ran: boolean }>((resolve) => {
          document.addEventListener("securitypolicyviolation", (event) =>
            resolve({
              directive: event.effectiveDirective,
              policy: event.originalPolicy,
              ran: document.body.dataset.inlineRan === "yes",
            }),
          );
          const probe = document.createElement("script");
          probe.textContent = "document.body.dataset.inlineRan = 'yes';";
          document.head.append(probe);
          setTimeout(
            () =>
              resolve({
                directive: "",
                policy: "",
                ran: document.body.dataset.inlineRan === "yes",
              }),
            2000,
          );
        }),
    );
    expect(violation.ran).toBe(false);
    expect(violation.directive).toMatch(/^script-src/);
    expect(violation.policy).toContain("script-src 'self'");
    expect(violation.policy).not.toMatch(/(^|\s)'unsafe-eval'/);
    await expect(hub.locator("[data-map-host]")).toHaveAttribute("data-map-state", "ready", {
      timeout: 20_000,
    });
    await expect(hub.locator("[data-map-host] canvas[data-map-canvas]")).toBeVisible();
    await expect(hub.locator("[data-explored]")).not.toContainText("Explored: 0%");
    // Tribe emblems from the bundled art (ADR-0029) load locally in the legend.
    const emblems = hub.locator("[data-legend-tribes] img.art-tribe");
    await expect(emblems).toHaveCount(3);
    await expect
      .poll(() =>
        emblems.evaluateAll((imgs) =>
          imgs.every((img) => (img as HTMLImageElement).naturalWidth === 32),
        ),
      )
      .toBe(true);
    // The painted atlas (ADR-0044): World, Region and Close levels, chunks painted
    // by bundled workers, labels placed, search and the den card, all on device.
    const mapHost = hub.locator("[data-map-host]");
    await expect(mapHost).toHaveAttribute("data-map-detail", "world");
    await expect(mapHost).toHaveAttribute("data-atlas-ready", "1", { timeout: 30_000 });
    await expect
      .poll(async () => Number(await mapHost.getAttribute("data-labels")))
      .toBeGreaterThan(10);
    await hub.locator("[data-zoom-level='region']").click();
    await expect(mapHost).toHaveAttribute("data-map-detail", "region");
    await hub.locator("[data-zoom='in']").click();
    await hub.locator("[data-zoom-level='close']").click();
    await expect(mapHost).toHaveAttribute("data-map-detail", "close");
    await hub.locator("[data-search-input]").fill("forkdeep");
    await expect(hub.locator("[data-search-results] li").first()).toContainText("Forkdeep");
    await hub.locator("[data-search-input]").press("Enter");
    await expect(hub.locator("[data-den-card]")).toBeVisible();
    await expect(hub.locator("[data-den-card]")).toContainText("github.com");
    await expect(mapHost).toHaveAttribute("data-chunks-pending", "0", { timeout: 60_000 });
    await hub.locator("[data-zoom='reset']").click();
    await expect(mapHost).toHaveAttribute("data-map-detail", "world");
    await expect(hub).toHaveTitle("Wildweb Map");
    await expect(hub.locator("[data-tab='clan']")).toHaveCount(0);
    await hub.locator("[data-tab='dex']").click();
    await expect(hub.locator("[data-panel='dex']")).toBeVisible();
    await expect(hub.locator("[data-panel='map']")).toBeHidden();
    // A local build has no server: the Dex says how to sign in, with a way to do it.
    await expect(hub.locator("[data-dex-empty]")).toContainText("Sign in to see your dex");
    await hub.locator("[data-dex-empty] [data-action='open-panel']").click();
    await expect(hub.locator("[data-dex-status]")).not.toBeEmpty();
    await hub.locator("[data-tab='team']").click();
    await expect(hub.locator("[data-panel='team']")).toBeVisible();
    await expect(hub.locator("[data-panel='team']")).toContainText("Tribe tab");
    await hub.locator("[data-tab='map']").click();
    await expect(hub.locator("[data-panel='map']")).toBeVisible();

    // Only the CSP probe above may log an error.
    expect(
      consoleErrors.filter((error) => !error.includes("Executing inline script violates")),
    ).toEqual([]);
    const remoteRequests = networkRequests.filter((url) => /^(https?|wss?):/i.test(url));
    expect(remoteRequests).toEqual([]);
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
