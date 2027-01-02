import {
  BIOMES,
  type BiomeId,
  CREATURE_SPECIES,
  type CreatureSpeciesId,
  type DexTierView,
  dexTierViews,
  type RarityTier,
  speciesBiome,
  speciesSpawnBiomes,
} from "@wildweb/shared";
import type { DexResponse } from "../api";
import { BIOME_ART, pixelArt } from "../art";
import { creatureArt } from "../creature-art";
import { renderTypeChips, speciesTypeChips } from "../type-chips";
import { type DexTabState, dexTabModel } from "./dex-tab";

// Hub Dex tab (onboarding-v2 O11, ADR-0083). The real dex grid: one card per
// kind with its sprite (a silhouette until first met), type chips, rarity
// badge and six tier pips, filters by biome, type, rarity and progress, a
// detail view with every tier and today's where-to-find hint, and the six
// biome title plates. The words come from `dexTabModel` (ADR-0168) so the
// panel and the Hub cannot disagree; this module adds layout data and DOM.

export type DexStateFilter = "all" | DexTabState;

export interface DexFilters {
  biome: BiomeId | "all";
  type: string;
  rarity: RarityTier | "all";
  state: DexStateFilter;
}

export const NO_FILTERS: DexFilters = { biome: "all", type: "all", rarity: "all", state: "all" };

export interface DexCard {
  speciesId: CreatureSpeciesId;
  /** Dex number, 1-based, in server order. */
  number: number;
  /** "???" until first met. */
  label: string;
  state: DexTabState;
  /** Tier line plus where-to-find, from `dexEntryDetail`. */
  detail: string;
  where: string;
  /** Short seen-not-caught hint (task #37), "" otherwise. */
  hint: string;
  /** Home biome first, then the other biomes it spawns in. */
  biomes: BiomeId[];
  /** Its most common appearance in the wild. */
  rarity: RarityTier | null;
  /** Type ids, hidden (empty) until first met. */
  types: string[];
  tiers: DexTierView[];
  tiersDone: number;
  timesSeen: number;
  timesCaught: number;
  owned: number;
}

export interface DexTitlePlate {
  biome: BiomeId;
  title: string;
  description: string;
  caught: number;
  total: number;
  earned: boolean;
  /** The plain line from `dexTitleLines`. */
  line: string;
}

export interface DexGridModel {
  loaded: boolean;
  /** "4 of 50 kinds caught". */
  headline: string;
  /** "5 seen · 1 title earned". */
  subline: string;
  caught: number;
  seen: number;
  total: number;
  cards: DexCard[];
  titles: DexTitlePlate[];
  /** Set when the player has not caught anything yet. */
  empty: string;
}

export const DEX_SIGNED_OUT_TITLE = "Sign in to see your dex";
export const DEX_SIGNED_OUT_BODY =
  "Open the side panel and sign in. Every kind you meet on your travels fills a card here.";
export const DEX_NOTHING_YET =
  "Nothing caught yet. Visit a website, wait for a wild creature to appear in the side panel, then press Catch.";

const BIOME_ORDER = Object.keys(BIOMES) as BiomeId[];

/** Its spawn-table rarity in its home biome; other bases read their `rare` flag. */
function rarityOf(speciesId: CreatureSpeciesId): RarityTier | null {
  const spawn = speciesSpawnBiomes(speciesId)[0]?.rarity;
  if (spawn) return spawn;
  const base = CREATURE_SPECIES.get(speciesId);
  return base ? (base.rare ? "rare" : "common") : null;
}

function biomesOf(speciesId: CreatureSpeciesId): BiomeId[] {
  const home = speciesBiome(speciesId);
  const out: BiomeId[] = home ? [home] : [];
  for (const { biome } of speciesSpawnBiomes(speciesId)) {
    if (!out.includes(biome)) out.push(biome);
  }
  return out;
}

export function dexGridModel(dex: DexResponse | null): DexGridModel {
  const words = dexTabModel(dex);
  if (!dex || !words.loaded) {
    return {
      loaded: false,
      headline: DEX_SIGNED_OUT_TITLE,
      subline: DEX_SIGNED_OUT_BODY,
      caught: 0,
      seen: 0,
      total: 0,
      cards: [],
      titles: [],
      empty: "",
    };
  }
  const raw = new Map(dex.species.map((entry) => [entry.speciesId, entry]));
  const cards: DexCard[] = words.entries.map((entry, i) => {
    const source = raw.get(entry.speciesId);
    const record = {
      seen: source?.seen === true,
      caught: source?.caught === true,
      variant: source?.variant === true,
      night: source?.night === true,
      weathers: source?.weathers ?? [],
      bred: source?.bred === true,
    };
    const tiers = dexTierViews(entry.speciesId, record);
    return {
      speciesId: entry.speciesId,
      number: i + 1,
      label: entry.label,
      state: entry.state,
      detail: entry.detail,
      where: source?.where ?? "",
      hint: entry.state === "seen" ? (source?.hint ?? "") : "",
      biomes: biomesOf(entry.speciesId),
      rarity: rarityOf(entry.speciesId),
      types: entry.state === "unseen" ? [] : speciesTypeIds(entry.speciesId),
      tiers,
      tiersDone: tiers.filter((tier) => tier.done).length,
      timesSeen: source?.timesSeen ?? 0,
      timesCaught: source?.timesCaught ?? 0,
      owned: source?.owned ?? 0,
    };
  });
  const caught = cards.filter((card) => card.state === "caught").length;
  const seen = cards.filter((card) => card.state !== "unseen").length;
  const total = dex.total > 0 ? dex.total : cards.length;
  const titles: DexTitlePlate[] = (dex.titles ?? []).map((title, i) => ({
    biome: title.biome,
    title: title.title,
    description: title.description,
    caught: title.caught.length,
    total: title.total,
    earned: title.earned,
    line: words.titles[i] ?? "",
  }));
  const earned = titles.filter((title) => title.earned).length;
  const bits = [`${seen} seen`];
  if (titles.length > 0) {
    bits.push(
      earned === 0 ? "no titles yet" : earned === 1 ? "1 title earned" : `${earned} titles earned`,
    );
  }
  return {
    loaded: true,
    headline: `${caught} of ${total} kinds caught`,
    subline: bits.join(" · "),
    caught,
    seen,
    total,
    cards,
    titles,
    empty: caught === 0 ? DEX_NOTHING_YET : "",
  };
}

function speciesTypeIds(speciesId: CreatureSpeciesId): string[] {
  return speciesTypeChips(speciesId).map((chip) => chip.id);
}

export function filterDexCards(cards: readonly DexCard[], filters: DexFilters): DexCard[] {
  return cards.filter(
    (card) =>
      (filters.biome === "all" || card.biomes.includes(filters.biome)) &&
      (filters.type === "all" || card.types.includes(filters.type)) &&
      (filters.rarity === "all" || card.rarity === filters.rarity) &&
      (filters.state === "all" || card.state === filters.state),
  );
}

/** "Showing 9 of 50 kinds" or "All 50 kinds". */
export function dexShowingText(shown: number, total: number): string {
  if (shown === total) return `All ${total} kinds`;
  if (shown === 0) return "No kinds match these filters.";
  return `Showing ${shown} of ${total} kinds`;
}

export const RARITY_WORDS: Readonly<Record<RarityTier, string>> = {
  common: "Common",
  uncommon: "Uncommon",
  rare: "Rare",
};

const STATE_WORDS: Readonly<Record<DexStateFilter, string>> = {
  all: "All",
  caught: "Caught",
  seen: "Seen only",
  unseen: "Not met",
};

// --- DOM -------------------------------------------------------------------

export interface DexTabHooks {
  /** Opens the side panel; resolves to plain feedback for the status line. */
  openPanel: () => Promise<string>;
  /** Switches to the Team tab with this kind highlighted. */
  showOnTeam: (speciesId: CreatureSpeciesId) => void;
  /** Reloads the dex from the server. */
  retry: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label: string, className = ""): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  return node;
}

function tierPips(card: DexCard): HTMLElement {
  const row = el("span", "dex-pips");
  row.setAttribute("aria-label", `${card.tiersDone} of ${card.tiers.length} tiers`);
  for (const tier of card.tiers) {
    const pip = el("i", tier.done ? "dex-pip is-done" : "dex-pip");
    pip.dataset.tier = tier.id;
    pip.title = tier.done ? tier.label : `${tier.label}: ${tier.hint}`;
    row.append(pip);
  }
  return row;
}

function cardArt(card: DexCard, scale: number): HTMLElement {
  const frame = el("span", `dex-art is-${card.state}`);
  frame.append(creatureArt({ speciesId: card.speciesId }, scale));
  return frame;
}

function dexNumber(n: number): string {
  return `#${String(n).padStart(3, "0")}`;
}

function renderCard(card: DexCard, onOpen: (card: DexCard) => void): HTMLElement {
  const item = el("li", `dex-card is-${card.state}`);
  item.dataset.dexSpecies = card.speciesId;
  item.dataset.state = card.state;
  const press = button("", "dex-card-btn");
  press.setAttribute(
    "aria-label",
    card.state === "unseen"
      ? `${dexNumber(card.number)}, not met yet`
      : `${card.label}, ${card.state === "caught" ? "caught" : "seen"}`,
  );
  const head = el("span", "dex-card-head");
  head.append(el("span", "dex-no", dexNumber(card.number)));
  if (card.rarity) {
    const badge = el("span", `dex-rarity is-${card.rarity}`, RARITY_WORDS[card.rarity]);
    head.append(badge);
  }
  const name = el("span", "dex-name", card.label);
  press.append(head, cardArt(card, 2), name);
  if (card.types.length > 0) {
    press.append(renderTypeChips(speciesTypeChips(card.speciesId)));
  } else {
    press.append(el("span", "dex-types-hidden", "Type unknown"));
  }
  press.append(tierPips(card));
  if (card.owned > 0) {
    press.append(
      el("span", "dex-owned", card.owned === 1 ? "1 on your team" : `${card.owned} on your team`),
    );
  }
  press.addEventListener("click", () => {
    item.classList.remove("is-pressed");
    void item.offsetWidth;
    item.classList.add("is-pressed");
    onOpen(card);
  });
  item.append(press);
  return item;
}

function renderPlate(plate: DexTitlePlate, active: boolean, onPick: () => void): HTMLElement {
  const item = el(
    "li",
    `dex-title${plate.earned ? " is-earned" : ""}${active ? " is-active" : ""}`,
  );
  item.dataset.titleBiome = plate.biome;
  const press = button("", "dex-title-btn");
  press.setAttribute("aria-pressed", String(active));
  press.title = plate.earned
    ? plate.description
    : `Catch every ${BIOMES[plate.biome].name} kind to earn it.`;
  const banner = el("span", "dex-title-banner");
  banner.append(pixelArt(BIOME_ART[plate.biome], "biome"));
  const words = el("span", "dex-title-words");
  words.append(
    el("span", "dex-title-name", plate.title),
    el(
      "span",
      "dex-title-progress",
      plate.earned
        ? `Earned · ${BIOMES[plate.biome].name}`
        : `${BIOMES[plate.biome].name} · ${plate.caught} of ${plate.total} caught`,
    ),
  );
  const bar = el("span", "dex-title-bar");
  const fill = el("i");
  fill.style.width = `${plate.total > 0 ? Math.round((plate.caught / plate.total) * 100) : 0}%`;
  bar.append(fill);
  press.append(banner, words, bar);
  press.addEventListener("click", onPick);
  item.append(press);
  return item;
}

function chipGroup<T extends string>(
  label: string,
  options: readonly { value: T; text: string }[],
  current: T,
  onPick: (value: T) => void,
): HTMLElement {
  const group = el("div", "dex-filter");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  group.append(el("span", "dex-filter-label", label));
  for (const option of options) {
    const chip = button(option.text, "dex-chip");
    chip.dataset.value = option.value;
    chip.setAttribute("aria-pressed", String(option.value === current));
    chip.addEventListener("click", () => onPick(option.value));
    group.append(chip);
  }
  return group;
}

/** The Dex tab: renders the model into `host` and keeps its own filter state. */
export function createDexTab(host: HTMLElement, hooks: DexTabHooks) {
  let model: DexGridModel | null = null;
  let filters: DexFilters = { ...NO_FILTERS };
  let openSpecies: CreatureSpeciesId | null = null;
  let lastOpener: HTMLElement | null = null;

  const status = el("p", "dex-status");
  status.dataset.dexStatus = "";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  function say(text: string): void {
    status.textContent = text;
    status.classList.remove("is-flash");
    void status.offsetWidth;
    status.classList.add("is-flash");
  }

  function setFilters(next: Partial<DexFilters>, note?: string): void {
    filters = { ...filters, ...next };
    draw();
    const shown = model ? filterDexCards(model.cards, filters).length : 0;
    say(
      note
        ? `${note} · ${dexShowingText(shown, model?.cards.length ?? 0)}`
        : dexShowingText(shown, model?.cards.length ?? 0),
    );
  }

  function emptyCard(title: string, body: string, action?: HTMLElement): HTMLElement {
    const box = el("div", "dex-empty");
    box.dataset.dexEmpty = "";
    const art = el("span", "dex-empty-art");
    for (const speciesId of ["bognewt", "glowmoth", "reef-puffer"] as const) {
      const frame = el("span", "dex-art is-unseen");
      frame.append(creatureArt({ speciesId }, 2));
      art.append(frame);
    }
    box.append(art, el("h3", "", title), el("p", "", body));
    if (action) box.append(action);
    return box;
  }

  function openPanelButton(): HTMLButtonElement {
    const open = button("Open the side panel", "dex-action");
    open.dataset.action = "open-panel";
    open.addEventListener("click", () => void hooks.openPanel().then(say));
    return open;
  }

  function drawHeader(): HTMLElement {
    const header = el("header", "dex-header");
    const words = el("div", "dex-heading");
    words.append(el("h2", "", "Dex"));
    if (model?.loaded) {
      const count = el("p", "dex-count");
      count.dataset.dexCount = "";
      const big = el("strong", "", String(model.caught));
      count.append(big, ` of ${model.total} kinds caught`);
      words.append(count, el("p", "dex-sub", model.subline));
      const meter = el("div", "dex-meter");
      meter.setAttribute("role", "progressbar");
      meter.setAttribute("aria-valuemin", "0");
      meter.setAttribute("aria-valuemax", String(model.total));
      meter.setAttribute("aria-valuenow", String(model.caught));
      meter.setAttribute("aria-label", model.headline);
      const seenFill = el("i", "is-seen");
      seenFill.style.width = `${model.total ? (model.seen / model.total) * 100 : 0}%`;
      const caughtFill = el("i", "is-caught");
      caughtFill.style.width = `${model.total ? (model.caught / model.total) * 100 : 0}%`;
      meter.append(seenFill, caughtFill);
      header.append(words, meter);
    } else {
      words.append(el("p", "dex-sub", "Every kind of creature you meet across the six biomes."));
      header.append(words);
    }
    return header;
  }

  function drawFilters(): HTMLElement {
    const bar = el("div", "dex-filters");
    bar.dataset.dexFilters = "";
    bar.append(
      chipGroup<BiomeId | "all">(
        "Biome",
        [
          { value: "all", text: "All" },
          ...BIOME_ORDER.map((id) => ({ value: id, text: BIOMES[id].name })),
        ],
        filters.biome,
        (biome) => setFilters({ biome }),
      ),
      chipGroup<RarityTier | "all">(
        "Rarity",
        [
          { value: "all", text: "All" },
          { value: "common", text: "Common" },
          { value: "uncommon", text: "Uncommon" },
          { value: "rare", text: "Rare" },
        ],
        filters.rarity,
        (rarity) => setFilters({ rarity }),
      ),
      chipGroup<DexStateFilter>(
        "Progress",
        (["all", "caught", "seen", "unseen"] as const).map((value) => ({
          value,
          text: STATE_WORDS[value],
        })),
        filters.state,
        (state) => setFilters({ state }),
      ),
    );
    // Types: only the types of kinds already met (no spoilers).
    const known = new Map<string, string>();
    for (const card of model?.cards ?? []) {
      if (card.types.length === 0) continue;
      for (const chip of speciesTypeChips(card.speciesId)) known.set(chip.id, chip.name);
    }
    const typeGroup = el("label", "dex-filter dex-type-filter");
    typeGroup.append(el("span", "dex-filter-label", "Type"));
    const select = el("select", "dex-select");
    select.dataset.dexType = "";
    const any = el("option", "", known.size > 0 ? "Any type" : "Meet a creature first");
    any.value = "all";
    select.append(any);
    for (const [id, name] of [...known].sort((a, b) => a[1].localeCompare(b[1]))) {
      const option = el("option", "", name);
      option.value = id;
      select.append(option);
    }
    select.value = known.has(filters.type) ? filters.type : "all";
    select.disabled = known.size === 0;
    select.addEventListener("change", () => setFilters({ type: select.value }));
    typeGroup.append(select);
    bar.append(typeGroup);
    const active = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);
    const clear = button("Clear filters", "dex-clear");
    clear.dataset.action = "clear-filters";
    clear.disabled = !active;
    clear.addEventListener("click", () => setFilters({ ...NO_FILTERS }, "Filters cleared"));
    bar.append(clear);
    return bar;
  }

  function drawTitles(): HTMLElement | null {
    if (!model || model.titles.length === 0) return null;
    const section = el("section", "dex-titles");
    section.dataset.dexTitles = "";
    section.append(el("h3", "", "Biome titles"));
    section.append(
      el(
        "p",
        "dex-sub",
        "Catch every kind in a biome to earn its title. Tap one to see its kinds.",
      ),
    );
    const list = el("ul", "dex-title-list");
    for (const plate of model.titles) {
      const active = filters.biome === plate.biome;
      list.append(
        renderPlate(plate, active, () =>
          setFilters(
            { biome: active ? "all" : plate.biome },
            active ? "Showing every biome" : `${BIOMES[plate.biome].name} kinds`,
          ),
        ),
      );
    }
    section.append(list);
    return section;
  }

  function drawGrid(): HTMLElement {
    const cards = model ? filterDexCards(model.cards, filters) : [];
    if (cards.length === 0) {
      const none = el("div", "dex-none");
      none.append(el("p", "", "No kinds match these filters."));
      const clear = button("Clear filters", "dex-action");
      clear.addEventListener("click", () => setFilters({ ...NO_FILTERS }, "Filters cleared"));
      none.append(clear);
      return none;
    }
    const grid = el("ul", "dex-grid");
    grid.dataset.dexGrid = "";
    for (const card of cards) {
      grid.append(
        renderCard(card, (picked) => {
          lastOpener = document.activeElement as HTMLElement | null;
          openDetail(picked.speciesId);
        }),
      );
    }
    return grid;
  }

  function closeDetail(): void {
    openSpecies = null;
    host.querySelector("[data-dex-detail]")?.remove();
    lastOpener?.focus?.();
  }

  function openDetail(speciesId: CreatureSpeciesId): void {
    if (!model) return;
    const visible = filterDexCards(model.cards, filters);
    const index = visible.findIndex((card) => card.speciesId === speciesId);
    const card = visible[index] ?? model.cards.find((c) => c.speciesId === speciesId);
    if (!card) return;
    openSpecies = speciesId;
    host.querySelector("[data-dex-detail]")?.remove();
    const overlay = el("div", "dex-detail-backdrop");
    overlay.dataset.dexDetail = card.speciesId;
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeDetail();
    });
    const sheet = el("article", `dex-detail is-${card.state}`);
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", card.state === "unseen" ? "Unknown kind" : card.label);
    const close = button("×", "dex-detail-close");
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", closeDetail);
    const nav = el("div", "dex-detail-nav");
    const prev = button("‹", "dex-step");
    prev.setAttribute("aria-label", "Previous kind");
    const next = button("›", "dex-step");
    next.setAttribute("aria-label", "Next kind");
    prev.disabled = index <= 0;
    next.disabled = index < 0 || index >= visible.length - 1;
    prev.addEventListener("click", () => {
      const to = visible[index - 1];
      if (to) openDetail(to.speciesId);
    });
    next.addEventListener("click", () => {
      const to = visible[index + 1];
      if (to) openDetail(to.speciesId);
    });
    nav.append(prev, el("span", "dex-no", dexNumber(card.number)), next);

    const top = el("div", "dex-detail-top");
    const stage = el("div", "dex-stage");
    const home = card.biomes[0];
    if (home) stage.dataset.biome = home;
    stage.append(cardArt(card, 4));
    const facts = el("div", "dex-detail-facts");
    facts.append(el("h3", "", card.label));
    if (card.types.length > 0) facts.append(renderTypeChips(speciesTypeChips(card.speciesId)));
    const tags = el("p", "dex-tags");
    if (card.rarity)
      tags.append(el("span", `dex-rarity is-${card.rarity}`, RARITY_WORDS[card.rarity]));
    for (const biome of card.biomes) tags.append(el("span", "dex-biome-tag", BIOMES[biome].name));
    facts.append(tags);
    const state =
      card.state === "caught"
        ? `Caught ${card.timesCaught} ${card.timesCaught === 1 ? "time" : "times"} · seen ${card.timesSeen}`
        : card.state === "seen"
          ? `Seen ${card.timesSeen} ${card.timesSeen === 1 ? "time" : "times"} · not caught yet`
          : "Not met yet. Its name shows once you meet one.";
    facts.append(el("p", "dex-detail-state", state));
    top.append(stage, facts);

    const where = el("section", "dex-where");
    where.append(el("h4", "", "Where to find it"));
    if (card.hint) {
      const hint = el("p", "dex-hint", card.hint);
      hint.dataset.dexHint = "";
      where.append(hint);
    }
    where.append(
      el("p", "", card.where || "No sightings reported today. Try again after the next hour."),
    );

    const tiers = el("section", "dex-tiers");
    tiers.append(el("h4", "", `Tiers · ${card.tiersDone} of ${card.tiers.length}`));
    const list = el("ol", "dex-tier-list");
    for (const tier of card.tiers) {
      const row = el("li", tier.done ? "is-done" : "");
      row.dataset.tier = tier.id;
      const mark = el("i", tier.done ? "dex-pip is-done" : "dex-pip");
      const label =
        tier.id === "weathers" && tier.total > 0
          ? `${tier.label} ${tier.progress}/${tier.total}`
          : tier.label;
      row.append(mark, el("strong", "", label), el("span", "", tier.done ? "Done" : tier.hint));
      list.append(row);
    }
    tiers.append(list);

    const actions = el("div", "dex-detail-actions");
    if (card.owned > 0) {
      const team = button(
        card.owned === 1 ? "See it on your team" : `See all ${card.owned} on your team`,
        "dex-action",
      );
      team.dataset.action = "show-on-team";
      team.addEventListener("click", () => {
        closeDetail();
        hooks.showOnTeam(card.speciesId);
      });
      actions.append(team);
    } else if (card.state !== "caught") {
      actions.append(el("p", "dex-sub", "Catch one to add it to your team."));
    }
    sheet.append(close, nav, top, where, tiers, actions);
    overlay.append(sheet);
    host.append(overlay);
    close.focus();
  }

  function draw(): void {
    const keepDetail = openSpecies;
    host.replaceChildren();
    host.append(drawHeader());
    if (!model) {
      const loading = el("p", "dex-loading", "Opening your dex…");
      loading.dataset.dexLoading = "";
      host.append(loading);
      return;
    }
    if (!model.loaded) {
      host.append(emptyCard(DEX_SIGNED_OUT_TITLE, DEX_SIGNED_OUT_BODY, openPanelButton()), status);
      return;
    }
    if (model.empty) {
      host.append(emptyCard("Your dex is waiting", model.empty, openPanelButton()));
    }
    const titles = drawTitles();
    host.append(drawFilters(), status, drawGrid());
    if (titles) host.append(titles);
    if (keepDetail) openDetail(keepDetail);
  }

  host.addEventListener("keydown", (event) => {
    if (!openSpecies) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeDetail();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const step = host.querySelector<HTMLButtonElement>(
        `.dex-detail-nav .dex-step:${event.key === "ArrowLeft" ? "first-child" : "last-child"}`,
      );
      if (step && !step.disabled) {
        event.preventDefault();
        step.click();
      }
    }
  });

  return {
    /** Shows the "Opening your dex…" line while the dex loads. */
    loading(): void {
      model = null;
      draw();
    },
    show(dex: DexResponse | null): void {
      const first = model === null || !model.loaded;
      model = dexGridModel(dex);
      draw();
      if (first && model.loaded)
        say(dexShowingText(filterDexCards(model.cards, filters).length, model.cards.length));
    },
    error(message: string): void {
      model = null;
      host.replaceChildren(drawHeader());
      const retry = button("Try again", "dex-action");
      retry.dataset.action = "retry";
      retry.addEventListener("click", () => hooks.retry());
      host.append(emptyCard("Your dex didn't load", message, retry));
    },
    get model(): DexGridModel | null {
      return model;
    },
  };
}

export type DexTab = ReturnType<typeof createDexTab>;

/** Plain label for the tab counter ("4/50"), or "" before the dex loads. */
export function dexTabBadge(model: DexGridModel | null): string {
  return model?.loaded ? `${model.caught}/${model.total}` : "";
}
