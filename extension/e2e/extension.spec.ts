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

test("unpacked extension loads, serves the side panel and makes no network requests", async () => {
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
    await expect(page.locator("[data-state='signed-out']")).toBeVisible();
    await expect(page.locator("[data-status]")).toContainText("Signed out");
    await expect(page.locator("[data-status]")).toContainText("not configured");
    await expect(page.locator("[data-signin='google']")).toBeVisible();
    await expect(page.locator("[data-signin='google']")).toBeDisabled();
    await expect(page.locator("[data-signin='github']")).toBeVisible();
    await expect(page.locator("[data-signin='github']")).toBeDisabled();
    await expect(page.locator("[data-note='unconfigured']")).toBeVisible();

    await page.reload();
    await expect(page.locator("[data-state='signed-out']")).toBeVisible();
    await expect(page.locator("[data-signin='google']")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    const remoteRequests = networkRequests.filter((url) => /^(https?|wss?):/i.test(url));
    expect(remoteRequests).toEqual([]);
  } finally {
    await context.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
