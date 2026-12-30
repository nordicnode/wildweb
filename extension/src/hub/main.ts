import "./hub.css";
import {
  type BiomeId,
  BLIGHT,
  cellBiome,
  phasesAt,
  pulseBlightGrid,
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
import { readExtensionConfig } from "../config";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "../creature-art";
import { DEN_SNAPSHOT_KEY, loadDenSnapshot, readStoredSnapshot } from "../dens";
import { friendlyError } from "../error-copy";
import { FOG_KEY, readFog } from "../fog";
import { ROSTER_KEY, readRoster } from "../roster";
import { createAuthStore, createChromeKeyValueStore } from "../session";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { creatureTypeChips, renderTypeChips } from "../type-chips";
import {
  continentSkies,
  currentPulse,
  loadWorldPulse,
  readStoredPulse,
  skyLegendLine,
  WORLD_PULSE_KEY,
} from "../world";
import type { MapHover, WorldMapView } from "./map";
import { denMarkers, exploredPercent } from "./model";

// The full-page Hub (ADR-0028). The Map tab draws the shared pixel-art world
// with PixiJS; the other tabs are placeholders for now. The page reads only
// on-device data: the cached den snapshot and the local fog of war. When the
// API is configured it may refresh the public den snapshot, which carries no
// browsing data (ADR-0021).

const TABS = ["map", "creatures", "dex", "clan", "blight"] as const;
type Tab = (typeof TABS)[number];

const store = createChromeKeyValueStore(chrome.storage.local);
const config = readExtensionConfig();

function query<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) {
    throw new Error(`Hub is missing ${selector}`);
  }
  return node;
}

let activeTab: Tab = "map";
let lastPulse: WorldPulse | null = null;

function selectTab(tab: Tab): void {
  activeTab = tab;
  if (tab === "blight") {
    void renderBlightPanel();
  }
  for (const name of TABS) {
    query(`[data-tab='${name}']`).setAttribute("aria-selected", String(name === tab));
    query(`[data-panel='${name}']`).hidden = name !== tab;
  }
}

function renderLegend(): void {
  const list = query("[data-legend-tribes]");
  list.replaceChildren(
    ...TRIBE_IDS.map((id) => {
      const item = document.createElement("li");
      item.dataset.legendTribe = id;
      const swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.background = TRIBES[id].colour;
      item.append(pixelArt(TRIBE_ART[id], "tribe"), swatch, TRIBES[id].name);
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

async function loadSnapshot() {
  if (!config.apiUrl) {
    return readStoredSnapshot(store);
  }
  const api = publicApi();
  return loadDenSnapshot({
    store,
    fetchSnapshot: async () => (await api.getDenSnapshot()).dens,
    now: () => Date.now(),
  });
}

async function startMap(): Promise<void> {
  const host = query("[data-map-host]");
  const status = query("[data-map-status]");
  const explored = query("[data-explored]");
  const hoverLine = query("[data-map-hover]");
  const bannerSlot = query("[data-biome-banner]");
  let map: WorldMapView;
  try {
    // Loaded on demand so the tabs work even if the renderer cannot start.
    const { createWorldMap } = await import("./map");
    map = await createWorldMap({
      host,
      onHover: (hover) => {
        hoverLine.textContent = describeHover(hover);
        showBiomeBanner(bannerSlot, hover?.biomeId ?? null);
      },
    });
  } catch (error) {
    host.dataset.mapState = "error";
    status.textContent = "The map could not start on this device.";
    status.dataset.mapError = error instanceof Error ? error.message : String(error);
    return;
  }

  const refreshFog = async () => {
    const fog = await readFog(store);
    map.setFog(fog);
    explored.textContent = `Explored: ${exploredPercent(fog)}% of the world. Browse to reveal more.`;
  };
  const refreshDens = async (fetch: boolean) => {
    const snapshot = fetch ? await loadSnapshot() : await readStoredSnapshot(store);
    const markers = denMarkers(snapshot);
    map.setDens(markers);
    status.textContent =
      markers.length === 0
        ? "No dens claimed yet. Zoom in to explore."
        : `${markers.length} dens held. Zoom in to see each den.`;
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
    );
    skyHour = pulse ? pulse.hour : -1;
    // The Blight from the same pulse: fog over Blighted cells, hearts with HP bars.
    map.setBlight(
      blightFogCells(pulseBlightGrid(pulse)),
      heartMarkers(pulse?.state.blight?.hearts ?? []),
    );
    lastPulse = pulse;
    if (activeTab === "blight") {
      void renderBlightPanel();
    }
    host.dataset.skyPhases = Object.values(phasesAt(Date.now())).join(",");
  };

  await Promise.all([
    refreshFog(),
    refreshDens(true).catch(() => refreshDens(false)),
    refreshSky(true),
  ]);
  host.dataset.mapState = "ready";

  // Phases turn on the UTC hour; check each minute and fetch the new pulse then.
  let shownHour = worldHour(Date.now());
  setInterval(() => {
    const hour = worldHour(Date.now());
    if (hour !== shownHour || skyHour !== hour) {
      shownHour = hour;
      void refreshSky(true);
    }
  }, 60_000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") {
      return;
    }
    if (FOG_KEY in changes) {
      void refreshFog();
    }
    if (DEN_SNAPSHOT_KEY in changes) {
      void refreshDens(false);
    }
    if (WORLD_PULSE_KEY in changes) {
      void refreshSky(false);
    }
  });

  query("[data-zoom='in']").addEventListener("click", () => map.zoomBy(1.6));
  query("[data-zoom='out']").addEventListener("click", () => map.zoomBy(1 / 1.6));
  query("[data-zoom='reset']").addEventListener("click", () => map.reset());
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
    coverage.textContent = "The Blight's reach arrives with the World Pulse.";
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
      if (signedIn && !row.broken) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.action = "strike";
        button.textContent = `Strike (${BLIGHT.cleanseCost} energy)`;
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

// Creatures tab: the roster the side panel cached on this device (ADR-0033).
// A creature with a genome is drawn procedurally; others keep founder art.
async function renderRoster(): Promise<void> {
  const list = query("[data-roster]");
  const status = query("[data-roster-status]");
  const roster = await readRoster(store);
  status.textContent =
    roster.length === 0
      ? "Open the side panel and sign in to see your creatures here."
      : `${roster.length} creature${roster.length === 1 ? "" : "s"}.`;
  list.replaceChildren(
    ...roster.map((creature) => {
      const item = document.createElement("li");
      item.className = "roster-card";
      item.dataset.creature = creature.id;
      const name = document.createElement("h3");
      name.textContent = creatureDisplayName(creature);
      const badges = variantBadgeElement(creature);
      if (badges) name.append(" ", badges);
      const line = document.createElement("p");
      line.textContent = `Care ${creature.care} · ${creature.status}`;
      item.append(
        creatureArt(creature, 2),
        name,
        renderTypeChips(creatureTypeChips(creature)),
        line,
      );
      // Read-only stat panel (ADR-0040); training happens in the side panel.
      const model = statPanelModel(creature);
      if (model) {
        item.append(renderStatPanel(model));
      }
      return item;
    }),
  );
}

function init(): void {
  for (const tab of TABS) {
    query(`[data-tab='${tab}']`).addEventListener("click", () => selectTab(tab));
  }
  renderLegend();
  selectTab("map");
  void startMap();
  void renderRoster();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && ROSTER_KEY in changes) {
      void renderRoster();
    }
  });
}

init();
