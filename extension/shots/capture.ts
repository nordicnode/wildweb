// Real-extension screenshots: loads the BUILT extension (extension/dist) into
// headless Chromium with Playwright and captures what a player sees. These are
// the "finished product" images the owner reviews (never mockups).
//
//   pnpm shots                         # build the extension, capture everything to /tmp/wildweb-shots
//   pnpm shots <out-dir> [views]       # views: comma list, default all
//   (equivalent: pnpm --filter @wildweb/extension build, then from extension/:
//    node --import ../scripts/art/ts-hooks.mjs shots/capture.ts <out-dir> [views])
//
// Views: world, region, den (Hub map at the three zooms, den card opened in the
// Den view), close (Close/Den view once per biome), creatures (Hub Creatures
// tab with a seeded roster), welcome (O8 first run end to end: Hub welcome
// page, hello card, Start, auto human check, tribe cards, tap-to-hatch egg,
// reveal, home), panel (side panel after Start, signed out), home (signed-in side panel against
// the local demo API in demo-api.ts, built into dist-demo/; ADR-0053), breed
// (the same panel with the breeding picker open and two parents chosen), battle
// (a den card's animated battle replay, signed in; ADR-0069).
// Everything is local: a demo den snapshot and fog are written to
// chrome.storage.local, the one "visited" site is served by a route, and no
// request reaches the network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { randomGenome } from "../../shared/src/creature-genome.ts";
import {
  BLIGHT_CELL_TILES,
  BLIGHT_COLS,
  blightedCount,
  encodeBlightGrid,
  initialBlight,
  placeHearts,
} from "../../shared/src/world/blight.ts";
import { worldHour } from "../../shared/src/world/clock.ts";
import {
  DEMO_API_URL,
  DEMO_SUPABASE_URL,
  demoResponse,
  resetDemoEvolved,
  resetDemoFirstRun,
} from "./demo-api.ts";

type MapApi = {
  reset(): void;
  flyTo(x: number, y: number, zoom?: number): void;
  stats(): Record<string, number>;
  markersOnScreen(): { id: string; x: number; y: number }[];
};
type ShotWindow = Window & { wildwebMap: MapApi };

const ALL_VIEWS = [
  "world",
  "region",
  "den",
  "close",
  "team",
  "dex-empty",
  "welcome",
  "panel",
  "home",
  "breed",
  "trader",
  "tabs",
  "dex",
  "blight",
  "battle",
  "favour",
  "narrow",
  "evolve",
] as const;
// Close (Den-level) view centred on one spot per biome, no den card open.
const CLOSE_SPOTS: Record<string, [number, number]> = {
  swamp: [33, 31.4],
  bazaar: [131, 43.4],
  caverns: [209, 41.4],
  reef: [49, 115.4],
  jungle: [131, 115.4],
  highlands: [213, 113.4],
};
type View = (typeof ALL_VIEWS)[number];

// SHOTS_DIST points at another build (e.g. main's, for before/after shots).
const extensionPath = process.env.SHOTS_DIST ?? fileURLToPath(new URL("../dist", import.meta.url));
const demoPath = fileURLToPath(new URL("../dist-demo", import.meta.url));
// A relative <out-dir> is taken from where `pnpm shots` was run (INIT_CWD), not extension/.
const out = path.resolve(
  process.env.INIT_CWD ?? process.cwd(),
  process.argv[2] ?? "/tmp/wildweb-shots",
);
const views = (process.argv[3] ?? ALL_VIEWS.join(","))
  .split(",")
  .filter((v): v is View => (ALL_VIEWS as readonly string[]).includes(v));
mkdirSync(out, { recursive: true });

// Demo den snapshot: 900 held wild dens, tribes clustered by hash bands so
// territory forms, plus a few landmark sites.
const biomes = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"];
const tribes = ["mossborn", "emberclaw", "tidewalkers"];
const owners: Record<string, string> = {};
// Real strength tiers (ADR-0104), so lairs show their sizes (ADR-0058):
// mostly fresh and established dens, a few fortresses.
const tiers: Record<string, number> = {};
for (const [b, biome] of biomes.entries()) {
  for (let i = 0; i < 150; i++) {
    const h = createHash("sha256").update(`demo:${biome}:${i}`).digest("hex");
    const band = (Number.parseInt(h.slice(0, 2), 16) + i * 3) % 7;
    owners[`wilds:${biome}:${h}`] = tribes[(b + (band < 4 ? 0 : band < 6 ? 1 : 2)) % 3] ?? "";
    const t = Number.parseInt(h.slice(2, 4), 16) % 10;
    tiers[`wilds:${biome}:${h}`] = t < 3 ? 0 : t < 6 ? 1 : t < 9 ? 2 : 3;
  }
}
Object.assign(owners, {
  "youtube.com": "emberclaw",
  "netflix.com": "mossborn",
  "twitch.tv": "tidewalkers",
  "github.com": "tidewalkers",
  "wikipedia.org": "mossborn",
  "amazon.com": "emberclaw",
  "reddit.com": "tidewalkers",
  "cnn.com": "mossborn",
  "vimeo.com": "tidewalkers",
});
// Fog: everything revealed except the far corners and a few patches.
const cols = 64;
const rows = 40;
const bits = new Uint8Array(Math.ceil((cols * rows) / 8));
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    const patch =
      (c > 50 && r < 12) ||
      (c < 10 && r > 30) ||
      (c > 26 && c < 34 && r > 33) ||
      Math.hypot(c - 14, r - 9) < 4;
    if (!patch) {
      const i = r * cols + c;
      bits[i >> 3] = (bits[i >> 3] ?? 0) | (1 << (i & 7));
    }
  }
}
const fog = { v: 2, cols, rows, cells: Buffer.from(bits).toString("base64") };

// Roster for the Creatures tab: 12 seeded wild genomes (same code path as wild spawns).
const roster = Array.from({ length: 12 }, (_, i) => {
  const genome = randomGenome(`shots:${i}`);
  return {
    id: `shot-${i}`,
    speciesId: genome.body,
    status: "home",
    care: 40 + ((i * 7) % 60),
    bond: [34, 8, 67, 90][i % 4],
    bondTier: [2, 0, 3, 4][i % 4],
    nickname: i === 0 ? "Pip" : null,
    stats: { vigor: 10 + (i % 5), bite: 8 + (i % 4), guard: 9 + (i % 3), wits: 7 + (i % 6) },
    genome,
  };
});

// Demo Blight for the `blight` view (ADR-0079): this hour's pulse with the
// seeded first grid and its hearts, one whole, one half broken, one cleansed.
function demoPulse(): { pulse: unknown; attemptedAt: number } {
  const hex = (n: number) => createHash("md5").update(`shots-blight-${n}`).digest("hex");
  let seed = hex(0);
  let grid = initialBlight(seed);
  let cells = placeHearts(grid, seed);
  for (let n = 1; n < 40 && cells.length < 3; n++) {
    seed = hex(n);
    grid = initialBlight(seed);
    cells = placeHearts(grid, seed);
  }
  const hp = [400, 180, 0];
  const hour = worldHour(Date.now());
  return {
    attemptedAt: Date.now(),
    pulse: {
      hour,
      seed,
      state: {
        v: 1,
        weather: { block: 0, seed, prev: seed },
        day: { index: 0, seed },
        activity: { attempts: 0, catches: 0 },
        blight: {
          grid: encodeBlightGrid(grid),
          cells: blightedCount(grid),
          week: Math.floor(hour / 168),
          hearts: cells.map((cell, i) => ({ id: i + 1, cell, hp: hp[i % 3] ?? 0, maxHp: 400 })),
        },
      },
    },
  };
}
const blightPulse = demoPulse();
const heartTiles = (
  blightPulse.pulse as { state: { blight: { hearts: { cell: number }[] } } }
).state.blight.hearts.map(
  (h) =>
    [
      (h.cell % BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
      Math.floor(h.cell / BLIGHT_COLS) * BLIGHT_CELL_TILES + BLIGHT_CELL_TILES / 2,
    ] as const,
);

async function launch(
  seed: Record<string, unknown>,
  deviceScaleFactor = 1,
  dir = extensionPath,
  sessionSeed: Record<string, unknown> = {},
) {
  const ctx = await chromium.launchPersistentContext(
    mkdtempSync(path.join(tmpdir(), "ww-shots-")),
    {
      channel: "chromium",
      headless: true,
      deviceScaleFactor,
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    },
  );
  // SHOTS_CLOCK pins the device clock (ISO time) so a shot can be taken at a
  // night hour for the biome; the world clock needs no server.
  if (process.env.SHOTS_CLOCK) await ctx.clock.setFixedTime(new Date(process.env.SHOTS_CLOCK));
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  const id = new URL(sw.url()).host;
  await sw.evaluate(
    async ([items, sessionItems]) => {
      await chrome.storage.local.set(items);
      await chrome.storage.session.set(sessionItems);
    },
    [seed, sessionSeed] as const,
  );
  return { ctx, id };
}

const errors: string[] = [];
// Demo-API routes the client treats as "not available" by design (#247): the
// demo does not model the World Pulse, the legacy den snapshot or the
// fixed bustle sites table (the bundled copy is the fallback), and every
// caller falls back quietly. Their 404s are printed by URL as expected; any
// other failed request is a page error, also printed by URL — never the old
// unnamed "Failed to load resource: 404" lines.
const EXPECTED_DEMO_404 = ["/world", "/dens/snapshot", "/sites"];
const expected404s = new Set<string>();
function watch(page: Page): void {
  page.on("response", (r) => {
    if (r.status() < 400) return;
    const url = r.url();
    const path = url.startsWith(DEMO_API_URL) ? new URL(url).pathname : null;
    if (r.status() === 404 && path !== null && EXPECTED_DEMO_404.includes(path)) {
      if (!expected404s.has(url)) {
        expected404s.add(url);
        console.log("expected 404 (demo does not model it):", url);
      }
      return;
    }
    errors.push(`${r.status()} ${url}`);
    console.log("failed request:", r.status(), url);
  });
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // Resource-load failures are reported above with their URL.
    if (m.text().includes("Failed to load resource")) return;
    const url = m.location().url;
    errors.push(url ? `${m.text()} (${url})` : m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
}

async function hubShots(want: View[]): Promise<void> {
  const { ctx, id } = await launch({
    "wildweb.denSnapshot": { fetchedAt: Date.now(), owners, tiers },
    "wildweb.fog": fog,
    "wildweb.welcome.v2": { version: 99, seenAt: Date.now() },
    "wildweb.roster": roster,
    ...(want.includes("blight") ? { "wildweb.worldPulse": blightPulse } : {}),
  });
  // A web tab so "you are here" has a site (served locally, no network).
  await ctx.route("https://www.twitch.tv/**", (r) =>
    r.fulfill({ status: 200, contentType: "text/html", body: "<title>t</title>" }),
  );
  const tab = await ctx.newPage();
  await tab.goto("https://www.twitch.tv/somebody");
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1600, height: 1048 });
  watch(page);
  await page.goto(`chrome-extension://${id}/hub.html`);
  await page.waitForSelector("[data-map-host][data-map-state='ready']", { timeout: 30_000 });
  await page.waitForSelector("[data-map-host][data-atlas-ready='1']", { timeout: 60_000 });
  const settle = async () => {
    await page.waitForTimeout(700);
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>("[data-map-host]")?.dataset.chunksPending === "0" &&
        (window as unknown as ShotWindow).wildwebMap.stats().queue === 0,
      null,
      { timeout: 180_000, polling: 250 },
    );
    await page.waitForTimeout(500);
  };
  const moves: Partial<Record<View, () => Promise<void>>> = {
    world: () => page.evaluate(() => (window as unknown as ShotWindow).wildwebMap.reset()),
    region: () =>
      page.evaluate(() => (window as unknown as ShotWindow).wildwebMap.flyTo(129, 117, 16)),
    den: () =>
      page.evaluate(() => (window as unknown as ShotWindow).wildwebMap.flyTo(131, 115.4, 80)),
  };
  const names: Partial<Record<View, string>> = {
    world: "1-world",
    region: "2-region",
    den: "3-den",
  };
  for (const v of want) {
    const move = moves[v];
    if (!move) continue;
    await move();
    await settle();
    if (v === "den") {
      // Open the den card on the lair nearest the middle of the view.
      const target = await page.evaluate(() => {
        const ms = (window as unknown as ShotWindow).wildwebMap
          .markersOnScreen()
          .filter((m) => m.id.startsWith("den:"))
          // Well inside the map: a marker at the edge would put the click on
          // the tab bar or a panel (it once opened the Clan tab).
          .filter((m) => m.x > 160 && m.x < 1440 && m.y > 140 && m.y < 860);
        ms.sort((a, b) => Math.hypot(a.x - 760, a.y - 470) - Math.hypot(b.x - 760, b.y - 470));
        return ms[0] ?? null;
      });
      const box = await page.locator("[data-map-host] canvas").first().boundingBox();
      if (target && box) {
        await page.mouse.click(box.x + target.x, box.y + target.y - 20);
      }
      await page.waitForTimeout(300);
    }
    const file = path.join(out, `hub-${names[v]}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
  }
  if (want.includes("close")) {
    for (const [biome, [x, y]] of Object.entries(CLOSE_SPOTS)) {
      await page.evaluate(
        ([x, y]) => (window as unknown as ShotWindow).wildwebMap.flyTo(x, y, 80),
        [x, y] as const,
      );
      await settle();
      const file = path.join(out, `hub-close-${biome}.png`);
      await page.screenshot({ path: file });
      console.log("wrote", file);
    }
  }
  if (want.includes("blight")) {
    // Blight Hearts at World, Region and Close (ADR-0079); Close once per heart.
    const at: [string, number, number, number][] = [
      ["world", 0, 0, 0],
      ["region", heartTiles[0]?.[0] ?? 0, heartTiles[0]?.[1] ?? 0, 16],
      ...heartTiles.map(
        ([x, y], i) => [`close-${i + 1}`, x, y - 0.4, 80] as [string, number, number, number],
      ),
    ];
    for (const [name, x, y, z] of at) {
      await page.evaluate(
        ([x, y, z]) =>
          z
            ? (window as unknown as ShotWindow).wildwebMap.flyTo(x, y, z)
            : (window as unknown as ShotWindow).wildwebMap.reset(),
        [x, y, z] as const,
      );
      await settle();
      const file = path.join(out, `hub-blight-${name}.png`);
      await page.screenshot({ path: file });
      console.log("wrote", file);
    }
  }
  if (want.includes("team")) {
    await page.click("[data-tab='team']");
    await page.waitForSelector("[data-roster] .roster-card");
    await page.waitForTimeout(800); // genome sprites compose asynchronously
    const file = path.join(out, "hub-team.png");
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file);
  }
  if (want.includes("dex-empty")) {
    // A local build has no server, so the Dex shows its signed-out state.
    await page.click("[data-tab='dex']");
    await page.waitForSelector("[data-dex-empty]");
    await page.waitForTimeout(400);
    const file = path.join(out, "hub-dex-signed-out.png");
    await page.screenshot({ path: file });
    console.log("wrote", file);
  }
  await ctx.close();
}

async function panelShots(): Promise<void> {
  const { ctx, id } = await launch({}, 2); // panel shots at 2x (800x1440)
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 400, height: 720 });
  watch(page);
  await page.goto(`chrome-extension://${id}/sidepanel.html`);
  // O8 hello card, inline over the signed-out panel; Start leads to sign-in.
  await page.waitForSelector("[data-hello]", { timeout: 15_000 });
  await page.locator("[data-action='hello-start']").click();
  await page.waitForSelector("[data-state='signed-out'] [data-signin='google']");
  await page.waitForTimeout(500);
  const file = path.join(out, "panel-after-hello.png");
  await page.screenshot({ path: file });
  console.log("wrote", file);
  await ctx.close();
}

if (
  views.some((v) => ["world", "region", "den", "close", "team", "dex-empty", "blight"].includes(v))
) {
  await hubShots(views);
}
if (views.includes("panel")) {
  await panelShots();
}
// Signed-in builds: a second build whose API and auth URLs point at reserved
// .invalid hosts that Playwright answers from demo-api.ts.
let demoBuilt = false;
// Panel width for the tabs view (default 360, the real side panel; set
// SHOTS_PANEL_WIDTH=400 for the 400px set).
const PANEL_WIDTH = Number(process.env.SHOTS_PANEL_WIDTH ?? 360) || 360;
// Grows the viewport to the page so the fixed tab bar sits at the real bottom
// of a full-length screenshot instead of floating over the middle.
async function fitToContent(page: Page): Promise<void> {
  await page.setViewportSize({ width: PANEL_WIDTH, height: 760 });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: PANEL_WIDTH, height: Math.max(760, height) });
  await page.waitForTimeout(200);
}
// Checks the tab bar is pinned to the bottom of a 360x760 panel on a long tab
// and that the last card scrolls clear of it, then saves that viewport.
async function barCheck(page: Page, file: string): Promise<void> {
  await page.setViewportSize({ width: PANEL_WIDTH, height: 760 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  const m = await page.evaluate(() => {
    const bar = document.querySelector("[data-tab-bar]")?.getBoundingClientRect();
    const cards = [...document.querySelectorAll("main > *:not([data-tab-bar])")];
    const last = cards.at(-1)?.getBoundingClientRect();
    return {
      position: getComputedStyle(document.querySelector("[data-tab-bar]") as Element).position,
      barTop: bar?.top ?? 0,
      barBottom: bar?.bottom ?? 0,
      lastBottom: last?.bottom ?? 0,
      innerHeight,
    };
  });
  const ok =
    m.position === "fixed" &&
    Math.abs(m.barBottom - m.innerHeight) < 1 &&
    m.lastBottom <= m.barTop + 1;
  console.log(ok ? "bar ok" : "BAR BROKEN", path.basename(file), JSON.stringify(m));
  if (!ok) errors.push(`tab bar: ${JSON.stringify(m)}`);
  await page.screenshot({ path: file });
  console.log("wrote", file);
}
function buildDemo(): void {
  if (demoBuilt) return;
  const build = spawnSync("pnpm", ["exec", "vite", "build", "--outDir", demoPath], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_API_URL: DEMO_API_URL,
      VITE_SUPABASE_URL: DEMO_SUPABASE_URL,
      VITE_SUPABASE_ANON_KEY: "demo-anon-key",
      VITE_TURNSTILE_SITE_KEY: "demo-turnstile-key",
    },
  });
  if (build.status !== 0) throw new Error("demo build failed");
  demoBuilt = true;
}

async function routeDemoApi(
  ctx: BrowserContext,
  options: { empty?: boolean; actions?: boolean; branchLooks?: boolean; firstRun?: boolean } = {},
): Promise<void> {
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
  await ctx.route(`${DEMO_API_URL}/**`, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    let body: unknown;
    try {
      body = req.postDataJSON();
    } catch {
      body = undefined;
    }
    const res = demoResponse(req.method(), req.url(), Date.now(), { ...options, body });
    return route.fulfill({
      status: res.status,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify(res.body),
    });
  });
  await ctx.route(`${DEMO_SUPABASE_URL}/**`, (route) => route.abort());
}

/**
 * The den card's animated battle replay (ADR-0069), signed in against the demo
 * API: mid-fight and after Skip at Hub size, at 360px DPR1 and 400px DPR2,
 * and the reduced-motion static card. Full viewport plus a card clip each.
 */
async function battleShotSet(
  label: string,
  viewport: { width: number; height: number },
  dpr: number,
  reducedMotion = false,
  favourOnly = false,
  // Task #124: picker + replay open together, card measured inside the
  // viewport. `fresh` is a signed-out profile with no fog or roster seeded.
  narrow?: { fresh: boolean },
): Promise<void> {
  const now = Date.now();
  const { ctx, id } = await launch(
    {
      "wildweb.denSnapshot": { fetchedAt: now, owners, tiers },
      ...(narrow?.fresh ? {} : { "wildweb.fog": fog }),
      "wildweb.welcome.v2": { version: 99, seenAt: now },
    },
    dpr,
    demoPath,
    narrow?.fresh
      ? {}
      : { "wildweb.auth.accessToken": "demo-token", "wildweb.auth.expiresAt": now + 86_400_000 },
  );
  // Narrow veteran scouts first (the demo Scout answer names the holding
  // tribe, which is what makes the den challengeable), so it needs actions.
  await routeDemoApi(ctx, narrow && !narrow.fresh ? { actions: true } : {});
  const page = await ctx.newPage();
  await page.setViewportSize(viewport);
  if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
  watch(page);
  await page.goto(`chrome-extension://${id}/hub.html`);
  await page.waitForSelector("[data-map-host][data-map-state='ready']", { timeout: 30_000 });
  await page.waitForSelector("[data-map-host][data-atlas-ready='1']", { timeout: 60_000 });
  // Narrow viewports: centre west of the den so its marker lands in the
  // clear strip left of the Hub chrome instead of off the left edge.
  const centreX = 131 - Math.max(0, 560 - viewport.width) / 80;
  await page.evaluate(
    (cx) => (window as unknown as ShotWindow).wildwebMap.flyTo(cx, 115.4, 80),
    centreX,
  );
  await page.waitForTimeout(700);
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>("[data-map-host]")?.dataset.chunksPending === "0" &&
      (window as unknown as ShotWindow).wildwebMap.stats().queue === 0,
    null,
    { timeout: 90_000, polling: 250 },
  );
  const targets = await page.evaluate(
    ({ vp, favour, challengeable }) => {
      const ms = (window as unknown as ShotWindow).wildwebMap
        .markersOnScreen()
        // A curated site's landmark (youtube.com here) or any den well inside
        // the map. The favour row needs a curated (actionable) den; the
        // narrow picker needs one the demo tribe (Mossborn) can challenge.
        .filter((m) => m.id.startsWith("lm:") || (!favour && m.id.startsWith("den:")))
        .filter((m) => !challengeable || challengeable.includes(m.id.slice(3)))
        .filter((m) => m.x > 40 && m.x < vp.width - 100 && m.y > 160 && m.y < vp.height - 320);
      ms.sort(
        (a, b) =>
          Math.hypot(a.x - vp.width / 2, a.y - vp.height / 2) -
          Math.hypot(b.x - vp.width / 2, b.y - vp.height / 2),
      );
      return ms.slice(0, 6);
    },
    {
      vp: viewport,
      favour: favourOnly || narrow !== undefined,
      challengeable:
        narrow && !narrow.fresh
          ? Object.entries(owners)
              .filter(([, tribe]) => tribe !== "mossborn")
              .map(([site]) => site)
          : null,
    },
  );
  const box = await page.locator("[data-map-host] canvas").first().boundingBox();
  // At narrow widths the first marker can sit under the Hub chrome; try the
  // nearest few until a den card with a Last battle button opens.
  for (const target of targets) {
    if (!box) break;
    let opened = false;
    for (const dy of [-20, 0]) {
      await page.mouse.click(box.x + target.x, box.y + target.y + dy);
      opened = await page
        .waitForSelector("[data-card-action='last-battle']", { timeout: 2_000 })
        .then(() => true)
        .catch(() => false);
      if (opened) break;
    }
    if (opened) break;
  }
  await page.waitForTimeout(300);
  if (narrow?.fresh) {
    // Fresh signed-out profile: the card explains itself and stays put.
    await page.waitForSelector("[data-signin-note]", { timeout: 15_000 });
    await page.waitForTimeout(300);
  } else if (narrow) {
    // Task #124 pass bar: formation picker and battle replay open together
    // inside the one card, at its tallest. Scout first: its answer names
    // the holding tribe, and the strength/guard rows make the card taller.
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>("[data-card-action='scout']")?.disabled,
      null,
      { timeout: 15_000 },
    );
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-card-action='scout']")?.click(),
    );
    await page.waitForFunction(
      () => document.querySelector("[data-den-card]")?.textContent?.includes("Den strength"),
      null,
      { timeout: 15_000 },
    );
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>("[data-card-action='challenge']")?.disabled,
      null,
      { timeout: 15_000 },
    );
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-card-action='challenge']")?.click(),
    );
    try {
      await page.waitForSelector(".den-card .picker li", { timeout: 15_000 });
    } catch (error) {
      const state = await page.evaluate(() => ({
        card: document.querySelector("[data-den-card]")?.outerHTML.slice(0, 1200),
        buttons: [...document.querySelectorAll("[data-card-action]")].map((b) => [
          b.getAttribute("data-card-action"),
          (b as HTMLButtonElement).disabled,
          b.textContent,
        ]),
      }));
      console.log("narrow picker debug", label, JSON.stringify(state));
      await page.screenshot({ path: path.join(out, `hub-den-narrow-${label}-debug.png`) });
      throw error;
    }
    await page.waitForFunction(
      () =>
        !document.querySelector<HTMLButtonElement>("[data-card-action='last-battle']")?.disabled,
      null,
      { timeout: 15_000 },
    );
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-card-action='last-battle']")?.click(),
    );
  } else if (favourOnly) {
    // Village favour line on the den card (task #30): the row loads from the
    // demo /village/favour once the card opens.
    await page.waitForSelector("[data-village-favour]", { timeout: 15_000 });
    await page.waitForTimeout(300);
  } else {
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-card-action='last-battle']")?.click(),
    );
  }
  // On a build without the replay (before shots from main) the card shows the
  // text log instead; either way the shown battle is what gets captured.
  try {
    if (!favourOnly && !narrow?.fresh)
      await page.waitForSelector("[data-last-battle='shown']", { timeout: 15_000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      card: document.querySelector("[data-den-card]")?.outerHTML.slice(0, 600),
      lastBattle: document.querySelector("[data-last-battle]")?.getAttribute("data-last-battle"),
      buttons: [...document.querySelectorAll("[data-card-action]")].map((b) => [
        b.getAttribute("data-card-action"),
        (b as HTMLButtonElement).disabled,
      ]),
    }));
    console.log("battle shot debug", label, JSON.stringify(state));
    await page.screenshot({ path: path.join(out, `hub-den-battle-${label}-debug.png`) });
    throw error;
  }
  const card = page.locator("[data-den-card]");
  const shoot = async (suffix: string) => {
    const stem = narrow
      ? `hub-den-narrow-${label}`
      : favourOnly
        ? `hub-den-favour-${label}`
        : `hub-den-battle-${label}-${suffix}`;
    const full = path.join(out, `${stem}.png`);
    await page.screenshot({ path: full });
    console.log("wrote", full);
    const clip = await card.boundingBox();
    if (clip) {
      const clipped = path.join(out, `${stem}-card.png`);
      // The card follows the map, so it is never "stable": clip the page instead.
      await page.screenshot({ path: clipped, clip });
      console.log("wrote", clipped);
    }
  };
  if (narrow) {
    if (!narrow.fresh) {
      await page.evaluate(() =>
        document.querySelector<HTMLButtonElement>("[data-replay-action='skip']")?.click(),
      );
    }
    await page.waitForTimeout(300);
    // The card must sit fully inside the viewport (12px map margin), sheet
    // below 560px, and scroll internally when its content is taller.
    const m = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-den-card]");
      const r = el?.getBoundingClientRect();
      return {
        x: r?.x ?? -1,
        y: r?.y ?? -1,
        width: r?.width ?? 0,
        height: r?.height ?? 0,
        sheet: el?.dataset.cardSheet ?? null,
        scrollHeight: el?.scrollHeight ?? 0,
        clientHeight: el?.clientHeight ?? 0,
        overflowY: el ? getComputedStyle(el).overflowY : "",
        innerWidth,
        innerHeight,
      };
    });
    const inside =
      m.x >= 11 &&
      m.y >= 0 &&
      m.x + m.width <= m.innerWidth - 11 &&
      m.y + m.height <= m.innerHeight - 11 &&
      m.sheet === String(viewport.width < 560) &&
      (m.scrollHeight <= m.clientHeight + 1 || m.overflowY === "auto");
    console.log(inside ? "narrow ok" : "NARROW BROKEN", label, JSON.stringify(m));
    if (!inside) errors.push(`den card narrow ${label}: ${JSON.stringify(m)}`);
    await shoot("narrow");
  } else if (favourOnly) {
    await shoot("favour");
  } else if (reducedMotion) {
    await page.waitForTimeout(600);
    await shoot("static");
  } else {
    await page.waitForTimeout(1500);
    await shoot("mid");
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>("[data-replay-action='skip']")?.click(),
    );
    await page.waitForTimeout(200);
    await shoot("final");
  }
  await ctx.close();
}

async function battleShots(): Promise<void> {
  buildDemo();
  await battleShotSet("hub1366", { width: 1366, height: 768 }, 1);
  await battleShotSet("360", { width: 360, height: 760 }, 1);
  await battleShotSet("400", { width: 400, height: 760 }, 2);
  await battleShotSet("reduced400", { width: 400, height: 760 }, 2, true);
}

/** Village favour line on the den card (task #30), same sizes as battle. */
async function favourShots(): Promise<void> {
  buildDemo();
  await battleShotSet("hub1366", { width: 1366, height: 768 }, 1, false, true);
  await battleShotSet("360", { width: 360, height: 760 }, 1, false, true);
  await battleShotSet("400", { width: 400, height: 760 }, 2, false, true);
}

/**
 * Den card at narrow widths (task #124): veteran profile with the formation
 * picker and battle replay open together at Hub 1366, 560 (clamped beside
 * the den), 360 DPR1 and 400 DPR2 (bottom sheet), plus a fresh signed-out
 * profile at Hub 1366, 360 and 400. Each set asserts the card is fully
 * inside the viewport and scrolls internally when tall.
 */
async function narrowShots(): Promise<void> {
  buildDemo();
  await battleShotSet("hub1366", { width: 1366, height: 768 }, 1, false, false, { fresh: false });
  await battleShotSet("560", { width: 560, height: 760 }, 1, false, false, { fresh: false });
  await battleShotSet("360", { width: 360, height: 760 }, 1, false, false, { fresh: false });
  await battleShotSet("400", { width: 400, height: 760 }, 2, false, false, { fresh: false });
  await battleShotSet("fresh-hub1366", { width: 1366, height: 768 }, 1, false, false, {
    fresh: true,
  });
  await battleShotSet("fresh-360", { width: 360, height: 760 }, 1, false, false, { fresh: true });
  await battleShotSet("fresh-400", { width: 400, height: 760 }, 2, false, false, { fresh: true });
}

// Signed-in panel: a second build whose API and auth URLs point at reserved
// .invalid hosts that Playwright answers from demo-api.ts.
async function homeShots(want: View[], empty = false, dpr = 2): Promise<void> {
  resetDemoEvolved();
  buildDemo();
  const now = Date.now();
  const { ctx, id } = await launch(
    { "wildweb.welcome.v2": { version: 99, seenAt: now } },
    dpr,
    demoPath,
    { "wildweb.auth.accessToken": "demo-token", "wildweb.auth.expiresAt": now + 86_400_000 },
  );
  await routeDemoApi(ctx, {
    empty,
    actions: (want.includes("tabs") || want.includes("evolve")) && !empty,
    branchLooks: want.includes("evolve") && !empty,
  });
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 400, height: 720 });
  watch(page);
  if (want.includes("tabs")) {
    // The panel reads the active tab; in a screenshot the panel page is that
    // tab, so stand in a real site for it (read on the device, never sent).
    await page.addInitScript(() => {
      const tabs = chrome.tabs as unknown as { query: (q: unknown) => Promise<unknown> };
      const original = tabs.query.bind(chrome.tabs);
      const fake = async (q: unknown) =>
        q && typeof q === "object" && "active" in q
          ? [{ id: 987654, url: "https://github.com/", title: "GitHub", active: true }]
          : original(q);
      try {
        Object.defineProperty(chrome.tabs, "query", { value: fake, configurable: true });
      } catch {
        tabs.query = fake;
      }
    });
    await page.setViewportSize({ width: PANEL_WIDTH, height: 760 });
  }
  await page.goto(`chrome-extension://${id}/sidepanel.html`);
  if (want.includes("tabs")) {
    const suffix = `${empty ? "empty" : "full"}${dpr === 1 ? "" : `@${dpr}x`}`;
    await page.waitForSelector("[data-tab-bar]", { timeout: 15_000 });
    await page.waitForTimeout(800);
    for (const tab of ["here", "team", "quests", "tribe"]) {
      await page.locator(`[data-tab-bar] [data-tab='${tab}']`).click();
      await page.waitForTimeout(500);
      if (tab === "here" && !empty) {
        // O7: the single Guard button opens the creature picker (before
        // scouting, while this den's holder is still unknown to the panel).
        await page.locator("[data-action='guard-open']").click();
        await page.waitForSelector("[data-guard-picker] [data-guard-creature]");
        await fitToContent(page);
        const guardFile = path.join(out, `panel-guard-picker-${suffix}.png`);
        await page.screenshot({ path: guardFile });
        console.log("wrote", guardFile);
        await page.locator("[data-action='guard-cancel']").click();
        await page.waitForSelector("[data-action='guard-open']");
        // Populated Here: scout (den yield line) and forage (visible feedback).
        await page.locator("[data-action='scout']").click();
        await page.waitForSelector("[data-den-yield]:not([data-den-yield='unknown'])");
        await page.locator("[data-action='forage']").click();
        await page.waitForSelector("[data-forage-text='done']");
      }
      if (tab === "team" && !empty) {
        // O7: Battle prep fold open (presets first), then Advanced under it.
        await page.locator("[data-battle-prep] > summary").first().click();
        await page.waitForSelector("[data-action='orders-preset']");
        await fitToContent(page);
        const prepFile = path.join(out, `panel-team-battle-prep-${suffix}.png`);
        await page.screenshot({ path: prepFile });
        console.log("wrote", prepFile);
        await page.locator("[data-orders-advanced] > summary").first().click();
        await page.waitForSelector("[data-orders-input]");
        await fitToContent(page);
        const advFile = path.join(out, `panel-team-orders-advanced-${suffix}.png`);
        await page.screenshot({ path: advFile });
        console.log("wrote", advFile);
        await page.locator("[data-battle-prep] > summary").first().click();
      }
      if (tab !== "here") {
        await barCheck(page, path.join(out, `panel-tab-${tab}-${suffix}-scrolled.png`));
      }
      await fitToContent(page);
      const file = path.join(out, `panel-tab-${tab}-${suffix}.png`);
      await page.screenshot({ path: file });
      console.log("wrote", file);
    }
    if (!empty) {
      await page.locator("[data-action='open-trader']").first().click();
      await page.waitForTimeout(500);
      await fitToContent(page);
      const file = path.join(out, `panel-tab-trader${dpr === 1 ? "" : `@${dpr}x`}.png`);
      await page.screenshot({ path: file });
      console.log("wrote", file);
    }
    await ctx.close();
    return;
  }
  await page.waitForSelector("[data-tab-bar]", { timeout: 15_000 });
  await page.waitForTimeout(600);
  if (want.includes("home")) {
    const file = path.join(out, "panel-home.png");
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file);
  }
  if (want.includes("trader")) {
    await page.locator("[data-action='open-trader']").first().click();
    const card = page.locator("[data-trader]");
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const file = path.join(out, "panel-trader.png");
    await card.screenshot({ path: file });
    console.log("wrote", file);
  }
  if (want.includes("breed")) {
    await page
      .locator("[data-action='trader-back']")
      .click()
      .catch(() => undefined);
    await page.locator("[data-tab-bar] [data-tab='team']").click();
    await page.locator("[data-action='breed-open']").click();
    for (const c of ["c-starter", "c-ibex"]) {
      await page.locator(`[data-breed-creature='${c}'] input`).check();
    }
    await page.waitForTimeout(300);
    const card = page.locator("[data-breeding]");
    await card.scrollIntoViewIfNeeded();
    const file = path.join(out, "panel-breed.png");
    await card.screenshot({ path: file });
    console.log("wrote", file);
  }
  if (want.includes("evolve")) {
    // Evolution (task #33): the demo ibex is ready down its item path. Walk
    // the real flow — prompt, branch picker, one-way confirm, reveal — and
    // shoot each state; the Hub Team card first, at 1366x768.
    const suffix = dpr === 1 ? "-360" : "-400@2x";
    await page.setViewportSize(
      dpr === 1 ? { width: 360, height: 760 } : { width: 400, height: 760 },
    );
    await page.locator("[data-tab-bar] [data-tab='team']").click();
    await page.locator("[data-creature-toggle='c-ibex']").click();
    const card = page.locator("[data-creature='c-ibex'] [data-evolution]");
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    // The card is taller than the panel viewport and the tab bar is fixed:
    // grow the viewport to the page height so the whole card is in frame.
    const width = dpr === 1 ? 360 : 400;
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height: Math.max(760, height) });
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    let file = path.join(out, `panel-evolve-picker${suffix}.png`);
    await card.screenshot({ path: file });
    console.log("wrote", file);
    if (dpr === 1) {
      const hub = await ctx.newPage();
      await hub.setViewportSize({ width: 1366, height: 768 });
      watch(hub);
      await hub.goto(`chrome-extension://${id}/hub.html#team`);
      await hub.waitForSelector("[data-team-host] [data-evolution]", { timeout: 15_000 });
      await hub.waitForTimeout(800);
      file = path.join(out, "hub-evolve-team-1366.png");
      await hub.screenshot({ path: file });
      console.log("wrote", file);
      await hub.close();
    }
    await page
      .locator("[data-creature='c-ibex'] [data-action='evolve-pick'][data-branch^='item:']")
      .click();
    const confirm = page.locator("[data-creature='c-ibex'] [data-evolution-confirm]");
    await confirm.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    file = path.join(out, `panel-evolve-confirm${suffix}.png`);
    await card.screenshot({ path: file });
    console.log("wrote", file);
    await page.setViewportSize(
      dpr === 1 ? { width: 360, height: 760 } : { width: 400, height: 760 },
    );
    await page.locator("[data-action='evolve-confirm']").click();
    await page.waitForSelector("[data-evolution-reveal]", { timeout: 15_000 });
    // Mid-transition: the old form fading as the evolved form lands.
    await page.waitForTimeout(820);
    file = path.join(out, `panel-evolve-reveal-mid${suffix}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
    await page.waitForTimeout(1000);
    file = path.join(out, `panel-evolve-reveal${suffix}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
    await page.locator("[data-action='evolve-continue']").click();
    await page.waitForSelector("[data-creature='c-ibex'] [data-evolution='evolved']", {
      timeout: 15_000,
    });
    // All four branch looks in the roster: the item path just walked plus the
    // demo's weather/phase/biome copies, each bigger with its rim and mark.
    // Collapse the open details first so the roster itself is the shot.
    const expanded = page.locator("[data-creature-toggle][aria-expanded='true']");
    while ((await expanded.count()) > 0) {
      await expanded.first().click();
      await page.waitForTimeout(150);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    const listHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height: Math.max(760, listHeight) });
    await page.waitForTimeout(400);
    file = path.join(out, `panel-evolve-branch-looks${suffix}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
    console.log("evolve flow ok", suffix);
  }
  if (want.includes("dex")) {
    // The Map's Dex tab against the demo /me/dex (4 caught, 5 seen of 50).
    const hub = await ctx.newPage();
    await hub.setViewportSize({ width: 1366, height: 768 });
    watch(hub);
    await hub.goto(`chrome-extension://${id}/hub.html#dex`);
    await hub.waitForSelector("[data-dex-grid] .dex-card", { timeout: 15_000 });
    await hub.waitForTimeout(1000); // genome sprites compose asynchronously
    let file = path.join(out, "hub-dex.png");
    if (dpr === 1) {
      await hub.screenshot({ path: file });
      console.log("wrote", file);
    }
    // Seen-not-caught detail: the short where-to-find hint leads (task #37).
    await hub.locator(".dex-card.is-seen .dex-card-btn").first().click();
    await hub.waitForSelector("[data-dex-detail] [data-dex-hint]");
    await hub.waitForTimeout(500);
    if (dpr === 1) {
      file = path.join(out, "hub-dex-detail-seen-hub1366.png");
      await hub.screenshot({ path: file });
      console.log("wrote", file);
    }
    // The same detail at panel widths: 360px in the DPR1 run, 400px in DPR2.
    const narrow = dpr === 2 ? 400 : 360;
    await hub.setViewportSize({ width: narrow, height: 760 });
    await hub.waitForTimeout(400);
    file = path.join(out, `hub-dex-detail-seen-${narrow}.png`);
    await hub.screenshot({ path: file });
    console.log("wrote", file);
    await hub.setViewportSize({ width: 1366, height: 768 });
    await hub.keyboard.press("Escape");
    await hub.locator("[data-dex-filters] [data-value='caught']").click();
    await hub.waitForTimeout(500);
    if (dpr === 1) {
      file = path.join(out, "hub-dex-filtered.png");
      await hub.screenshot({ path: file, fullPage: true });
      console.log("wrote", file);
    }
  }
  await ctx.close();
}

if (views.includes("home") || views.includes("breed") || views.includes("trader")) {
  await homeShots(views.filter((v) => v !== "tabs" && v !== "evolve" && v !== "dex"));
}
if (views.includes("dex")) {
  // Hub 1366x768 plus the seen detail at 360px DPR1 and 400px DPR2 (#37).
  await homeShots(["dex"], false, 1);
  await homeShots(["dex"], false, 2);
}
if (views.includes("evolve")) {
  // 360 px DPR 1 and 400 px DPR 2, the panel sizes the picker must fit.
  await homeShots(["evolve"], false, 1);
  await homeShots(["evolve"], false, 2);
}
if (views.includes("tabs")) {
  // 360 px at 1x (what the panel really is), the populated set again at 2x.
  await homeShots(["tabs"], false, 1);
  await homeShots(["tabs"], true, 1);
  await homeShots(["tabs"], false, 2);
}

/** The panel reads the active tab; stand in a real site for it (never sent). */
async function fakeGithubTab(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const tabs = chrome.tabs as unknown as { query: (q: unknown) => Promise<unknown> };
    const original = tabs.query.bind(chrome.tabs);
    const fake = async (q: unknown) =>
      q && typeof q === "object" && "active" in q
        ? [{ id: 987654, url: "https://github.com/", title: "GitHub", active: true }]
        : original(q);
    try {
      Object.defineProperty(chrome.tabs, "query", { value: fake, configurable: true });
    } catch {
      tabs.query = fake;
    }
  });
}

/**
 * First run end to end (O8): Hub welcome page at 1366, then the panel walk
 * at 360 DPR1 / 400 DPR2 — hello card, Start, sign-in, the automatic human
 * check (the harness answers the browser's identity popup with a token,
 * as the real Turnstile page does once the check passes — the popup is
 * browser UI Playwright cannot route), tribe cards with the bonus first,
 * three taps on the egg, the reveal with
 * the starter's speech, and home.
 */
async function welcomeShots(width: number, dpr: number): Promise<void> {
  buildDemo();
  const suffix = dpr === 1 ? "-360" : "-400@2x";
  const shoot = async (page: Page, name: string) => {
    await page.waitForTimeout(400);
    const file = path.join(out, `panel-welcome-${name}${suffix}.png`);
    await page.screenshot({ path: file });
    console.log("wrote", file);
  };
  // Signed out: the hello card and Start -> sign-in.
  {
    const { ctx, id } = await launch({}, dpr, demoPath);
    const page = await ctx.newPage();
    await page.setViewportSize({ width, height: 760 });
    watch(page);
    await fakeGithubTab(page);
    await page.goto(`chrome-extension://${id}/sidepanel.html`);
    await page.waitForSelector("[data-hello] [data-hello-line='caverns']", { timeout: 15_000 });
    await shoot(page, "hello");
    await page.locator("[data-action='hello-start']").click();
    await page.waitForSelector("[data-signin='google']:not([disabled])");
    await shoot(page, "signin");
    await ctx.close();
  }
  // Signed in mid-signup: the human check runs itself, no button.
  resetDemoFirstRun();
  const now = Date.now();
  // Hello already Start-ed in the signed-out walk above; seed it seen so
  // this context is the same player returning from OAuth.
  const { ctx, id } = await launch(
    { "wildweb.welcome.v2": { version: 2, seenAt: now } },
    dpr,
    demoPath,
    {
      "wildweb.auth.accessToken": "demo-token",
      "wildweb.auth.expiresAt": now + 86_400_000,
    },
  );
  await routeDemoApi(ctx, { firstRun: true });
  if (dpr === 1) {
    const hub = await ctx.newPage();
    await hub.setViewportSize({ width: 1366, height: 768 });
    watch(hub);
    await hub.goto(`chrome-extension://${id}/hub.html#welcome`);
    await hub.waitForSelector("[data-welcome] [data-welcome-site]", { timeout: 15_000 });
    await hub.waitForTimeout(600);
    const file = path.join(out, "hub-welcome-1366.png");
    await hub.screenshot({ path: file });
    console.log("wrote", file);
    await hub.close();
  }
  const page = await ctx.newPage();
  await page.setViewportSize({ width, height: 760 });
  watch(page);
  await fakeGithubTab(page);
  await page.addInitScript(() => {
    const identity = chrome.identity as unknown as {
      launchWebAuthFlow: (
        options: { url: string },
        callback: (redirectUrl?: string) => void,
      ) => void;
    };
    // Hold the first (automatic) check so both signup states can be shot:
    // "Checking you're human…" with no button, then the manual button after
    // it fails once. The manual retry answers with a token and walks on.
    let calls = 0;
    identity.launchWebAuthFlow = (options, callback) => {
      calls += 1;
      if (calls === 1) {
        (window as unknown as { __failTurnstile?: () => void }).__failTurnstile = () =>
          callback(undefined);
        return;
      }
      const redirect = new URL(options.url).searchParams.get("redirect_uri") ?? "";
      setTimeout(() => callback(`${redirect}?token=demo-turnstile`), 50);
    };
  });
  await page.goto(`chrome-extension://${id}/sidepanel.html`);
  await page.waitForSelector("[data-signup-auto='running']", { timeout: 20_000 });
  await shoot(page, "signup-checking");
  await page.evaluate(() =>
    (window as unknown as { __failTurnstile?: () => void }).__failTurnstile?.(),
  );
  await page.waitForSelector("[data-signup-auto='manual']", {
    timeout: 20_000,
  });
  await shoot(page, "signup-manual");
  await page.locator("[data-action='signup']").click();
  // Manual retry answers with a token and lands on tribe cards.
  await page.waitForSelector("[data-tribe-card='tidewalkers'] [data-tribe-bonus]", {
    timeout: 20_000,
  });
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height: Math.max(760, height) });
  await shoot(page, "tribe");
  await page.setViewportSize({ width, height: 760 });
  await page.locator("[data-tribe='tidewalkers']").click();
  await page.waitForSelector("[data-egg-stage='whole']");
  await shoot(page, "egg");
  await page.locator("[data-action='hatch']").click();
  await page.waitForSelector("[data-egg-stage='cracked']");
  await shoot(page, "egg-cracked");
  await page.locator("[data-action='hatch']").click();
  await page.waitForSelector("[data-egg-stage='splitting']");
  await page.locator("[data-action='hatch']").click();
  await page.waitForSelector("[data-state='reveal'] [data-starter-speech]", { timeout: 15_000 });
  await shoot(page, "reveal");
  await page.locator("[data-action='continue']").click();
  await page.waitForSelector("[data-tab-bar]", { timeout: 15_000 });
  await shoot(page, "home");
  console.log("welcome flow ok", suffix);
  await ctx.close();
}

if (views.includes("welcome")) {
  await welcomeShots(360, 1);
  await welcomeShots(400, 2);
}
if (views.includes("battle")) {
  await battleShots();
}
if (views.includes("favour")) {
  await favourShots();
}
if (views.includes("narrow")) {
  await narrowShots();
}
if (errors.length > 0) {
  console.log("page errors:", JSON.stringify(errors));
}
console.log("done:", out);
