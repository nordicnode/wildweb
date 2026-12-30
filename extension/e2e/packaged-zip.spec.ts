import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test } from "@playwright/test";
import {
  extensionIdFromPublicKey,
  packageExtension,
  readZip,
} from "../../scripts/package-extension.ts";

// ADR-0026: the Chrome tester zip pins its extension id with a manifest "key", so every
// tester gets the same id (needed for the Supabase redirect and the Worker CORS allow-list).
// Packages the already-built extension/dist (CI builds it first) and loads the unzipped
// folder in real Chromium, as a tester would with "Load unpacked".
const builtDist = fileURLToPath(new URL("../dist", import.meta.url));

test("the Chrome tester zip loads unpacked with the id its key pins", async () => {
  const work = mkdtempSync(path.join(tmpdir(), "wildweb-zip-e2e-"));
  try {
    const der = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({
      format: "der",
      type: "spki",
    });
    const publicKey = Buffer.from(der).toString("base64");
    const expectedId = extensionIdFromPublicKey(publicKey);

    const result = packageExtension({
      outDir: path.join(work, "out"),
      buildDir: builtDist,
      envDir: path.join(work, "no-env"),
      allowUnconfigured: true,
      skipBuild: true,
      processEnv: { WILDWEB_CHROME_EXTENSION_KEY: publicKey },
    });
    expect(result.chromeExtensionId).toBe(expectedId);
    const chromeZip = result.chromeZip as string;

    const unpacked = path.join(work, "unpacked");
    for (const [name, data] of readZip(readFileSync(chromeZip))) {
      const target = path.join(unpacked, ...name.split("/"));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
    }

    const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${unpacked}`, `--load-extension=${unpacked}`],
    });
    try {
      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
      }
      expect(new URL(serviceWorker.url()).host).toBe(expectedId);
      const redirect = await serviceWorker.evaluate(() => chrome.identity.getRedirectURL("oauth"));
      expect(redirect).toBe(`https://${expectedId}.chromiumapp.org/oauth`);
    } finally {
      await context.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
