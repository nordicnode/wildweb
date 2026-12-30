import "./hub.css";
import { type BiomeId, TRIBE_IDS, TRIBES } from "@wildweb/shared";
import { createApiClient } from "../api";
import { BIOME_ART, pixelArt, TRIBE_ART } from "../art";
import { readExtensionConfig } from "../config";
import { DEN_SNAPSHOT_KEY, loadDenSnapshot, readStoredSnapshot } from "../dens";
import { FOG_KEY, readFog } from "../fog";
import { createChromeKeyValueStore } from "../session";
import type { MapHover, WorldMapView } from "./map";
import { denMarkers, exploredPercent } from "./model";

// The full-page Hub (ADR-0028). The Map tab draws the shared pixel-art world
// with PixiJS; the other tabs are placeholders for now. The page reads only
// on-device data: the cached den snapshot and the local fog of war. When the
// API is configured it may refresh the public den snapshot, which carries no
// browsing data (ADR-0021).

const TABS = ["map", "creatures", "dex", "clan", "missions"] as const;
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

function selectTab(tab: Tab): void {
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

async function loadSnapshot() {
  if (!config.apiUrl) {
    return readStoredSnapshot(store);
  }
  const api = createApiClient({
    apiUrl: config.apiUrl,
    auth: { ensureAccessToken: async () => null, refresh: async () => null },
  });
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

  await Promise.all([refreshFog(), refreshDens(true).catch(() => refreshDens(false))]);
  host.dataset.mapState = "ready";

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
  });

  query("[data-zoom='in']").addEventListener("click", () => map.zoomBy(1.6));
  query("[data-zoom='out']").addEventListener("click", () => map.zoomBy(1 / 1.6));
  query("[data-zoom='reset']").addEventListener("click", () => map.reset());
}

function init(): void {
  for (const tab of TABS) {
    query(`[data-tab='${tab}']`).addEventListener("click", () => selectTab(tab));
  }
  renderLegend();
  selectTab("map");
  void startMap();
}

init();
