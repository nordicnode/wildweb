// Playtest harness (ADR-0075): loads the BUILT extension into Chromium with a
// fresh Playwright persistent profile and plays it like a person would: side
// panel, "Open the hub", every way of zooming the Map (wheel, +/- buttons, the
// level rail, double-click, keyboard, minimap, search, "you are here"), every
// layer chip on and off at every level, panning into every world edge, window
// sizes from 1920x1080 down to 800x600, and the other Hub tabs. Every step saves
// a screenshot and the console errors, warnings, page errors and failed
// requests seen during it. Scripted pan/zoom runs are measured with
// requestAnimationFrame sampling, a long-task observer and CDP Performance
// metrics; zoom levels are timed to settle; the JS heap is compared across
// World->max->World cycles.
//
//   pnpm playtest                       # build, full run (fresh + veteran) -> /tmp/wildweb-playtest
//   pnpm playtest --quick               # ~2 min subset, usable as a local gate
//   pnpm playtest --out <dir> [--profile fresh|veteran] [--wait-load 6] [--trace]
//
// Two profiles: "fresh" (the plain build, empty storage, signed out, DPR 1) and
// "veteran" (a second build against the local demo API in shots/demo-api.ts,
// signed in, the whole map explored, 900 held dens and a 12-creature roster,
// DPR 2). Nothing reaches the network. Writes report.md, report.html,
// metrics.json and the PNGs to the out dir. Exits 1 when a page error or a
// failed check was seen (console noise alone does not fail it).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, type CDPSession, chromium, type Page } from "@playwright/test";
import { randomGenome } from "../../shared/src/creature-genome.ts";
import { DEMO_API_URL, DEMO_SUPABASE_URL, demoResponse } from "../shots/demo-api.ts";
import {
  frameStats,
  type HeapRecord,
  type PerfRun,
  type PlaytestResult,
  renderHtml,
  renderMarkdown,
  type SettleRecord,
  type StepRecord,
} from "./report.ts";

type MapApi = {
  reset(): void;
  flyTo(x: number, y: number, zoom?: number): void;
  stats(): Record<string, number>;
  camera(): { zoom: number; x0: number; y0: number; width: number; height: number };
  detail(): string;
  project(x: number, y: number): { x: number; y: number };
  markersOnScreen(): { id: string; x: number; y: number }[];
  markerInfo?(id: string): Record<string, unknown> | null;
  features: { places: { name: string; x: number; y: number }[] };
};
type PtWindow = Window & {
  wildwebMap: MapApi;
  __pt?: { frames: number[]; long: number[]; on: boolean };
};

// ---- arguments ----
const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(`--${name}`);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const quick = flag("quick");
const trace = flag("trace");
const cpu = flag("cpu");
const flickerOnly = flag("flicker-only");
const waitLoad = Number(opt("wait-load") ?? 0);
const onlyProfile = opt("profile");
const out = path.resolve(
  process.env.INIT_CWD ?? process.cwd(),
  opt("out") ?? "/tmp/wildweb-playtest",
);
mkdirSync(out, { recursive: true });

const root = fileURLToPath(new URL("..", import.meta.url));
const distPath = path.join(root, "dist");
const demoPath = path.join(root, "dist-demo");

const result: PlaytestResult = {
  startedAt: new Date().toISOString(),
  quick,
  steps: [],
  perf: [],
  settle: [],
  heap: [],
  notes: [
    "Headless Chromium on the harness machine: WebGL may run on SwiftShader (software), so frame times are a pessimistic floor, not a player's GPU.",
  ],
};

// ---- demo data (the veteran) ----
function veteranSeed(): Record<string, unknown> {
  const biomes = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"];
  const tribes = ["mossborn", "emberclaw", "tidewalkers"];
  const owners: Record<string, string> = {};
  const tiers: Record<string, number> = {};
  for (const [b, biome] of biomes.entries())
    for (let i = 0; i < 150; i++) {
      const h = createHash("sha256").update(`demo:${biome}:${i}`).digest("hex");
      const band = (Number.parseInt(h.slice(0, 2), 16) + i * 3) % 7;
      owners[`wilds:${biome}:${h}`] = tribes[(b + (band < 4 ? 0 : band < 6 ? 1 : 2)) % 3] ?? "";
      const t = Number.parseInt(h.slice(2, 4), 16) % 10;
      tiers[`wilds:${biome}:${h}`] = t < 3 ? 0 : t < 6 ? 1 : t < 9 ? 2 : 3;
    }
  Object.assign(owners, {
    "youtube.com": "emberclaw",
    "github.com": "tidewalkers",
    "wikipedia.org": "mossborn",
    "twitch.tv": "tidewalkers",
  });
  // Everything explored but one corner patch, so the fog edge is still tested.
  const cols = 64;
  const rows = 40;
  const bits = new Uint8Array(Math.ceil((cols * rows) / 8));
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      if (!(c > 54 && r < 8)) {
        const i = r * cols + c;
        bits[i >> 3] = (bits[i >> 3] ?? 0) | (1 << (i & 7));
      }
  const roster = Array.from({ length: 12 }, (_, i) => {
    const genome = randomGenome(`shots:${i}`);
    return {
      id: `pt-${i}`,
      speciesId: genome.body,
      status: "home",
      care: 40 + ((i * 7) % 60),
      stats: { vigor: 10 + (i % 5), bite: 8 + (i % 4), guard: 9 + (i % 3), wits: 7 + (i % 6) },
      genome,
    };
  });
  return {
    "wildweb.denSnapshot": { fetchedAt: Date.now(), owners, tiers },
    "wildweb.fog": { v: 2, cols, rows, cells: Buffer.from(bits).toString("base64") },
    "wildweb.onboarding": { version: 99, seenAt: Date.now() },
    "wildweb.roster": roster,
  };
}

function build(dir: string, env: Record<string, string>): void {
  const r = spawnSync("pnpm", ["exec", "vite", "build", "--outDir", dir], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error(`build into ${dir} failed`);
}

async function waitForQuietBox(): Promise<void> {
  if (!waitLoad) return;
  for (let i = 0; i < 120 && (loadavg()[0] ?? 0) >= waitLoad; i++) {
    if (i === 0) console.log(`load ${loadavg()[0]?.toFixed(2)} >= ${waitLoad}, waiting…`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---- one profile ----
interface Profile {
  name: "fresh" | "veteran";
  dir: string;
  dpr: number;
  seed: Record<string, unknown>;
  session: Record<string, unknown>;
  api: boolean;
}

async function play(p: Profile): Promise<void> {
  await waitForQuietBox();
  const ctx = await chromium.launchPersistentContext(
    mkdtempSync(path.join(tmpdir(), `ww-playtest-${p.name}-`)),
    {
      channel: "chromium",
      headless: true,
      deviceScaleFactor: p.dpr,
      viewport: { width: 1920, height: 1080 },
      args: [`--disable-extensions-except=${p.dir}`, `--load-extension=${p.dir}`],
    },
  );
  try {
    await playIn(ctx, p);
  } finally {
    await ctx.close();
  }
}

async function playIn(ctx: BrowserContext, p: Profile): Promise<void> {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20_000 });
  const extId = new URL(sw.url()).host;
  await sw.evaluate(
    async ([items, sessionItems]) => {
      await chrome.storage.local.set(items);
      await chrome.storage.session.set(sessionItems);
    },
    [p.seed, p.session] as const,
  );
  if (p.api) {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    };
    await ctx.route(`${DEMO_API_URL}/**`, (route) => {
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      const res = demoResponse(req.method(), req.url(), Date.now());
      return route.fulfill({
        status: res.status,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify(res.body),
      });
    });
    await ctx.route(`${DEMO_SUPABASE_URL}/**`, (route) => route.abort());
  }
  // A real web tab, so the panel and the "you are here" pin have a site (served locally).
  await ctx.route("https://www.youtube.com/**", (r) =>
    r.fulfill({ status: 200, contentType: "text/html", body: "<title>YouTube</title>" }),
  );
  const site = ctx.pages()[0] ?? (await ctx.newPage());
  await site.goto("https://www.youtube.com/watch?v=playtest");

  // ---- step recording ----
  let buf = fresh();
  function fresh() {
    return {
      errors: [] as string[],
      warnings: [] as string[],
      page: [] as string[],
      failed: [] as string[],
    };
  }
  // The demo API answers what it does not model (/world, /dens/snapshot) with a
  // 404 the client treats as "not available" by design: not a finding.
  const demo404 = (url: string) => p.api && url.startsWith(DEMO_API_URL);
  const watch = (page: Page) => {
    page.on("console", (m) => {
      if (m.type() === "error" && demo404(m.location().url) && m.text().includes("404")) return;
      if (m.type() === "error") buf.errors.push(m.text().slice(0, 300));
      else if (m.type() === "warning") buf.warnings.push(m.text().slice(0, 300));
    });
    page.on("pageerror", (e) => buf.page.push(e.message.slice(0, 300)));
    page.on("requestfailed", (r) => {
      const f = r.failure()?.errorText ?? "";
      // The demo build aborts its auth host on purpose.
      if (!r.url().startsWith(DEMO_SUPABASE_URL)) buf.failed.push(`${r.url()} ${f}`.slice(0, 300));
    });
    page.on("response", (r) => {
      if (r.status() === 404 && demo404(r.url())) return;
      if (r.status() >= 400) buf.failed.push(`${r.status()} ${r.url()}`.slice(0, 300));
    });
  };
  let n = 0;
  async function step(
    page: Page,
    id: string,
    label: string,
    act: () => Promise<unknown>,
    shot = true,
  ): Promise<void> {
    buf = fresh();
    const t = Date.now();
    let problem: string | undefined;
    try {
      await act();
    } catch (e) {
      problem = e instanceof Error ? e.message.split("\n")[0] : String(e);
    }
    const file = shot ? `${p.name}-${String(++n).padStart(3, "0")}-${id}.png` : null;
    if (file) await page.screenshot({ path: path.join(out, file) }).catch(() => undefined);
    const state = await mapState(page);
    if (!problem && Number(state.missing) > 0 && state.pending === "0")
      problem = `${state.missing} needed chunk(s) missing with 0 pending: dropped and never retried (blank map)`;
    const rec: StepRecord = {
      profile: p.name,
      id,
      label,
      shot: file,
      consoleErrors: buf.errors,
      consoleWarnings: buf.warnings,
      pageErrors: buf.page,
      failedRequests: buf.failed,
      state,
      ms: Date.now() - t,
      ...(problem ? { problem } : {}),
    };
    result.steps.push(rec);
    console.log(
      `[${p.name}] ${id} ${rec.ms}ms${problem ? ` PROBLEM ${problem}` : ""}${buf.page.length ? ` pageerrors=${buf.page.length}` : ""}`,
    );
  }

  // ---- side panel ----
  const panel = await ctx.newPage();
  watch(panel);
  await panel.setViewportSize({ width: 400, height: 720 });
  await step(panel, "panel-open", "Open the side panel page", async () => {
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
    await panel.waitForSelector(p.api ? "[data-tab-bar]" : "[data-onboarding], [data-open-hub]", {
      timeout: 20_000,
    });
    await panel.waitForTimeout(600);
  });
  if (!quick && p.name === "fresh") {
    for (let i = 0; i < 8; i++) {
      const next = panel.locator(
        "[data-onboarding-action='next'], [data-onboarding-action='done']",
      );
      if ((await next.count()) === 0) break;
      await step(panel, `panel-intro-${i + 1}`, "Side-panel intro: next", async () => {
        await next.first().click();
        await panel.waitForTimeout(300);
      });
    }
  } else {
    const done = panel.locator("[data-onboarding-action='done'], [data-onboarding-action='skip']");
    if (await done.count())
      await done
        .first()
        .click()
        .catch(() => undefined);
  }
  await step(panel, "panel-help", "Side panel: ? (how to play)", async () => {
    await panel.locator("[data-action='help']").first().click();
    await panel.waitForTimeout(400);
  });
  const close = panel.locator(
    "[data-onboarding-action='done'], [data-onboarding-action='skip'], [data-onboarding-action='close']",
  );
  for (let i = 0; i < 8 && (await panel.locator("[data-onboarding]").count()); i++) {
    const next = panel.locator(
      "[data-onboarding-action='next'], [data-onboarding-action='done'], [data-onboarding-action='skip']",
    );
    if ((await close.count()) > 0) await close.first().click();
    else if ((await next.count()) > 0) await next.first().click();
    else break;
    await panel.waitForTimeout(150);
  }
  await step(panel, "panel-settings", "Side panel: Settings", async () => {
    await panel.locator("[data-action='settings']").first().click();
    await panel.waitForTimeout(300);
  });
  await step(panel, "panel-settings-back", "Side panel: Settings -> Back", async () => {
    await panel.locator("[data-action='settings']").first().click();
    await panel.waitForTimeout(300);
  });
  if (p.api) {
    // Side-panel tabs (ADR-0082): visit each one like a player.
    for (const tab of ["here", "team", "quests", "tribe"]) {
      await step(panel, `panel-tab-${tab}`, `Side panel: ${tab} tab`, async () => {
        await panel.locator(`[data-tab-bar] [data-tab='${tab}']`).click();
        await panel.waitForSelector(`[data-tab-bar][data-tab-bar='${tab}']`, { timeout: 10_000 });
        await panel.waitForTimeout(300);
      });
    }
  }
  await step(panel, "panel-full", "Side panel, full page", async () => {
    await panel.screenshot({
      path: path.join(out, `${p.name}-panel-fullpage.png`),
      fullPage: true,
    });
  });

  // ---- Hub via the panel's button ----
  let hub!: Page;
  await step(
    panel,
    "open-hub",
    "Side panel: Open the Hub",
    async () => {
      const [page] = await Promise.all([
        ctx.waitForEvent("page", { timeout: 15_000 }),
        panel.locator("[data-open-hub]").first().click(),
      ]);
      hub = page;
    },
    false,
  );
  if (!hub) {
    hub = await ctx.newPage();
    await hub.goto(`chrome-extension://${extId}/hub.html`);
  }
  watch(hub);
  await hub.setViewportSize({ width: 1920, height: 1080 });
  const cdp = await ctx.newCDPSession(hub);
  await cdp.send("Performance.enable");
  await step(hub, "hub-load", "Hub opens on the Map (World)", async () => {
    await hub.waitForSelector("[data-map-host][data-map-state='ready']", { timeout: 60_000 });
    await hub.waitForSelector("[data-map-host][data-atlas-ready='1']", { timeout: 90_000 });
    await settle(hub, 90_000);
  });
  await installSampler(hub);
  // Software WebGL (SwiftShader, e.g. a 2-core sandbox) at DPR 2 can take
  // seconds per frame, and Playwright's actionability checks wait on frames:
  // give every wait more room there, so a slow box reads as slow numbers, not
  // as failed steps. A map that truly never settles still fails, with its state.
  const gl = await hub.evaluate(() => {
    const c = document.createElement("canvas").getContext("webgl");
    const ext = c?.getExtension("WEBGL_debug_renderer_info");
    return ext && c ? String(c.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown";
  });
  const software = /swiftshader|llvmpipe|software/i.test(gl);
  settleTimeout = software ? (p.dpr > 1 ? 150_000 : 90_000) : 45_000;
  const actionTimeout = software ? (p.dpr > 1 ? 120_000 : 60_000) : 30_000;
  hub.setDefaultTimeout(actionTimeout);
  result.notes.push(
    `${p.name}: WebGL renderer "${gl}"${software ? ` (software; waits raised: settle ${settleTimeout / 1000}s, actions ${actionTimeout / 1000}s)` : ""}.`,
  );

  const canvasBox = async () => {
    const b = await hub.locator("[data-map-host] canvas").first().boundingBox();
    if (!b) throw new Error("map canvas not found");
    return b;
  };
  const centre = async () => {
    const b = await canvasBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const levelRail = (lvl: string) => hub.locator(`[data-zoom-level='${lvl}']`);

  const spot = { x: 131, y: 115.4 };
  // ---- lair/landmark flicker while wheel-zooming (Mikey 2026-12-31) ----
  // The quick gate probes flicker on the veteran only (the fresh profile's
  // cold Close paint would dominate its two minutes).
  if (!quick || p.name === "veteran")
    await step(hub, "flicker", "Wheel-zoom Region<->Close on Canopy Throne, frames recorded", () =>
      flicker(hub, cdp, p.name),
    );
  if (flickerOnly) return;

  // ---- one wheel notch sticks (Mikey 2026-12-31: it zoomed, then sprang back) ----
  for (const [where, z] of [
    ["world", 0],
    ["below-region", 11.5],
    ["region", 16],
    ["below-close", 48],
    ["close", 80],
    ["deep", 120],
  ] as [string, number][]) {
    for (const [kind, delta, ctrl] of [
      ["notch-in", -100, false],
      ["notch-out", 100, false],
      ["trackpad-in", -12, false],
      ["pinch-out", 8, true],
    ] as [string, number, boolean][]) {
      if (quick && kind.startsWith("trackpad")) continue;
      await step(
        hub,
        `wheel-${kind}-${where}`,
        `One wheel event (deltaY ${delta}${ctrl ? ", ctrl/pinch" : ""}) at ${where}: zoom changes and stays for 1 s`,
        async () => {
          await hub.evaluate(
            ([x, y, zz]) => {
              const m = (window as unknown as PtWindow).wildwebMap;
              if (zz === 0) m.reset();
              else m.flyTo(x, y, zz);
            },
            [spot.x, spot.y, z] as const,
          );
          await settle(hub);
          const before = (await camera(hub)).zoom;
          const c = await centre();
          await hub.mouse.move(c.x, c.y);
          if (ctrl) await hub.keyboard.down("Control");
          await hub.mouse.wheel(0, delta);
          if (ctrl) await hub.keyboard.up("Control");
          // Let the eased zoom come to rest first: on a software-rendered box a
          // frame can take ~250 ms, so a fixed 600 ms read could land mid-ease
          // and report the last few tenths of a percent as a "snap-back".
          await hub.waitForTimeout(600);
          const a0 = (await camera(hub)).zoom;
          const a = await restingZoom(hub);
          // Still easing is fine; easing back toward where it started is not.
          if (Math.sign(a - a0) === Math.sign(delta) && Math.abs(a - a0) / a0 > 0.002)
            throw new Error(
              `zoom sprang back while settling: ${before.toFixed(2)} -> ${a0.toFixed(2)} -> ${a.toFixed(2)}`,
            );
          await hub.waitForTimeout(1000);
          const b = (await camera(hub)).zoom;
          const atMin = delta > 0 && where === "world";
          if (!atMin && Math.abs(a - before) / before < 0.004)
            throw new Error(`zoom did not change: ${before.toFixed(2)} -> ${a.toFixed(2)}`);
          if (!atMin && Math.sign(a - before) !== Math.sign(-delta))
            throw new Error(`zoom went the wrong way: ${before.toFixed(2)} -> ${a.toFixed(2)}`);
          if (Math.abs(b - a) / a > 0.002)
            throw new Error(
              `zoom moved after the notch: ${before.toFixed(2)} -> ${a.toFixed(2)} -> ${b.toFixed(2)} (snap-back)`,
            );
        },
        false,
      );
    }
  }

  // ---- settle times per level (cold for the fresh profile) ----
  const levels: [string, number][] = [
    ["world", 0],
    ["region", 16],
    ["close", 80],
    ["max", 160],
  ];
  for (const [level, zoom] of levels) {
    await step(hub, `settle-${level}`, `Time to settle at ${level} (flyTo)`, async () => {
      const before = await stats(hub);
      const t = Date.now();
      await hub.evaluate(
        ([x, y, z]) => {
          const m = (window as unknown as PtWindow).wildwebMap;
          if (z === 0) m.reset();
          else m.flyTo(x, y, z);
        },
        [spot.x, spot.y, zoom] as const,
      );
      const ok = await settle(hub, 90_000).then(
        () => true,
        () => false,
      );
      const after = await stats(hub);
      const rec: SettleRecord = {
        profile: p.name,
        level,
        zoom: Math.round((await camera(hub)).zoom * 100) / 100,
        settleMs: Date.now() - t,
        timedOut: !ok,
        chunksPainted: (after.chunksPainted ?? 0) - (before.chunksPainted ?? 0),
        cacheHits: (after.chunkCacheHits ?? 0) - (before.chunkCacheHits ?? 0),
        paintAvgMs: after.chunkPaintAvgMs ?? 0,
        paintMaxMs: after.chunkPaintMaxMs ?? 0,
      };
      result.settle.push(rec);
      if (!ok) throw new Error(`did not settle at ${level} in 90 s`);
    });
  }

  // ---- performance runs: pan and zoom at each level ----
  const perfLevels = quick ? levels.filter(([l]) => l !== "max") : levels;
  for (const [level, zoom] of perfLevels) {
    await hub.evaluate(
      ([x, y, z]) => {
        const m = (window as unknown as PtWindow).wildwebMap;
        if (z === 0) m.reset();
        else m.flyTo(x, y, z);
      },
      [spot.x, spot.y, zoom] as const,
    );
    await settle(hub, 90_000).catch(() => undefined);
    await measure(hub, cdp, p.name, level, "pan", async () => {
      const c = await centre();
      for (const [dx, dy] of [
        [-400, 0],
        [400, 0],
        [0, -300],
        [0, 300],
      ] as const) {
        await hub.mouse.move(c.x, c.y);
        await hub.mouse.down();
        await hub.mouse.move(c.x + dx, c.y + dy, { steps: quick ? 15 : 30 });
        await hub.mouse.up();
      }
    });
    await measure(hub, cdp, p.name, level, "zoom", async () => {
      const c = await centre();
      await hub.mouse.move(c.x, c.y);
      for (let i = 0; i < 6; i++) {
        await hub.mouse.wheel(0, -120);
        await hub.waitForTimeout(40);
      }
      for (let i = 0; i < 6; i++) {
        await hub.mouse.wheel(0, 120);
        await hub.waitForTimeout(40);
      }
    });
    await step(hub, `after-perf-${level}`, `After pan+zoom at ${level} (stale/blank chunks?)`, () =>
      settle(hub, 60_000),
    );
  }

  // ---- heap across zoom cycles ----
  {
    const gcHeap = async () => {
      await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
      const m = await metrics(cdp);
      return Math.round(((m.JSHeapUsedSize ?? 0) / 1048576) * 10) / 10;
    };
    await hub.evaluate(() => (window as unknown as PtWindow).wildwebMap.reset());
    await settle(hub, 60_000).catch(() => undefined);
    const beforeMb = await gcHeap();
    const cycles = 3;
    for (let i = 0; i < cycles; i++) {
      for (const z of [16, 80, 160]) {
        await hub.evaluate(
          ([x, y, z]) => (window as unknown as PtWindow).wildwebMap.flyTo(x, y, z),
          [spot.x + i * 20, spot.y - i * 15, z] as const,
        );
        await settle(hub, 60_000).catch(() => undefined);
      }
      await hub.evaluate(() => (window as unknown as PtWindow).wildwebMap.reset());
      await settle(hub, 60_000).catch(() => undefined);
    }
    const afterMb = await gcHeap();
    const rec: HeapRecord = { profile: p.name, beforeMb, afterMb, cycles };
    result.heap.push(rec);
  }

  if (trace) {
    await step(hub, "trace", "Chrome trace of a wheel zoom World->max->World", async () => {
      await recordTrace(cdp, path.join(out, `${p.name}-trace.json`), async () => {
        const c = await centre();
        await hub.mouse.move(c.x, c.y);
        for (let i = 0; i < 20; i++) {
          await hub.mouse.wheel(0, -150);
          await hub.waitForTimeout(30);
        }
        for (let i = 0; i < 20; i++) {
          await hub.mouse.wheel(0, 150);
          await hub.waitForTimeout(30);
        }
      });
    });
  }

  // ---- every way of zooming ----
  await step(hub, "reset", "Show the whole world (⤢)", async () => {
    await hub.locator("[data-zoom='reset']").click();
    await settle(hub);
  });
  const plusSteps = quick ? 3 : 8;
  for (let i = 0; i < plusSteps; i++)
    await step(hub, `plus-${i + 1}`, `+ button (${i + 1})`, async () => {
      await hub.locator("[data-zoom='in']").click();
      await settle(hub);
    });
  for (let i = 0; i < plusSteps; i++)
    await step(hub, `minus-${i + 1}`, `− button (${i + 1})`, async () => {
      await hub.locator("[data-zoom='out']").click();
      await settle(hub);
    });
  for (const lvl of ["region", "close", "world"])
    await step(hub, `rail-${lvl}`, `Level rail: ${lvl}`, async () => {
      await levelRail(lvl).click();
      await settle(hub);
    });
  await step(hub, "wheel-in", "Mouse wheel in x10 at the centre", async () => {
    const c = await centre();
    await hub.mouse.move(c.x, c.y);
    for (let i = 0; i < 10; i++) {
      await hub.mouse.wheel(0, -200);
      await hub.waitForTimeout(30);
    }
    await settle(hub);
  });
  await step(hub, "wheel-out", "Mouse wheel out x10", async () => {
    for (let i = 0; i < 10; i++) {
      await hub.mouse.wheel(0, 200);
      await hub.waitForTimeout(30);
    }
    await settle(hub);
  });
  await step(
    hub,
    "wheel-mid-lod",
    "Wheel stops between levels (zoom ~11: just under Region)",
    async () => {
      await hub.evaluate(() => (window as unknown as PtWindow).wildwebMap.flyTo(131, 115, 11));
      await settle(hub);
    },
  );
  await step(hub, "dblclick-1", "Double-click to zoom in", async () => {
    const c = await centre();
    await hub.mouse.dblclick(c.x + 100, c.y + 50);
    await settle(hub);
  });
  await step(hub, "dblclick-2", "Double-click again", async () => {
    const c = await centre();
    await hub.mouse.dblclick(c.x, c.y);
    await settle(hub);
  });
  await step(hub, "keys", "Keyboard: focus map, '-' twice, arrows", async () => {
    await hub.locator("[data-map-host] canvas").first().focus();
    await hub.keyboard.press("-");
    await hub.waitForTimeout(300);
    await hub.keyboard.press("-");
    await hub.waitForTimeout(300);
    for (const k of ["ArrowRight", "ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"])
      await hub.keyboard.press(k);
    await settle(hub);
  });
  await step(hub, "keys-plus", "Keyboard: '+' x3", async () => {
    for (let i = 0; i < 3; i++) {
      await hub.keyboard.press("+");
      await hub.waitForTimeout(300);
    }
    await settle(hub);
  });
  await step(hub, "minimap", "Minimap click (top-right of the world)", async () => {
    const mm = await hub.locator("[data-minimap-frame]").boundingBox();
    if (!mm) throw new Error("minimap not found");
    await hub.mouse.click(mm.x + mm.width * 0.82, mm.y + mm.height * 0.25);
    await settle(hub);
    const cam = await camera(hub);
    const cx = cam.x0 + cam.width / 2;
    const cy = cam.y0 + cam.height / 2;
    if (Math.abs(cx - 210) > 30 || Math.abs(cy - 40) > 30)
      throw new Error(`minimap click landed at ${cx.toFixed(0)},${cy.toFixed(0)}, wanted ~210,40`);
  });
  const searches = ["youtube"];
  const place = await hub
    .evaluate(() => (window as unknown as PtWindow).wildwebMap.features.places[3]?.name ?? "")
    .catch(() => "");
  if (place) searches.push(place);
  for (const q of searches)
    await step(
      hub,
      `search-${q.replace(/\W+/g, "-").toLowerCase()}`,
      `Search "${q}" + Enter`,
      async () => {
        await hub.locator("[data-zoom='reset']").click();
        await settle(hub);
        await hub.keyboard.press("Escape");
        await hub.locator("body").press("/");
        // The box keeps the last query; clear it like a player would.
        await hub.keyboard.press("ControlOrMeta+A");
        await hub.keyboard.press("Backspace");
        await hub.keyboard.type(q, { delay: 30 });
        await hub.waitForTimeout(500);
        await hub.screenshot({
          path: path.join(
            out,
            `${p.name}-search-results-${q.replace(/\W+/g, "-").toLowerCase()}.png`,
          ),
        });
        if (await hub.locator("[data-search-results]").isHidden())
          throw new Error("no search results shown");
        await hub.keyboard.press("Enter");
        await settle(hub);
      },
    );
  await step(hub, "here", "You are here (◎)", async () => {
    await hub.locator("[data-zoom='reset']").click();
    await settle(hub);
    await hub.locator("[data-zoom='here']").click();
    await settle(hub);
    const here = await hub.evaluate(() =>
      (window as unknown as PtWindow).wildwebMap.markersOnScreen().filter((m) => m.id === "here"),
    );
    if (
      (await hub.locator("[data-map-host]").getAttribute("data-here")) === "1" &&
      here.length === 0
    )
      throw new Error("the 'you are here' pin is not on screen after ◎");
  });

  // ---- chips at every level ----
  const chips = ["territory", "roads", "fog", "blight", "weather"];
  const chipLevels: [string, number][] = quick
    ? [
        ["world", 0],
        ["close", 80],
      ]
    : [
        ["world", 0],
        ["region", 16],
        ["close", 80],
        ["max", 160],
      ];
  for (const [level, zoom] of chipLevels) {
    await hub.evaluate(
      ([x, y, z]) => {
        const m = (window as unknown as PtWindow).wildwebMap;
        if (z === 0) m.reset();
        else m.flyTo(x, y, z);
      },
      [spot.x, spot.y, zoom] as const,
    );
    await settle(hub).catch(() => undefined);
    for (const chip of chips) {
      await step(hub, `chip-${level}-${chip}-off`, `${level}: ${chip} chip off`, async () => {
        await hub.locator(`[data-layer='${chip}']`).click();
        await settle(hub);
        const pressed = await hub.locator(`[data-layer='${chip}']`).getAttribute("aria-pressed");
        if (pressed !== "false") throw new Error(`chip ${chip} aria-pressed=${pressed} after off`);
      });
      await step(
        hub,
        `chip-${level}-${chip}-on`,
        `${level}: ${chip} chip back on`,
        async () => {
          await hub.locator(`[data-layer='${chip}']`).click();
          await settle(hub);
        },
        !quick,
      );
    }
  }

  // ---- panning into every edge ----
  for (const [level, zoom] of quick
    ? [["close", 80] as [string, number]]
    : [["region", 16] as [string, number], ["close", 80] as [string, number]]) {
    for (const [edge, wx, wy] of [
      ["nw", 0, 0],
      ["ne", 256, 0],
      ["se", 256, 160],
      ["sw", 0, 160],
    ] as const)
      await step(
        hub,
        `edge-${level}-${edge}`,
        `${level}: fly to the ${edge} corner, then drag further out`,
        async () => {
          await hub.evaluate(
            ([x, y, z]) => (window as unknown as PtWindow).wildwebMap.flyTo(x, y, z),
            [wx, wy, zoom] as const,
          );
          await settle(hub);
          const c = await centre();
          const dx = wx === 0 ? 500 : -500;
          const dy = wy === 0 ? 400 : -400;
          await hub.mouse.move(c.x, c.y);
          await hub.mouse.down();
          await hub.mouse.move(c.x + dx, c.y + dy, { steps: 10 });
          await hub.mouse.up();
          await settle(hub);
          const cam = await camera(hub);
          if (
            cam.x0 < -0.5 ||
            cam.y0 < -0.5 ||
            cam.x0 + cam.width > 256.5 ||
            cam.y0 + cam.height > 160.5
          )
            throw new Error(
              `panned past the world edge: x0=${cam.x0.toFixed(1)} y0=${cam.y0.toFixed(1)}`,
            );
        },
      );
  }

  // ---- den card ----
  await step(hub, "den-card-open", "Close view: click the den nearest the middle", async () => {
    await hub.evaluate(() => (window as unknown as PtWindow).wildwebMap.flyTo(131, 115.4, 80));
    await settle(hub);
    const b = await canvasBox();
    const target = await hub.evaluate(
      ([w, h]) => {
        const ms = (window as unknown as PtWindow).wildwebMap
          .markersOnScreen()
          .filter((m) => m.id.startsWith("den:") || m.id.startsWith("lm:"))
          .filter((m) => m.x > w * 0.15 && m.x < w * 0.8 && m.y > h * 0.2 && m.y < h * 0.8);
        ms.sort(
          (a, c) => Math.hypot(a.x - w / 2, a.y - h / 2) - Math.hypot(c.x - w / 2, c.y - h / 2),
        );
        return ms[0] ?? null;
      },
      [b.width, b.height] as const,
    );
    if (!target) throw new Error("no den marker near the middle of the Close view");
    await hub.mouse.click(b.x + target.x, b.y + target.y - 20);
    await hub.waitForTimeout(400);
    if (await hub.locator("[data-den-card]").isHidden()) throw new Error("den card did not open");
  });
  await step(hub, "den-card-pan", "Den card follows its den while panning", async () => {
    const c = await centre();
    await hub.mouse.move(c.x, c.y);
    await hub.mouse.down();
    await hub.mouse.move(c.x - 150, c.y - 80, { steps: 8 });
    await hub.mouse.up();
    await hub.waitForTimeout(300);
  });
  await step(hub, "den-card-close", "Den card: × closes it", async () => {
    const x = hub.locator("[data-den-card] button[aria-label='Close']");
    if (await x.count()) await x.first().click();
    await hub.waitForTimeout(300);
    if (await hub.locator("[data-den-card]").isVisible()) throw new Error("den card still open");
  });

  // ---- window sizes ----
  const sizes: [number, number][] = quick
    ? [
        [1280, 720],
        [800, 600],
      ]
    : [
        [1366, 768],
        [1280, 720],
        [800, 600],
        [1920, 1080],
      ];
  for (const [w, h] of sizes)
    for (const [level, zoom] of quick
      ? [["world", 0] as [string, number]]
      : [["world", 0] as [string, number], ["close", 80] as [string, number]])
      await step(hub, `size-${w}x${h}-${level}`, `Window ${w}x${h} at ${level}`, async () => {
        await hub.setViewportSize({ width: w, height: h });
        await hub.waitForTimeout(300);
        await hub.evaluate(
          ([x, y, z]) => {
            const m = (window as unknown as PtWindow).wildwebMap;
            if (z === 0) m.reset();
            else m.flyTo(x, y, z);
          },
          [spot.x, spot.y, zoom] as const,
        );
        await settle(hub);
        const off = await hub.evaluate(() => {
          const bad: string[] = [];
          for (const sel of [
            ".map-search",
            ".map-chips",
            ".map-controls",
            ".map-legend",
            ".map-minimap",
            ".hub-tabs",
          ]) {
            const n = document.querySelector(sel);
            if (!n) continue;
            const r = n.getBoundingClientRect();
            if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1)
              bad.push(
                `${sel} ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`,
              );
          }
          return bad;
        });
        if (off.length) throw new Error(`off-screen: ${off.join("; ")}`);
        const scaleH = await hub.evaluate(
          () => document.querySelector<HTMLElement>("[data-scale-text]")?.offsetHeight ?? 0,
        );
        if (scaleH > 22) throw new Error(`scale bar text wraps (${scaleH}px tall)`);
      });

  // ---- the other tabs ----
  for (const tab of ["creatures", "dex", "clan", "blight", "map"])
    await step(hub, `tab-${tab}`, `Hub tab: ${tab}`, async () => {
      await hub.locator(`[data-tab='${tab}']`).click();
      await hub.waitForTimeout(tab === "creatures" ? 900 : 400);
      if (tab === "map") await settle(hub);
    });
}

// ---- page helpers ----
/** How long settle() waits for the map to finish painting (raised on software WebGL). */
let settleTimeout = 45_000;
async function settle(page: Page, timeout = settleTimeout): Promise<void> {
  await page.waitForTimeout(250);
  await waitSettled(page, timeout).catch(async (e: unknown) => {
    // Say what it was still waiting on: a stuck chunk and a slow queue read alike otherwise.
    const s = await stats(page).catch(() => ({}) as Record<string, number>);
    const pending = await page
      .locator("[data-map-host]")
      .getAttribute("data-chunks-pending")
      .catch(() => "?");
    throw new Error(
      `map did not settle in ${timeout / 1000}s: chunksPending ${pending}, queue ${s.queue}, fading ${s.fading}, neededLoading ${s.neededLoading}, needed ${s.needed}, painted ${s.chunksPainted} (${e instanceof Error ? e.message.split("\n")[0] : e})`,
    );
  });
  await page.waitForTimeout(300); // the last frame of the fade and any wheel rest nudge
}

async function waitSettled(page: Page, timeout: number): Promise<void> {
  await page.waitForFunction(
    () => {
      const host = document.querySelector<HTMLElement>("[data-map-host]");
      const m = (window as unknown as PtWindow).wildwebMap;
      if (!host || !m) return false;
      if (host.closest("[hidden]")) return true;
      const st = m.stats();
      // ...and the level cross-fade has finished, so a screenshot shows the new level.
      return host.dataset.chunksPending === "0" && st.queue === 0 && !st.fading;
    },
    null,
    { timeout, polling: 200 },
  );
}

/** The zoom once it has held still (<0.05%) across two reads 250 ms apart, or after 4 s. */
async function restingZoom(page: Page): Promise<number> {
  let prev = (await camera(page)).zoom;
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(250);
    const z = (await camera(page)).zoom;
    if (Math.abs(z - prev) / prev < 0.0005) return z;
    prev = z;
  }
  return prev;
}

async function stats(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => (window as unknown as PtWindow).wildwebMap.stats());
}
async function camera(page: Page) {
  return page.evaluate(() => (window as unknown as PtWindow).wildwebMap.camera());
}
async function mapState(page: Page): Promise<Record<string, string | number | null>> {
  return page
    .evaluate(() => {
      const host = document.querySelector<HTMLElement>("[data-map-host]");
      const m = (window as unknown as PtWindow).wildwebMap;
      if (!host || !m) return {};
      const c = m.camera();
      return {
        lod: host.dataset.mapDetail ?? null,
        zoom: Math.round(c.zoom * 100) / 100,
        x0: Math.round(c.x0 * 10) / 10,
        y0: Math.round(c.y0 * 10) / 10,
        pending: host.dataset.chunksPending ?? null,
        chunks: host.dataset.chunks ?? null,
        labels: host.dataset.labels ?? null,
        markers: host.dataset.markers ?? null,
        missing: m.stats().neededMissing ?? 0,
      };
    })
    .catch(() => ({}));
}

async function installSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as PtWindow;
    const pt = { frames: [] as number[], long: [] as number[], on: false };
    w.__pt = pt;
    const tick = (t: number) => {
      if (pt.on) pt.frames.push(t);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((list) => {
        if (!pt.on) return;
        for (const e of list.getEntries()) pt.long.push(e.duration);
      }).observe({ type: "longtask", buffered: false });
    } catch {
      // longtask is Chromium-only; frame sampling still works.
    }
  });
}

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics: list } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  return Object.fromEntries(list.map((m) => [m.name, m.value]));
}

async function measure(
  page: Page,
  cdp: CDPSession,
  profile: string,
  level: string,
  kind: "pan" | "zoom",
  act: () => Promise<void>,
): Promise<void> {
  const m0 = await metrics(cdp);
  const s0 = await stats(page);
  if (cpu) await cdp.send("Profiler.enable").then(() => cdp.send("Profiler.start"));
  await page.evaluate(() => {
    const pt = (window as unknown as PtWindow).__pt;
    if (!pt) return;
    pt.frames = [];
    pt.long = [];
    pt.on = true;
  });
  await act();
  await page.waitForTimeout(400);
  const { frames, long } = await page.evaluate(() => {
    const pt = (window as unknown as PtWindow).__pt;
    if (!pt) return { frames: [] as number[], long: [] as number[] };
    pt.on = false;
    return { frames: pt.frames, long: pt.long };
  });
  const m1 = await metrics(cdp);
  const s1 = await stats(page);
  const f0 = s0.frames ?? 0;
  const f1 = s1.frames ?? 0;
  const mapFrames = f1 - f0;
  const renderAvgMs = mapFrames
    ? Math.round((((s1.frameAvgMs ?? 0) * f1 - (s0.frameAvgMs ?? 0) * f0) / mapFrames) * 10) / 10
    : 0;
  let hot: string[] | undefined;
  if (cpu) {
    const { profile: prof } = (await cdp.send("Profiler.stop")) as unknown as {
      profile: CpuProfile;
    };
    hot = hottest(prof, 8);
  }
  const d = (k: string) => Math.round(((m1[k] ?? 0) - (m0[k] ?? 0)) * 1000);
  const run: PerfRun = {
    profile,
    level,
    kind,
    frames: frameStats(frames),
    longTasks: long.length,
    longTaskMs: long.reduce((a, b) => a + b, 0),
    scriptMs: d("ScriptDuration"),
    taskMs: d("TaskDuration"),
    layoutMs: d("LayoutDuration"),
    mapFrames,
    renderAvgMs,
    ...(hot ? { hot } : {}),
  };
  result.perf.push(run);
  console.log(
    `[${profile}] perf ${level}/${kind}: p50 ${run.frames.p50} p95 ${run.frames.p95} max ${run.frames.max} long ${run.longTasks}`,
  );
}

interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples: number[];
  timeDeltas: number[];
}

/** Top functions by self time from a CDP CPU profile, as "name (file:line) ms". */
function hottest(prof: CpuProfile, top: number): string[] {
  const self = new Map<number, number>();
  prof.samples.forEach((id, i) => {
    self.set(id, (self.get(id) ?? 0) + (prof.timeDeltas[i] ?? 0));
  });
  const byFn = new Map<string, number>();
  for (const n of prof.nodes) {
    const us = self.get(n.id) ?? 0;
    if (!us) continue;
    const f = n.callFrame;
    const name = `${f.functionName || "(anon)"} (${f.url.split("/").pop() ?? ""}:${f.lineNumber + 1})`;
    byFn.set(name, (byFn.get(name) ?? 0) + us);
  }
  return [...byFn.entries()]
    .filter(([k]) => !k.startsWith("(idle)") && !k.startsWith("(program)"))
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([k, us]) => `${k} ${Math.round(us / 1000)}ms`);
}

/** Canopy Throne (youtube.com), a landmark keep: World/Region icon, grand lair up close. */
const FLICKER_LM = { x: 128.5, y: 114.5 };
async function flicker(page: Page, cdp: CDPSession, profile: string): Promise<void> {
  await page.evaluate(([x, y]) => (window as unknown as PtWindow).wildwebMap.flyTo(x, y, 30), [
    FLICKER_LM.x,
    FLICKER_LM.y,
  ] as const);
  await settle(page, 90_000);
  const box = await page.locator("[data-map-host] canvas").first().boundingBox();
  if (!box) throw new Error("no canvas");
  const at = await page.evaluate(
    ([x, y]) => (window as unknown as PtWindow).wildwebMap.project(x, y),
    [FLICKER_LM.x, FLICKER_LM.y] as const,
  );
  const sx = box.x + at.x;
  const sy = box.y + at.y;
  await page.mouse.move(sx, sy);
  const dir = path.join(out, `${profile}-flicker-frames`);
  mkdirSync(dir, { recursive: true });
  const frames: { t: number; data: string }[] = [];
  const onFrame = (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    frames.push({ t: f.metadata.timestamp ?? 0, data: f.data });
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => undefined);
  };
  cdp.on("Page.screencastFrame", onFrame);
  const s0 = await stats(page);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
  // In across the Region->Close threshold and on to deep Close, out again, then
  // small back-and-forth notches inside Close (where lairs used to blink).
  const lmLog: unknown[] = [];
  const probe = async (d: number) =>
    lmLog.push(
      await page.evaluate((delta) => {
        const m = (window as unknown as PtWindow).wildwebMap;
        const host = document.querySelector<HTMLElement>("[data-map-host]");
        return {
          delta,
          zoom: Math.round(m.camera().zoom * 10) / 10,
          lod: host?.dataset.mapDetail,
          keep: m.markerInfo?.("lm:youtube.com") ?? "n/a",
        };
      }, d),
    );
  for (const d of [-100, -100, -100, -100, -100, -100, -100, 100, 100, 100, 100, 100, 100, 100]) {
    await page.mouse.wheel(0, d);
    await page.waitForTimeout(90);
    await probe(d);
  }
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(400);
  for (const d of [-100, 100, -100, 100, -60, 60, -100, -100, 100]) {
    await page.mouse.wheel(0, d);
    await page.waitForTimeout(70);
    await probe(d);
  }
  await page.waitForTimeout(600);
  await probe(0);
  await cdp.send("Page.stopScreencast");
  cdp.off("Page.screencastFrame", onFrame);
  const s1 = await stats(page);
  frames.forEach((f, i) => {
    writeFileSync(
      path.join(dir, `${String(i).padStart(3, "0")}.jpg`),
      Buffer.from(f.data, "base64"),
    );
  });
  writeFileSync(
    path.join(dir, "probe.json"),
    JSON.stringify(
      {
        landmarkScreen: { x: at.x, y: at.y },
        dpr: await page.evaluate(() => devicePixelRatio),
        frames: frames.length,
        s0,
        s1,
      },
      null,
      2,
    ),
  );
  const blank = (s1.blankMarkerFrames ?? 0) - (s0.blankMarkerFrames ?? 0);
  const created = (s1.markersCreated ?? 0) - (s0.markersCreated ?? 0);
  const reused = (s1.markersReused ?? 0) - (s0.markersReused ?? 0);
  result.notes.push(
    `${profile} flicker probe: ${frames.length} screencast frames in ${dir}; ${blank} rendered frames showed a lair/keep with no art; markers reused ${reused}, created ${created}.`,
  );
  if (blank > 0) throw new Error(`${blank} frame(s) drew a lair or landmark with no art (blink)`);
}

async function recordTrace(cdp: CDPSession, file: string, act: () => Promise<void>): Promise<void> {
  const events: unknown[] = [];
  const onData = (e: { value: unknown[] }) => events.push(...e.value);
  cdp.on("Tracing.dataCollected", onData);
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline.frame,v8,blink",
    transferMode: "ReportEvents",
  });
  await act();
  const done = new Promise<void>((r) => cdp.once("Tracing.tracingComplete", () => r()));
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", onData);
  writeFileSync(file, JSON.stringify({ traceEvents: events }));
}

// ---- main ----
const profiles: Profile[] = [];
if (!onlyProfile || onlyProfile === "fresh") {
  build(distPath, {});
  profiles.push({ name: "fresh", dir: distPath, dpr: 1, seed: {}, session: {}, api: false });
}
if (!onlyProfile || onlyProfile === "veteran") {
  build(demoPath, {
    VITE_API_URL: DEMO_API_URL,
    VITE_SUPABASE_URL: DEMO_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: "demo-anon-key",
    VITE_TURNSTILE_SITE_KEY: "demo-turnstile-key",
  });
  const now = Date.now();
  profiles.push({
    name: "veteran",
    dir: demoPath,
    dpr: quick ? 1 : 2,
    seed: veteranSeed(),
    session: {
      "wildweb.auth.accessToken": "demo-token",
      "wildweb.auth.expiresAt": now + 86_400_000,
    },
    api: true,
  });
}
let crashed = false;
for (const p of profiles) {
  try {
    await play(p);
  } catch (e) {
    crashed = true;
    result.notes.push(`${p.name} run stopped: ${e instanceof Error ? e.message : String(e)}`);
    console.error(e);
  }
}
writeFileSync(path.join(out, "metrics.json"), JSON.stringify(result, null, 2));
writeFileSync(path.join(out, "report.md"), renderMarkdown(result));
writeFileSync(path.join(out, "report.html"), renderHtml(result));
const fatal = result.steps.filter((s) => s.pageErrors.length || s.problem).length;
console.log(
  `report: ${path.join(out, "report.html")} (${result.steps.length} steps, ${fatal} with page errors or failed checks)`,
);
process.exit(crashed || fatal ? 1 : 0);
