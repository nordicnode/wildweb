import { type CreatureSpeciesId, isCreatureSpeciesId, speciesName } from "@wildweb/shared";
import type { DexResponse } from "../api";
import { type DexEntryView, dexEntryDetail, dexTitleLines } from "../dex-view";

// Hub Dex tab (cohesion audit #8, ADR-0168). Data source and pure view model
// for the full-page Dex tab: the same `GET /me/dex` payload the side panel uses
// (tiers, where-to-find hints, biome titles), laid out as plain text. The
// layout and tier pips are Hark's; this module only tells the tab what to say.

export type DexTabState = "caught" | "seen" | "unseen";

export interface DexTabEntry {
  speciesId: CreatureSpeciesId;
  /** Unseen species keep their name hidden. */
  label: string;
  state: DexTabState;
  /** Tier line plus today's where-to-find hint. */
  detail: string;
}

export interface DexTabModel {
  /** "Dex · 4 caught · 5 seen of 50". */
  summary: string;
  /** True when the player has signed in and read their dex. */
  loaded: boolean;
  entries: DexTabEntry[];
  /** Plain lines for the six biome titles (earned, or progress toward it). */
  titles: string[];
  /** Empty-state copy when nothing has been met yet. */
  empty: string;
}

export const DEX_TAB_EMPTY = "Catch creatures on your travels to fill the dex.";
export const DEX_TAB_SIGNED_OUT = "Open the side panel and sign in to see your dex here.";

export function dexTabModel(dex: DexResponse | null): DexTabModel {
  if (!dex) {
    return { summary: DEX_TAB_SIGNED_OUT, loaded: false, entries: [], titles: [], empty: "" };
  }
  const entries: DexTabEntry[] = dex.species
    .filter((entry) => isCreatureSpeciesId(entry.speciesId))
    .map((entry) => {
      const state: DexTabState = entry.caught ? "caught" : entry.seen ? "seen" : "unseen";
      return {
        speciesId: entry.speciesId,
        label: state === "unseen" ? "???" : speciesName(entry.speciesId),
        state,
        detail: dexEntryDetail(entry as DexEntryView),
      };
    });
  const caught = entries.filter((entry) => entry.state === "caught").length;
  const seen = entries.filter((entry) => entry.state !== "unseen").length;
  return {
    summary: `Dex · ${caught} caught · ${seen} seen of ${dex.total}`,
    loaded: true,
    entries,
    titles: dexTitleLines(dex.titles),
    empty: entries.length === 0 ? DEX_TAB_EMPTY : "",
  };
}

/** Plain list rendering of the model into the Hub's dex container (no CSS change). */
export function renderDexTab(root: HTMLElement, model: DexTabModel): void {
  const nodes: HTMLElement[] = [];
  if (model.empty.length > 0) {
    const p = document.createElement("p");
    p.textContent = model.empty;
    nodes.push(p);
  }
  if (model.entries.length > 0) {
    const list = document.createElement("ul");
    list.dataset.dexEntries = "";
    for (const entry of model.entries) {
      const item = document.createElement("li");
      item.dataset.dexEntry = entry.speciesId;
      item.dataset.state = entry.state;
      const name = document.createElement("strong");
      name.textContent = entry.label;
      const detail = document.createElement("span");
      detail.textContent = entry.detail.length > 0 ? ` — ${entry.detail}` : "";
      item.append(name, detail);
      list.append(item);
    }
    nodes.push(list);
  }
  if (model.titles.length > 0) {
    const heading = document.createElement("p");
    heading.textContent = "Biome titles";
    nodes.push(heading);
    const list = document.createElement("ul");
    list.dataset.dexTitles = "";
    for (const line of model.titles) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    nodes.push(list);
  }
  root.replaceChildren(...nodes);
}
