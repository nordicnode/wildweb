// Real-build evidence for #175 (Quests 2.0 material rewards, ADR-0255).
// Loads the demo build of extension/dist in Chromium with a fresh profile and
// screenshots a quest row whose reward line carries "+1 <Material>" and the
// claim notice the panel shows after claiming it.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import {
  DEMO_API_URL,
  DEMO_SUPABASE_URL,
  demoResponse,
} from "./shots/demo-api.ts";

const repo = "/home/mikey/.capy/worktrees/jam_01MB7CV1YB7FGSEFGVBDVK2MGR/wildweb";
const dir = path.join(repo, "extension/dist-demo");
const out = "/home/mikey/.capy/work/quests-shots";
mkdirSync(out, { recursive: true });

const now = Date.now();
const ctx = await chromium.launchPersistentContext(
  mkdtempSync(path.join(tmpdir(), "ww-quests-")),
  {
    channel: "chromium",
    headless: true,
    deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  },
);
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent("serviceworker");
const id = new URL(sw.url()).host;
await sw.evaluate(
  async ([items, sessionItems]) => {
    await chrome.storage.local.set(items);
    await chrome.storage.session.set(sessionItems);
  },
  [
    { "wildweb.onboarding": { version: 99, seenAt: now } },
    { "wildweb.auth.accessToken": "demo-token", "wildweb.auth.expiresAt": now + 86_400_000 },
  ] as const,
);

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

// The demo quests fixture, with the completed daily slot paying a material
// (the shape the 2.0 server returns: reward.material = { id, count }).
function questsBody(): Record<string, unknown> {
  const body = demoResponse("GET", `${DEMO_API_URL}/quests`, Date.now()).body as {
    daily: Record<string, unknown>[];
    weekly: Record<string, unknown>[];
  };
  for (const quest of body.daily as Record<string, unknown>[]) {
    if (quest.complete === true) {
      quest.claimed = false;
      quest.reward = { ...(quest.reward as object), material: { id: "amber", count: 1 } };
    }
  }
  return body as unknown as Record<string, unknown>;
}

async function claimBody(): Promise<Record<string, unknown>> {
  const body = (await questsPayload) as {
    daily: Record<string, unknown>[];
  };
  const quest = body.daily.find((q) => (q.complete as boolean) === true) ?? body.daily[0];
  return { questId: quest?.id, reward: quest?.reward, bonus: null, alreadyClaimed: false, shells: 340 };
}
const questsPayload = Promise.resolve(questsBody());

await ctx.route(`${DEMO_API_URL}/**`, async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const url = new URL(req.url());
  if (req.method() === "POST" && url.pathname.startsWith("/quests/")) {
    console.log("claim response", JSON.stringify(await claimBody()));
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify(await claimBody()),
    });
  }
  if (req.method() === "GET" && url.pathname === "/quests") {
    console.log("served first daily", JSON.stringify((await questsPayload as any).daily[0]));
  }
  const res = demoResponse(req.method(), req.url(), Date.now());
  return route.fulfill({
    status: res.status,
    headers: cors,
    contentType: "application/json",
    body: JSON.stringify(url.pathname === "/quests" ? await questsPayload : res.body),
  });
});
await ctx.route(`${DEMO_SUPABASE_URL}/**`, (route) => route.abort());

const page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.setViewportSize({ width: 420, height: 900 });
await page.goto(`chrome-extension://${id}/sidepanel.html`);
await page.waitForSelector("[data-quests]", { timeout: 20_000 });
const row = page.locator("[data-quest]").filter({ has: page.locator("[data-quest-reward]") }).first();
await row.scrollIntoViewIfNeeded();
await page.waitForTimeout(500);
const card = page.locator("[data-quests]");
await card.screenshot({ path: path.join(out, "quest-row-material-reward.png"), fullPage: true });
console.log("row reward text:", await row.locator("[data-quest-reward]").innerText());
const claim = row.locator("[data-action='quest-claim']");
if (await claim.count()) {
  await claim.click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(out, "quest-claim-notice.png"), fullPage: true });
  const notice = await page.locator("text=/Quest claimed:/").first().innerText().catch(() => "(no notice)");
  console.log("notice:", notice);
} else {
  console.log("no claim button on the first row");
}
console.log("page errors:", errors);
await ctx.close();
console.log("wrote", out);
