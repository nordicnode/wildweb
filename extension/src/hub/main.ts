import "./hub.css";
import {
  BIOMES,
  type BiomeId,
  BLIGHT,
  type CreatureSpeciesId,
  cellBiome,
  denPosition,
  featuredBonusPercent,
  LANDMARKS,
  phasesAt,
  pulseBlightGrid,
  type SiteInfo,
  siteKeyFor,
  TRIBE_IDS,
  TRIBES,
  type WorldPulse,
  worldHour,
} from "@wildweb/shared";
import { type BlightStatusResponse, createApiClient } from "../api";
import { BIOME_ART, pixelArt, TRIBE_ART } from "../art";
import { chromeLaunchWebAuthFlow, createAuthManager } from "../auth";
import {
  blightFogCells,
  cleanseMessage,
  contributionLine,
  coverageLine,
  heartMarkers,
  heartRows,
} from "../blight";
import { bustleBiomeValues } from "../bustle";
import { readExtensionConfig } from "../config";
import { withCost } from "../cost-pips";
import { friendlyError } from "../error-copy";
import { FOG_CELL_TILES, FOG_KEY, type FogState, isRevealed, readFog, withHerePatch } from "../fog";
import { IndexedDbTileCache } from "../map-tile-cache";
import { ROSTER_KEY, readRoster } from "../roster";
import { createAuthStore, createChromeKeyValueStore } from "../session";
import { featuredPanelModel, featuredRows } from "../site-of-the-day";
import { classifySiteOnDevice } from "../site-sorting";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { creatureTypeChips, renderTypeChips } from "../type-chips";
import { readVisitedPlaces, VISITED_PLACES_KEY } from "../visited-places";
import { cachedDenInfos, cachedDenKey, listCachedDenKeys, WILD_KEYS_KEY } from "../wild-keys";
import {
  continentSkies,
  currentPulse,
  eventBannerFor,
  loadWorldPulse,
  readStoredPulse,
  skyLegendLine,
  WORLD_PULSE_KEY,
} from "../world";
import { type MapDataSource, SnapshotDataSource, type VisitedPlace } from "./atlas/datasource";
import type { Box } from "./atlas/labels";
import { LEVEL_ZOOM, type LodName } from "./atlas/lod";
import { resolveTypedSite, type SearchResult, searchNames } from "./atlas/search";
import type { AtlasSelection, AtlasView, HerePin, LayerToggles, MapHover } from "./atlas-view";
import type { DexTab } from "./dex";
import { exploredPercent } from "./model";
import { TileDataSource } from "./tile-source";

// The full-page Hub (ADR-0028, ADR-0044). The Map tab is the painted atlas:
// World, Region and Close views with roads, names, search, a "you are here"
// pin and den cards. The page reads only on-device data: the cached den
// snapshot, the local fog of war and the player's open tabs (classified and
// hashed here, never sent). When the API is configured it may refresh the
// public den snapshot, which carries no browsing data (ADR-0021).

const TABS = ["map", "team", "dex", "blight"] as const;
type Tab = (typeof TABS)[number];

const store = createChromeKeyValueStore(chrome.storage.local);
const config = readExtensionConfig();

function query<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) {
    throw new Error(`Map is missing ${selector}`);
  }
  return node;
}

let activeTab: Tab = "map";
let mapStarted = false;
let lastPulse: WorldPulse | null = null;

function isTab(value: string): value is Tab {
  return (TABS as readonly string[]).includes(value);
}

function selectTab(tab: Tab): void {
  activeTab = tab;
  if (tab === "blight") {
    void renderBlightPanel();
  }
  if (tab === "dex") {
    void loadDex();
  }
  if (tab === "team") {
    void renderRoster();
  }
  for (const name of TABS) {
    const button = query(`[data-tab='${name}']`);
    button.setAttribute("aria-selected", String(name === tab));
    button.tabIndex = name === tab ? 0 : -1;
    query(`[data-panel='${name}']`).hidden = name !== tab;
  }
  // Picking a tab leaves the welcome page (O8) for good this visit; the
  // atlas starts then if the welcome page held it back.
  query("[data-welcome-host]").hidden = true;
  if (!mapStarted) {
    mapStarted = true;
    void startMap();
  }
  // Tabs are linkable (hub.html#dex); other hashes (#here, #welcome) are left alone.
  const hash = location.hash.slice(1);
  if (hash === "" || isTab(hash)) {
    history.replaceState(null, "", tab === "map" ? location.pathname : `#${tab}`);
  }
}

function setTabCount(tab: Tab, text: string): void {
  const slot = document.querySelector<HTMLElement>(`[data-tab-count='${tab}']`);
  if (slot) slot.textContent = text;
}

// The side panel (Chrome) or sidebar (Firefox) opens from a click here; the
// call runs before any await so the click still counts as the user's gesture.
let hubWindowId: number | undefined;
function openSidePanel(): Promise<string> {
  const fallback = "Click the Wildweb button in your browser toolbar to open the side panel.";
  const side = (
    chrome as unknown as { sidePanel?: { open?: (o: { windowId: number }) => Promise<void> } }
  ).sidePanel;
  const sidebar = (
    globalThis as unknown as { browser?: { sidebarAction?: { open?: () => Promise<void> } } }
  ).browser?.sidebarAction;
  try {
    if (side?.open && hubWindowId !== undefined) {
      return side
        .open({ windowId: hubWindowId })
        .then(() => "The side panel is open on the right.")
        .catch(() => fallback);
    }
    if (sidebar?.open) {
      return sidebar
        .open()
        .then(() => "The sidebar is open.")
        .catch(() => fallback);
    }
  } catch {
    // Fall through to the plain hint.
  }
  return Promise.resolve(fallback);
}

// Dex tab (O11, ADR-0083): GET /me/dex when signed in, at most once a minute.
// The Dex grid module is loaded the first time the tab opens so it stays out of
// the Hub's first paint (ADR-0440).
let dexTab: DexTab | null = null;
let dexLoadedAt = 0;
let dexLoading: Promise<void> | null = null;
let dexModule: Promise<typeof import("./dex")> | null = null;

function dexTabModule(): Promise<typeof import("./dex")> {
  dexModule ??= import("./dex");
  return dexModule;
}

async function createDexTabOnce(): Promise<DexTab> {
  if (dexTab) return dexTab;
  const { createDexTab } = await dexTabModule();
  dexTab ??= createDexTab(query("[data-dex-host]"), {
    openPanel: openSidePanel,
    retry: () => void loadDex(true),
    showOnTeam: (speciesId) => {
      teamHighlight = speciesId;
      selectTab("team");
    },
  });
  return dexTab;
}

function loadDex(force = false): Promise<void> {
  if (!force && dexTab?.model?.loaded && Date.now() - dexLoadedAt < 60_000)
    return Promise.resolve();
  dexLoading ??= (async () => {
    const tab = await createDexTabOnce();
    const { dexTabBadge } = await dexTabModule();
    const signedIn = config.apiUrl ? await auth.hasSession().catch(() => false) : false;
    if (!signedIn) {
      tab.show(null);
      setTabCount("dex", "");
      return;
    }
    if (!tab.model?.loaded) tab.loading();
    try {
      tab.show(await signedInApi.getDex());
      dexLoadedAt = Date.now();
      setTabCount("dex", dexTabBadge(tab.model));
    } catch (error) {
      tab.error(friendlyError(error).text);
    }
  })().finally(() => {
    dexLoading = null;
  });
  return dexLoading;
}

function renderLegend(shares: readonly number[] = [0, 0, 0]): void {
  const list = query("[data-legend-tribes]");
  list.replaceChildren(
    ...TRIBE_IDS.map((id, i) => {
      const item = document.createElement("li");
      item.dataset.legendTribe = id;
      const swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.background = TRIBES[id].colour;
      const name = document.createElement("span");
      name.className = "tn";
      name.textContent = TRIBES[id].name;
      const pct = document.createElement("span");
      pct.className = "pc";
      pct.textContent = `${shares[i] ?? 0}%`;
      item.append(pixelArt(TRIBE_ART[id], "tribe"), swatch, name, pct);
      return item;
    }),
  );
}

// Shows the biome banner (ADR-0029 art) for the continent under the cursor.
function showBiomeBanner(slot: HTMLElement, biome: BiomeId | null): void {
  if ((slot.dataset.biome ?? "") === (biome ?? "")) {
    return;
  }
  slot.dataset.biome = biome ?? "";
  slot.replaceChildren(...(biome ? [pixelArt(BIOME_ART[biome], "biome")] : []));
}

function describeHover(hover: MapHover | null): string {
  if (!hover) {
    return "";
  }
  if (hover.heart) {
    return hover.heart;
  }
  if (hover.landmark) {
    return hover.landmark;
  }
  if (!hover.biome) {
    return "Open sea";
  }
  return hover.explored ? hover.biome : `${hover.biome} (unexplored)`;
}

function publicApi() {
  return createApiClient({
    apiUrl: config.apiUrl,
    auth: { ensureAccessToken: async () => null, refresh: async () => null },
  });
}

// The World Pulse is public: the request carries no URL and no token (ADR-0034).
async function loadPulse(fetch: boolean): Promise<WorldPulse | null> {
  if (!config.apiUrl || !fetch) {
    return currentPulse((await readStoredPulse(store))?.pulse, Date.now());
  }
  const api = publicApi();
  return loadWorldPulse({ store, fetchWorld: () => api.getWorld(), now: () => Date.now() });
}

/** Site of the day list in the map legend: text only, from the pulse seed. */
function renderFeaturedSites(pulse: WorldPulse | null): void {
  const model = featuredPanelModel(pulse);
  const rows = featuredRows(pulse);
  // The bonus is said once, in the summary; rows are just biome and site.
  query("[data-featured-title]").textContent =
    rows.length > 0 ? `${model.title} · ${featuredBonusPercent()}% more creatures` : model.title;
  const list = query("[data-featured-sites]");
  if (model.lines.length === 0) {
    const item = document.createElement("li");
    item.dataset.featuredBiome = "";
    item.textContent = model.empty;
    list.replaceChildren(item);
    return;
  }
  list.replaceChildren(
    ...rows.map((row) => {
      const item = document.createElement("li");
      item.dataset.featuredBiome = row.biome;
      item.textContent = `${BIOMES[row.biome as BiomeId]?.name ?? row.biome} · ${row.domain}`;
      return item;
    }),
  );
}

function renderEventBanner(pulse: WorldPulse | null): void {
  const slot = query("[data-event-banner]");
  const banner = eventBannerFor(Date.now(), pulse);
  if (!banner) {
    slot.hidden = true;
    slot.textContent = "";
    slot.dataset.eventId = "";
    slot.dataset.eventState = "";
    slot.dataset.eventAmbient = "";
    return;
  }
  slot.hidden = false;
  slot.textContent = banner.text;
  slot.dataset.eventId = banner.id;
  slot.dataset.eventState = banner.state;
  slot.dataset.eventAmbient = banner.ambient ?? "";
}

function renderWorldClock(pulse: WorldPulse | null): ReturnType<typeof continentSkies> {
  const skies = continentSkies(Date.now(), pulse);
  const list = query("[data-world-clock]");
  list.replaceChildren(
    ...skies.map((sky) => {
      const item = document.createElement("li");
      item.dataset.worldClock = sky.biome;
      item.dataset.phase = sky.phase;
      item.append(pixelArt(sky.phaseIcon, "icon"));
      if (sky.weather) {
        item.append(pixelArt(sky.weather.icon, "icon"));
        item.dataset.weather = sky.weather.id;
        item.classList.toggle("signature", sky.weather.signature);
      }
      item.append(skyLegendLine(sky));
      return item;
    }),
  );
  return skies;
}

/** A site's map key as the fog uses it (ADR-0043): the cached den key, else the on-device site key. */
async function mapKeyFor(site: SiteInfo): Promise<string> {
  return (await cachedDenKey(store, site)) ?? (await siteKeyFor(site));
}

/** The player's current site: the most recently used web tab, classified and keyed on the device. */
async function currentSite(): Promise<HerePin | null> {
  const tabs = await chrome.tabs.query({});
  let best: chrome.tabs.Tab | null = null;
  for (const tab of tabs) {
    if (!tab.url || !/^https?:/i.test(tab.url) || tab.incognito) continue;
    if (!best || (tab.lastAccessed ?? 0) > (best.lastAccessed ?? 0)) best = tab;
  }
  if (!best?.url) return null;
  const site = await classifySiteOnDevice(best.url, { store, title: best.title });
  if (!site) return null;
  const key = await mapKeyFor(site);
  const point = denPosition(key, site.biome);
  return point ? { x: point.x, y: point.y, key, biome: site.biome, domain: site.domain } : null;
}

function relBox(node: Element | null, host: HTMLElement): Box | null {
  if (!node || (node as HTMLElement).hidden) return null;
  const r = node.getBoundingClientRect();
  const h = host.getBoundingClientRect();
  if (r.width === 0) return null;
  return [r.left - h.left - 6, r.top - h.top - 6, r.width + 12, r.height + 12];
}

function niceLeagues(target: number): number {
  for (const n of [1, 2, 5, 10, 20, 40, 80]) if (n >= target) return n;
  return 80;
}

async function startMap(): Promise<void> {
  const host = query("[data-map-host]");
  const status = query("[data-map-status]");
  const explored = query("[data-explored]");
  const hoverLine = query("[data-map-hover]");
  const bannerSlot = query("[data-biome-banner]");
  const crumbs = query("[data-crumbs]");
  const cardRoot = query("[data-den-card]");
  const mmFrame = query("[data-minimap-frame]");
  const mmView = query("[data-minimap-view]");
  const scaleText = query("[data-scale-text]");
  const scaleBar = query<HTMLElement>("[data-scale] .bar");
  const panel = query("[data-panel='map']");
  let here: HerePin | null = null;
  let fog: FogState | null = null;
  const source = new TileDataSource({
    apiUrl: config.apiUrl || null,
    cache: new IndexedDbTileCache(),
    now: () => Date.now(),
  });
  // The den card loads the first time a site is selected, so its code stays out
  // of the Hub's first paint (ADR-0440, ADR-0542).
  type DenCard = ReturnType<typeof import("./den-card").createDenCard>;
  let card: DenCard | null = null;
  let cardLoading: Promise<DenCard> | null = null;
  let pendingSelection: AtlasSelection | null = null;
  const denCard = (): Promise<DenCard> => {
    cardLoading ??= import("./den-card").then(({ createDenCard }) => {
      card = createDenCard(cardRoot, {
        api: () => (config.apiUrl ? signedInApi : null),
        signedIn: async () => (config.apiUrl ? auth.hasSession().catch(() => false) : false),
        onChanged: () => void refreshDens(true),
      });
      return card;
    });
    return cardLoading;
  };
  function openDenCard(sel: AtlasSelection, hereDomain: string | null = null): void {
    pendingSelection = sel;
    void denCard().then((it) => {
      if (pendingSelection !== sel) return;
      it.open(sel, hereDomain);
      // The card loads async, after the select's onCamera already ran, so
      // place it now (task #124): without this it sat unplaced at the map's
      // top-left corner until the next camera move.
      onCamera();
    });
  }
  function closeDenCard(): void {
    pendingSelection = null;
    card?.close();
  }
  let map!: AtlasView;
  let started = false;

  const boxesFor = (selectors: readonly string[]): Box[] =>
    selectors
      .map((sel) => relBox(panel.querySelector(sel), host))
      .filter((b): b is Box => b !== null);
  const blocked = (): Box[] =>
    boxesFor([
      ".map-search",
      ".map-crumbs",
      ".map-chips",
      ".map-controls",
      ".map-legend",
      ".map-minimap",
      ".den-card",
    ]);
  // The whole-world fit keeps islands clear of the fixed overlays; the den
  // card is transient and opened over the map on purpose, so it is not one.
  const fitBlocked = (): Box[] =>
    boxesFor([
      ".map-search",
      ".map-crumbs",
      ".map-chips",
      ".map-controls",
      ".map-legend",
      ".map-minimap",
    ]);

  let viewTimer: number | null = null;
  function scheduleViewRefresh(): void {
    if (!config.apiUrl || !started) return;
    if (viewTimer !== null) window.clearTimeout(viewTimer);
    viewTimer = window.setTimeout(() => {
      viewTimer = null;
      void syncView().catch(() => undefined);
    }, 120);
  }
  async function syncView(): Promise<void> {
    const cam = map.camera();
    const detail = map.detail();
    const lod = detail === "close" ? 2 : detail === "region" ? 1 : 0;
    const changed = await source.ensureView(
      { x0: cam.x0, y0: cam.y0, x1: cam.x0 + cam.width, y1: cam.y0 + cam.height },
      lod,
    );
    if (changed) {
      map.setData(source);
      renderLegend(source.tribeShares());
      renderMapStatus();
    }
  }
  function renderMapStatus(): void {
    const held = source.heldCount();
    status.textContent =
      held === 0
        ? "No dens claimed yet. Zoom in to explore."
        : `${held} dens held. Zoom in to see each den.`;
  }
  function onCamera(): void {
    if (!started) return;
    scheduleViewRefresh();
    const cam = map.camera();
    const v = { width: host.clientWidth, height: host.clientHeight };
    // Minimap viewport (the frame shrinks below 900x700, ADR-0557).
    const kx = (mmFrame.clientWidth || 200) / 256;
    const ky = (mmFrame.clientHeight || 125) / 160;
    mmView.style.left = `${Math.max(0, cam.x0 * kx)}px`;
    mmView.style.top = `${Math.max(0, cam.y0 * ky)}px`;
    mmView.style.width = `${Math.max(3, Math.min(mmFrame.clientWidth || 200, cam.width * kx))}px`;
    mmView.style.height = `${Math.max(3, Math.min(mmFrame.clientHeight || 125, cam.height * ky))}px`;
    // Scale bar: leagues (one league per tile).
    // At most ~140 px of bar, so "20 leagues" never wraps under it (ADR-0075).
    const leagues = niceLeagues(56 / cam.zoom);
    scaleBar.style.width = `${Math.round(leagues * cam.zoom)}px`;
    scaleText.textContent = `${leagues} league${leagues === 1 ? "" : "s"}`;
    // Breadcrumbs: World > continent > nearest landmark.
    const cx = cam.x0 + cam.width / 2;
    const cy = cam.y0 + cam.height / 2;
    const parts = ["World"];
    const detail = map.detail();
    if (detail !== "world") {
      let biome: BiomeId | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      for (const l of LANDMARKS) {
        const d = Math.hypot(l.x - cx, l.y - cy);
        if (d < bestD) {
          bestD = d;
          biome = l.biome;
        }
      }
      if (biome) parts.push(`The ${BIOMES[biome].name}`);
      const nearest = LANDMARKS.filter((l) => Math.hypot(l.x - cx, l.y - cy) < 12).sort(
        (a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy),
      )[0];
      if (detail === "close" && nearest) parts.push(nearest.name);
    }
    crumbs.replaceChildren(
      ...parts.flatMap((p, i) => {
        const span = document.createElement("span");
        span.textContent = p;
        if (i === parts.length - 1) span.className = "cur";
        if (i === 0) return [span];
        const sep = document.createElement("span");
        sep.className = "sep";
        sep.textContent = "›";
        return [sep, span];
      }),
    );
    const sel = card?.selection();
    if (sel && card) {
      const p = map.project(sel.x, sel.y);
      card.place(p.x, p.y, v);
    }
  }

  function onDetail(detail: LodName): void {
    for (const b of panel.querySelectorAll<HTMLElement>("[data-zoom-level]"))
      b.setAttribute("aria-current", String(b.dataset.zoomLevel === detail));
    host.dataset.mapDetail = detail;
  }

  try {
    // Loaded on demand so the tabs work even if the renderer cannot start.
    const { createAtlasView } = await import("./atlas-view");
    map = await createAtlasView({
      host,
      createWorker: () =>
        new Worker(new URL("./atlas/worker.ts", import.meta.url), { type: "module" }),
      art: (path) => path,
      blocked,
      fitBlocked,
      onHover: (hover: MapHover | null) => {
        hoverLine.textContent = describeHover(hover);
        showBiomeBanner(bannerSlot, hover?.biomeId ?? null);
      },
      onDetail,
      onCamera,
      onSelect: (sel: AtlasSelection | null) => {
        if (!sel) {
          closeDenCard();
          return;
        }
        openDenCard(sel, sel.kind === "here" ? (here?.domain ?? null) : null);
        onCamera();
      },
    });
  } catch (error) {
    host.dataset.mapState = "error";
    status.textContent = "The map could not start on this device.";
    status.dataset.mapError = error instanceof Error ? error.message : String(error);
    return;
  }
  started = true;
  const mm = host.querySelector("[data-minimap]");
  if (mm) mmFrame.prepend(mm);
  mmFrame.addEventListener("click", (e) => {
    const r = mmFrame.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 256;
    const y = ((e.clientY - r.top) / r.height) * 160;
    map.flyTo(x, y, Math.max(map.camera().zoom, LEVEL_ZOOM.region));
  });

  // Below 900x700 the legend collapses to its toggle (hub.css, ADR-0557) so
  // it stops covering The Reef; the toggle is a real button with
  // aria-expanded/controls. Opening or closing it changes the overlay rects,
  // so a fitted whole-world view re-fits around the new shape.
  const legend = query("[data-legend]");
  const legendToggle = query<HTMLButtonElement>("[data-legend-toggle]");
  const smallWindow = window.matchMedia("(max-width: 899px), (max-height: 699px)");
  let legendOpen = false;
  const applyLegend = (): void => {
    const open = !smallWindow.matches || legendOpen;
    legend.dataset.open = String(open);
    legendToggle.setAttribute("aria-expanded", String(open));
  };
  applyLegend();
  legendToggle.addEventListener("click", () => {
    legendOpen = !legendOpen;
    applyLegend();
    map.refitIfFitted();
  });
  smallWindow.addEventListener("change", () => {
    applyLegend();
    map.refitIfFitted();
  });

  // What the map shows: the stored fog plus the patch under the pin (ADR-0074).
  let storedFog: FogState | null = null;
  const showFog = () => {
    if (!storedFog) return;
    const shown = withHerePatch(storedFog, here);
    const key = `${shown.bits.join(",")}`;
    if (key === shownFogKey) return;
    shownFogKey = key;
    fog = shown;
    map.setFog(shown);
    explored.textContent = `Explored: ${exploredPercent(shown)}% of the map. Browse to reveal more.`;
  };
  let shownFogKey = "";
  const refreshFog = async () => {
    storedFog = await readFog(store);
    showFog();
  };
  async function refreshDens(force = false): Promise<void> {
    if (config.apiUrl) {
      await source.ensureWorld(force);
      await syncView();
    }
    map.setData(source);
    renderLegend(source.tribeShares());
    renderMapStatus();
    if (started) map.refitIfFitted();
  }
  async function refreshPromotion(): Promise<void> {
    const acted = (await listCachedDenKeys(store)).map(({ key, biome }) => ({ key, biome }));
    let guarded: Array<{
      key: string;
      biome: BiomeId;
      tribe: "mossborn" | "emberclaw" | "tidewalkers";
      tier: 0 | 1 | 2 | 3;
    }> = [];
    let myClanId: string | null = null;
    if (config.apiUrl && (await auth.hasSession().catch(() => false))) {
      try {
        const me = await signedInApi.getMe();
        guarded = (me.guardedDens ?? []).map((den) => ({
          key: den.domain,
          biome: den.biome,
          tribe: den.ownerTribe,
          tier: den.tier,
        }));
        myClanId = me.clan?.id ?? null;
      } catch {
        guarded = [];
      }
    }
    source.setPromotion({ guarded, acted, myClanId });
    map.setData(source);
  }
  // The player's visited places (ADR-0077): on-device only, re-keyed here so a den
  // key learned since the visit moves the place to its real den spot. The current
  // site always counts, even before its visit is credited.
  let visitedSig = "";
  async function refreshVisited(): Promise<void> {
    const entries = await readVisitedPlaces(store).catch(() => []);
    const places: VisitedPlace[] = here
      ? [{ key: here.key, name: here.domain, biome: here.biome }]
      : [];
    const cachedKeys = entries.some((e) => e.key.includes(":"))
      ? await cachedDenInfos(store).catch(() => new Map())
      : new Map();
    for (const e of entries) {
      const cached = e.key.includes(":") ? (cachedKeys.get(e.name) ?? null) : null;
      places.push({ key: cached?.key ?? e.key, name: e.name, biome: cached?.biome ?? e.biome });
    }
    const sig = places.map((p) => `${p.key}|${p.name}|${p.biome}`).join(",");
    if (sig === visitedSig) return;
    visitedSig = sig;
    source.setVisited(places);
    map.setData(source);
    host.dataset.visitedPlaces = String(source.visitedPlaces().length);
  }
  const refreshHere = async () => {
    here = await currentSite().catch(() => null);
    map.setHere(here);
    host.dataset.here = here ? "1" : "0";
    showFog();
    await refreshVisited();
  };

  // Day/night tint and weather glyphs per continent; the clock needs no server.
  let skyHour = -1;
  const refreshSky = async (fetch: boolean) => {
    const pulse = await loadPulse(fetch).catch(() => null);
    const skies = renderWorldClock(pulse);
    map.setSky(
      phasesAt(Date.now()),
      skies.map((sky) => ({
        x: sky.glyphX,
        y: sky.glyphY,
        icons: sky.weather ? [sky.phaseIcon, sky.weather.icon] : [sky.phaseIcon],
      })),
      Object.fromEntries(
        skies.flatMap((sky) => (sky.weather ? [[sky.biome, sky.weather.icon]] : [])),
      ),
    );
    const storedPulse = await readStoredPulse(store);
    const bustleMap = map as AtlasView & {
      setBustle?: (values: Readonly<Partial<Record<BiomeId, number>>>) => void;
    };
    if (typeof bustleMap.setBustle === "function") {
      bustleMap.setBustle(bustleBiomeValues(storedPulse?.regions));
    }
    skyHour = pulse ? pulse.hour : -1;
    map.setBlight(
      blightFogCells(pulseBlightGrid(pulse)),
      heartMarkers(pulse?.state.blight?.hearts ?? []),
    );
    lastPulse = pulse;
    renderFeaturedSites(pulse);
    renderEventBanner(pulse);
    const banner = eventBannerFor(Date.now(), pulse);
    host.dataset.eventId = banner?.id ?? "";
    host.dataset.eventAmbient = banner?.ambient ?? "";
    if (activeTab === "blight") void renderBlightPanel();
    host.dataset.skyPhases = Object.values(phasesAt(Date.now())).join(",");
    // The event banner lives in the legend; its arrival grows the panel.
    if (started) map.refitIfFitted();
  };

  await Promise.all([refreshFog(), refreshSky(true), refreshHere()]);
  await refreshPromotion().catch(() => undefined);
  await refreshDens(true).catch(() => refreshDens(false));
  host.dataset.mapState = "ready";
  onDetail(map.detail());
  onCamera();
  // The legend's height settled once its lines filled in; re-fit around it.
  map.refitIfFitted();

  let shownHour = worldHour(Date.now());
  setInterval(() => {
    const hour = worldHour(Date.now());
    if (hour !== shownHour || skyHour !== hour) {
      shownHour = hour;
      void refreshSky(true);
    } else {
      renderEventBanner(lastPulse);
    }
  }, 60_000);

  setInterval(() => {
    if (config.apiUrl) void refreshDens(true).catch(() => undefined);
  }, 60_000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (FOG_KEY in changes) void refreshFog();
    if (WILD_KEYS_KEY in changes) void refreshPromotion().catch(() => undefined);
    if (WORLD_PULSE_KEY in changes) void refreshSky(false);
    if (VISITED_PLACES_KEY in changes || WILD_KEYS_KEY in changes) void refreshVisited();
  });
  chrome.tabs.onActivated?.addListener(() => void refreshHere());
  chrome.tabs.onUpdated?.addListener((_id, info) => {
    if (info.url || info.status === "complete") void refreshHere();
  });

  query("[data-zoom='in']").addEventListener("click", () => map.zoomStep(1));
  query("[data-zoom='out']").addEventListener("click", () => map.zoomStep(-1));
  query("[data-zoom='reset']").addEventListener("click", () => {
    closeDenCard();
    map.reset();
  });
  query("[data-zoom='here']").addEventListener("click", () => {
    if (!here) return;
    // The same spot the pin marks: the anchor of the current site's own lair.
    const at = map.placeOf(here.key, here.biome);
    map.flyTo(at.x, at.y, LEVEL_ZOOM.region);
  });
  for (const b of panel.querySelectorAll<HTMLElement>("[data-zoom-level]"))
    b.addEventListener("click", () => map.zoomToLevel(b.dataset.zoomLevel as LodName));
  for (const b of panel.querySelectorAll<HTMLButtonElement>("[data-layer]"))
    b.addEventListener("click", () => {
      const on = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", String(on));
      map.setLayers({ [b.dataset.layer as keyof LayerToggles]: on });
    });
  setupSearch(
    map,
    () => fog,
    (sel) => {
      openDenCard(sel);
      onCamera();
    },
    source,
  );
  (window as unknown as { wildwebMap?: AtlasView }).wildwebMap = map;
}

function setupSearch(
  map: AtlasView,
  fogNow: () => FogState | null,
  open: (sel: AtlasSelection) => void,
  source: MapDataSource,
): void {
  const input = query<HTMLInputElement>("[data-search-input]");
  const list = query<HTMLUListElement>("[data-search-results]");
  let results: SearchResult[] = [];
  let active = 0;
  let seq = 0;
  const explored = (x: number, y: number): boolean => {
    const fog = fogNow();
    return fog
      ? isRevealed(fog, Math.floor(x / FOG_CELL_TILES), Math.floor(y / FOG_CELL_TILES))
      : false;
  };
  function show(): void {
    list.hidden = results.length === 0;
    list.replaceChildren(
      ...results.map((r, i) => {
        const li = document.createElement("li");
        li.setAttribute("aria-selected", String(i === active));
        li.dataset.kind = r.kind;
        const t = document.createElement("span");
        t.className = "t";
        t.textContent = r.title;
        const d = document.createElement("span");
        d.className = "d";
        d.textContent = r.detail;
        li.append(t, d);
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
          choose(r);
        });
        return li;
      }),
    );
  }
  function choose(r: SearchResult): void {
    if (Number.isNaN(r.x)) return;
    list.hidden = true;
    input.blur();
    // A site jumps to where its lair (and the pin, for the current site) really stands.
    const at = r.denKey && r.biome ? map.placeOf(r.denKey, r.biome) : { x: r.x, y: r.y };
    map.flyTo(at.x, at.y, LEVEL_ZOOM.close);
    if (r.denKey && r.biome) {
      const landmark = LANDMARKS.find((l) => l.domain === r.denKey) ?? null;
      window.setTimeout(
        () =>
          open({
            kind: "den",
            key: r.denKey as string,
            biome: r.biome as BiomeId,
            tribe: source.ownerOf(r.denKey as string),
            name: landmark?.name ?? r.title,
            x: at.x,
            y: at.y,
            landmark,
            weight: 0.5,
            ...(r.kind === "visited" ? { domain: r.title } : {}),
          }),
        560,
      );
    }
  }
  input.addEventListener("input", () => {
    const q = input.value;
    const mine = ++seq;
    results = searchNames(
      { places: map.features.places, visited: source.visitedPlaces?.() ?? [] },
      q,
    );
    active = 0;
    show();
    void resolveTypedSite(q, explored, mapKeyFor, (typed) =>
      classifySiteOnDevice(typed, { store }),
    ).then((typed) => {
      if (mine !== seq || !typed) return;
      results = [typed, ...results.filter((r) => r.title !== typed.title)].slice(0, 8);
      show();
    });
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") active = Math.min(results.length - 1, active + 1);
    else if (e.key === "ArrowUp") active = Math.max(0, active - 1);
    else if (e.key === "Enter") {
      const r = results[active];
      if (r) choose(r);
      return;
    } else if (e.key === "Escape") {
      list.hidden = true;
      input.blur();
      return;
    } else return;
    e.preventDefault();
    show();
  });
  input.addEventListener("blur", () => window.setTimeout(() => (list.hidden = true), 120));
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== input && activeTab === "map") {
      e.preventDefault();
      input.focus();
    }
  });
}

// Blight tab (ADR-0037): this week's hearts with live HP and the player's part
// from GET /blight when signed in; otherwise the hearts as of the cached pulse.
const authStore = createAuthStore(
  createChromeKeyValueStore(chrome.storage.session),
  createChromeKeyValueStore(chrome.storage.local),
);
const auth = createAuthManager({
  config: { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey },
  store: authStore,
  redirectUrl: chrome.identity.getRedirectURL("oauth"),
  launchWebAuthFlow: chromeLaunchWebAuthFlow,
});
const signedInApi = createApiClient({ apiUrl: config.apiUrl, auth });
let striking = false;

function statusFromPulse(pulse: WorldPulse | null): BlightStatusResponse | null {
  const blight = pulse?.state.blight;
  if (!blight) {
    return null;
  }
  return {
    week: blight.week,
    hearts: blight.hearts.map((h) => ({
      ...h,
      biome: cellBiome(h.cell) as BiomeId,
      defeatedAt: null,
      contributors: 0,
      myDamage: 0,
      rewarded: false,
    })),
    me: { cleanses: 0, cellPoints: 0, heartDamage: 0, today: 0 },
    coverage: null,
    rules: {
      cost: BLIGHT.cleanseCost,
      cellClearPoints: BLIGHT.cellClearPoints,
      heartDamage: BLIGHT.heartDamage,
      dailyCap: BLIGHT.dailyCleanseCap,
    },
  };
}

async function renderBlightPanel(message: string | null = null): Promise<void> {
  const coverage = query("[data-blight-coverage]");
  const me = query("[data-blight-me]");
  const list = query("[data-heart-list]");
  const note = query("[data-blight-message]");
  if (message !== null) {
    note.textContent = message;
  }
  let status: BlightStatusResponse | null = null;
  let signedIn = false;
  if (config.apiUrl && (await auth.hasSession().catch(() => false))) {
    try {
      status = await signedInApi.getBlight();
      signedIn = true;
    } catch {
      status = null;
    }
  }
  status ??= statusFromPulse(lastPulse);
  if (!status) {
    coverage.textContent = "Blight news for this hour is on its way.";
    list.replaceChildren();
    return;
  }
  const cells = status.coverage?.cells ?? lastPulse?.state.blight?.cells ?? null;
  coverage.textContent = cells === null ? "" : coverageLine(cells);
  me.textContent = signedIn
    ? contributionLine(status.me)
    : "Sign in from the side panel to strike the Hearts and track your part.";
  list.dataset.hearts = String(status.hearts.length);
  list.replaceChildren(
    ...heartRows(status).map((row) => {
      const item = document.createElement("li");
      item.className = row.broken ? "heart-card is-broken" : "heart-card";
      item.dataset.heart = String(row.id);
      const title = document.createElement("h3");
      title.textContent = row.title;
      const bar = document.createElement("div");
      bar.className = "hp-bar";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", String(row.maxHp));
      bar.setAttribute("aria-valuenow", String(row.hp));
      const fill = document.createElement("span");
      fill.style.width = `${Math.round(row.hpShare * 100)}%`;
      bar.append(fill);
      const hp = document.createElement("p");
      const helpers = signedIn ? ` · ${row.contributors} striking` : "";
      hp.textContent = row.broken ? "Broken" : `${row.hp} / ${row.maxHp} HP${helpers}`;
      const mine = document.createElement("p");
      mine.textContent = signedIn ? row.mine : "";
      item.append(title, bar, hp, mine);
      if (row.landmark) {
        const named = document.createElement("p");
        named.textContent = `Named ${row.landmark}.`;
        item.append(named);
      }
      if (row.topClan) {
        const clanLine = document.createElement("p");
        clanLine.textContent = row.topClan;
        item.append(clanLine);
      }
      if (signedIn && !row.broken) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.action = "strike";
        button.textContent = "Strike";
        withCost(button, BLIGHT.cleanseCost);
        button.disabled = striking;
        button.addEventListener("click", () => void strikeHeart(row.id));
        item.append(button);
      }
      return item;
    }),
  );
}

async function strikeHeart(id: number): Promise<void> {
  if (striking) {
    return;
  }
  striking = true;
  let message: string;
  try {
    message = cleanseMessage(await signedInApi.cleanse({ heart: id }));
  } catch (error) {
    message = friendlyError(error).text;
  }
  striking = false;
  await renderBlightPanel(message);
}

// Team tab: the roster the side panel cached on this device (ADR-0033). The
// team module loads the first time the tab opens (ADR-0440) and again whenever
// the roster changes after that.
let teamHighlight: CreatureSpeciesId | null = null;
let teamModule: Promise<typeof import("./team")> | null = null;
let teamShown = false;

async function renderRoster(): Promise<void> {
  const roster = await readRoster(store);
  setTabCount("team", roster.length > 0 ? String(roster.length) : "");
  if (activeTab !== "team" && !teamShown) return;
  teamModule ??= import("./team");
  const { renderTeam } = await teamModule;
  const pulse = lastPulse ?? (await loadPulse(false).catch(() => null));
  renderTeam(
    query("[data-team-host]"),
    roster,
    {
      openPanel: openSidePanel,
      pulse,
      // Evolution (task #33): no biome is sent; the server derives it.
      evolve: (creatureId, branch) => signedInApi.evolve(creatureId, branch),
      onEvolved: (updated) => {
        void store.set(ROSTER_KEY, updated).catch(() => undefined);
      },
    },
    teamHighlight,
  );
  teamShown = true;
  teamHighlight = null;
}

function init(): void {
  const tabButtons = TABS.map((tab) => query(`[data-tab='${tab}']`));
  for (const [i, tab] of TABS.entries()) {
    const button = tabButtons[i] as HTMLElement;
    button.addEventListener("click", () => selectTab(tab));
    button.addEventListener("keydown", (event) => {
      const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const next = TABS[(i + step + TABS.length) % TABS.length] as Tab;
      selectTab(next);
      query(`[data-tab='${next}']`).focus();
    });
  }
  chrome.windows
    ?.getCurrent?.()
    .then((win) => {
      hubWindowId = win.id;
    })
    .catch(() => undefined);
  renderLegend();
  renderFeaturedSites(null);
  const start = location.hash.slice(1);
  if (start === "welcome") {
    // First run (O8): the welcome page instead of the map; the atlas does
    // not start until a tab is picked, so install opens light.
    for (const name of TABS) {
      query(`[data-panel='${name}']`).hidden = true;
      query(`[data-tab='${name}']`).setAttribute("aria-selected", "false");
    }
    const host = query("[data-welcome-host]");
    host.hidden = false;
    void import("./welcome").then(({ renderWelcome }) => renderWelcome(host));
  } else {
    selectTab(isTab(start) ? start : "map");
  }
  void renderRoster();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && ROSTER_KEY in changes) {
      void renderRoster();
      // A catch changes the dex too; refresh it if the player is looking.
      if (activeTab === "dex") void loadDex(true);
    }
  });
}

init();
