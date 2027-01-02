// The den info card on the Hub map (ADR-0044): HTML next to the selected
// lair, wired to the existing Scout and Challenge actions (ADR-0021, ADR-0031).
// It shows a site's domain only when the device already knows it (a curated
// site, or the player's own current tab: "only you see this").
import { ACTION_COSTS, BIOMES, type BiomeId, TRIBES, type TribeId } from "@wildweb/shared";
import {
  type ApiClient,
  type ChallengeResult,
  type Creature,
  type DenBattleResult,
  isDefiniteRefusal,
  type ScoutResult,
} from "../api";
import { BIOME_ART, pixelArt, TRIBE_ART } from "../art";
import {
  battleTextLines,
  canChallengeDen,
  challengeChoices,
  isValidAnyBattleLog,
  newRequestId,
  togglePick,
} from "../battle-replay";
import { type Scene, sceneFromLog } from "../battle-scene";
import { battleSummaryLines, renderBattleSummary } from "../battle-summary-view";
import { denStoryLine, guardNamesLine } from "../den-story";
import { friendlyError } from "../error-copy";
import {
  type VillageFavourCardView,
  type VillageFavourProfile,
  villageFavourCardView,
} from "../village-favour-card";
import type { AtlasSelection } from "./atlas-view";
import { createReplayView } from "./battle-replay-view";

export interface CardDeps {
  api: () => ApiClient | null;
  signedIn: () => Promise<boolean>;
  /** Called after an action changed den ownership, so the map refreshes. */
  onChanged: () => void;
}

export interface CardView {
  key: string | null;
  biome: BiomeId;
  title: string;
  /** The site line and whether it is private to this device. */
  site: { text: string; private: boolean } | null;
  owner: TribeId | null;
  /** True for a den the API can scout or challenge from here. */
  actionable: boolean;
  /**
   * What an action names (ADR-0043): the site's domain, known on this device
   * only for curated sites and the player's own sites. Wild dens of other
   * players' sites can be acted on only by visiting them.
   */
  actionSite: string | null;
  note: string | null;
}

/** What the card shows for a selection. Pure, so it is unit tested. */
export function cardView(sel: AtlasSelection, hereDomain: string | null): CardView {
  if (sel.kind === "hamlet")
    return {
      key: null,
      biome: sel.place.biome,
      title: sel.place.name,
      site: null,
      owner: null,
      actionable: false,
      actionSite: null,
      note: "A hamlet of wild lairs nobody holds. Dens on sites you visit in this biome appear around here.",
    };
  if (sel.kind === "here")
    return {
      key: sel.key,
      biome: sel.biome,
      title: "You are here",
      site: hereDomain ? { text: hereDomain, private: sel.key.startsWith("wilds:") } : null,
      owner: null,
      actionable: hereDomain !== null,
      actionSite: hereDomain,
      note: null,
    };
  const curated = !sel.key.startsWith("wilds:");
  const own = sel.domain ?? null;
  const actionSite = curated ? sel.key : own;
  return {
    key: sel.key,
    biome: sel.biome,
    title: sel.name,
    site: curated ? { text: sel.key, private: false } : own ? { text: own, private: true } : null,
    owner: sel.tribe,
    actionable: actionSite !== null,
    actionSite,
    note:
      actionSite !== null
        ? null
        : "A wild den. Its site stays secret: only players who visit it know which one it is. Visit the site to scout or challenge it.",
  };
}

export interface LastBattleView {
  title: string;
  /** Up to three plain-words lines (ADR-0172); empty keeps the text log only. */
  summary: string[];
  lines: string[];
  /** The animated replay's scene (ADR-0069), from a v1 or v2 log. */
  scene: Scene;
}

/**
 * The trophy line a den's new holder gets after a flip (ADR-0155): how many
 * times the den has changed hands. Null before the first flip or on older servers.
 */
export function trophyLine(flipCount: number | null | undefined): string | null {
  if (typeof flipCount !== "number" || !Number.isFinite(flipCount) || flipCount < 1) {
    return null;
  }
  const n = Math.floor(flipCount);
  return `Trophy: this den has changed hands ${n} ${n === 1 ? "time" : "times"}.`;
}

/** Text view of a stored battle for the den card (ADR-0105, v2 logs ADR-0069). Pure. */
export function lastBattleView(result: DenBattleResult): LastBattleView | null {
  const scene = sceneFromLog(result.log);
  if (!scene || !isValidAnyBattleLog(result.log)) {
    return null;
  }
  const attacker = TRIBES[result.attackerTribe]?.name ?? result.attackerTribe;
  const defender = TRIBES[result.defenderTribe]?.name ?? result.defenderTribe;
  return {
    title: result.flipped
      ? `${attacker} took the den from ${defender}.`
      : `${defender} held the den against ${attacker}.`,
    summary: battleSummaryLines(result.summary),
    lines: battleTextLines(result.log),
    scene,
  };
}

export interface DenCardPlacement {
  left: number;
  top: number;
  /** Card width in px; mirrors the hub.css width rules. */
  width: number;
  /** Tallest the card may grow before it scrolls; mirrors hub.css. */
  maxHeight: number;
  /** True when the card sits left of the den (tail on its right). */
  flip: boolean;
  /** True below 560px: the card docks to the bottom as a sheet. */
  sheet: boolean;
}

/**
 * Where the den card sits for a den tapped at (x, y) on a map of `bounds`
 * (task #124, ADR-0610). Pure, so it is unit tested. The card is 360px wide
 * at most and always clamped inside the map with a 12px margin; below 560px
 * it docks to the bottom as a sheet spanning the map width. A card taller
 * than the map (formation picker + battle replay) is capped by maxHeight
 * and scrolls (hub.css), so its top is placed for the capped height.
 */
export function denCardPlacement(
  x: number,
  y: number,
  bounds: { width: number; height: number },
  cardHeight: number,
): DenCardPlacement {
  const margin = 12;
  const sheet = bounds.width < 560;
  const width = sheet
    ? Math.max(0, bounds.width - 2 * margin)
    : Math.min(360, Math.max(0, bounds.width - 2 * margin));
  const maxHeight = Math.max(0, bounds.height - 72);
  const shown = Math.min(Math.max(0, cardHeight), maxHeight);
  if (sheet) {
    return {
      left: margin,
      top: Math.max(0, bounds.height - margin - shown),
      width,
      maxHeight,
      flip: false,
      sheet,
    };
  }
  const flip = x + 40 + width > bounds.width - 90;
  const left = Math.min(
    Math.max(flip ? x - width - 40 : x + 40, margin),
    Math.max(margin, bounds.width - margin - width),
  );
  const lowestTop = Math.max(0, bounds.height - margin - shown);
  const top = Math.min(Math.max(y - 130, Math.min(60, lowestTop)), lowestTop);
  return { left, top, width, maxHeight, flip, sheet };
}

type BattleState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "shown"; view: LastBattleView }
  | { status: "error"; text: string };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createDenCard(root: HTMLElement, deps: CardDeps) {
  let current: { sel: AtlasSelection; view: CardView } | null = null;
  let scout: ScoutResult | null = null;
  // Village favour row (task #30): server state, gated to day 3+ with a tribe.
  let favourView: VillageFavourCardView | null = null;
  let favourProfile: VillageFavourProfile | null = null;
  let favourLoad = 0;
  let busy = false;
  let message: string | null = null;
  let challengeSummary: string[] = [];
  let battle: BattleState = { status: "idle" };
  let replay: { root: HTMLElement; destroy(): void } | null = null;
  const dropReplay = () => {
    replay?.destroy();
    replay = null;
  };
  let picker: {
    creatures: Creature[];
    selected: string[];
    requestId: string | null;
    myTribe: TribeId | null;
  } | null = null;
  // Last map point the card was placed at, so a re-render that grows the
  // card (picker, replay) re-docks it instead of running off the bottom.
  let placed: { x: number; y: number; bounds: { width: number; height: number } } | null = null;

  function applyPlace(): void {
    if (root.hidden || !placed) return;
    const { x, y, bounds } = placed;
    // Sheet width changes the card's height, so set the class before
    // measuring; the placement itself is the pure denCardPlacement.
    root.classList.toggle("sheet", bounds.width < 560);
    const p = denCardPlacement(x, y, bounds, root.offsetHeight);
    root.classList.toggle("flip", p.flip);
    root.dataset.cardSheet = String(p.sheet);
    root.style.left = `${Math.round(p.left)}px`;
    root.style.top = `${Math.round(p.top)}px`;
  }

  // Content can grow after placement without a re-render (the signed-out
  // note appends async; fonts and the replay canvas settle late). A short
  // bottom sheet docked for its old height would then hang off the bottom,
  // so any size change re-places. applyPlace only moves the card, so this
  // cannot loop.
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => applyPlace()).observe(root);
  }

  function close(): void {
    current = null;
    placed = null;
    favourView = null;
    favourLoad++;
    battle = { status: "idle" };
    dropReplay();
    root.hidden = true;
    root.replaceChildren();
  }

  async function loadBattle(): Promise<void> {
    const api = deps.api();
    const key = current?.view.key ?? null;
    if (!key || !api || busy) return;
    busy = true;
    battle = { status: "loading" };
    render();
    try {
      const result = await api.getDenBattle(key);
      if (current?.view.key === key) {
        const view = lastBattleView(result);
        dropReplay();
        if (view) replay = createReplayView(view.scene, current.view.biome, { lines: view.lines });
        battle = view
          ? { status: "shown", view }
          : { status: "error", text: "That didn't work. Try again in a moment." };
      }
    } catch (error) {
      if (current?.view.key === key) {
        battle = { status: "error", text: friendlyError(error).text };
      }
    }
    busy = false;
    render();
  }

  /**
   * Reads the village favour for the open card. The day-3/tribe gate is
   * checked from the profile first, so the site is only named to the server
   * when the row will actually show (ADR-0043). Any failure hides the row:
   * favour is standing, never a blocker for Scout or Challenge.
   */
  async function loadFavour(view: CardView): Promise<void> {
    const api = deps.api();
    if (!view.actionSite || !api) return;
    const load = ++favourLoad;
    try {
      if (!(await deps.signedIn())) return;
      const me = await api.getMe();
      if (load !== favourLoad || current?.view !== view) return;
      favourProfile = me.profile
        ? { tribeId: me.profile.tribeId, hatchedAt: me.profile.hatchedAt }
        : null;
      const gate = villageFavourCardView(
        { week: 0, leader: null, leaderPoints: 0, total: 0 },
        favourProfile,
        Date.now(),
      );
      if (!gate) return;
      const favour = await api.getVillageFavour(view.actionSite);
      if (load !== favourLoad || current?.view !== view) return;
      favourView = villageFavourCardView(favour, favourProfile, Date.now());
      if (favourView) render();
    } catch {
      // Signed out, offline or an older server: no favour row.
    }
  }

  async function doScout(): Promise<void> {
    const api = deps.api();
    if (!current?.view.actionSite || !api || busy) return;
    busy = true;
    message = null;
    render();
    try {
      scout = await api.scout(current.view.actionSite);
      // Scout credits +1 favour (ADR-0547); refresh the row from its answer.
      if (scout.favour) {
        favourView = villageFavourCardView(scout.favour, favourProfile, Date.now()) ?? favourView;
      }
      if (scout.egg) message = "You found an egg while scouting!";
    } catch (error) {
      message = friendlyError(error).text;
    }
    busy = false;
    render();
  }

  async function openPicker(): Promise<void> {
    const api = deps.api();
    if (!current?.view.actionSite || !api || busy) return;
    busy = true;
    render();
    try {
      const me = await api.getMe();
      const myTribe = me.profile?.tribeId ?? null;
      const owner = scout?.ownerTribe ?? current.view.owner;
      if (!canChallengeDen(myTribe, owner)) {
        message =
          owner === null
            ? "Nobody holds this den yet. Visit the site and guard it from the side panel."
            : "Your tribe holds this den.";
        picker = null;
      } else
        picker = {
          creatures: challengeChoices(me.creatures, Date.now()),
          selected: [],
          requestId: null,
          myTribe,
        };
    } catch (error) {
      message = friendlyError(error).text;
    }
    busy = false;
    render();
  }

  async function attack(): Promise<void> {
    const api = deps.api();
    if (!current?.view.actionSite || !api || !picker || picker.selected.length === 0 || busy)
      return;
    busy = true;
    picker.requestId ??= newRequestId();
    render();
    try {
      const result: ChallengeResult = await api.challenge(
        current.view.actionSite,
        [...picker.selected],
        picker.requestId,
      );
      const won = result.winner === "attacker";
      const trophy = result.flipped ? trophyLine(result.flipCount) : null;
      message = won
        ? result.flipped
          ? `Victory! The den is now ${TRIBES[result.ownerTribe].name}.${trophy ? ` ${trophy}` : ""}`
          : "Victory! The guards fell back."
        : "Defeat. Your creatures are resting now.";
      challengeSummary = battleSummaryLines(result.summary);
      if (current.view) current.view.owner = result.ownerTribe;
      picker = null;
      deps.onChanged();
    } catch (error) {
      message = friendlyError(error).text;
      // Only a definite refusal ends the attempt; an ambiguous failure keeps
      // the id so a retry replays instead of fighting twice (ADR-0712).
      if (picker && isDefiniteRefusal(error)) picker.requestId = null;
    }
    busy = false;
    render();
  }

  function render(): void {
    if (!current) return;
    const { view } = current;
    const owner = scout?.ownerTribe ?? view.owner;
    root.replaceChildren();
    root.hidden = false;
    root.dataset.cardKind = current.sel.kind;
    const hero = el("div", "hero");
    hero.style.backgroundImage = `url(${BIOME_ART[view.biome]})`;
    hero.append(el("span", "tag", `${BIOMES[view.biome].name} · ${BIOMES[view.biome].category}`));
    const closeBtn = el("button", "close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.addEventListener("click", close);
    hero.append(closeBtn);
    const body = el("div", "body");
    const title = el("div", "title");
    if (owner) title.append(pixelArt(TRIBE_ART[owner], "tribe"));
    const names = el("div");
    names.append(el("h2", undefined, view.title));
    if (view.site) {
      const site = el("div", "site", view.site.text);
      if (view.site.private) site.append(el("span", "lock", "only you see this"));
      names.append(site);
    }
    title.append(names);
    body.append(title);
    const held = el("div", "row");
    held.append(el("span", "k", "Held by"));
    const holder = el("span", "v", owner ? TRIBES[owner].name : "Nobody");
    if (owner) holder.style.color = TRIBES[owner].colour;
    held.append(holder);
    body.append(held);
    if (favourView) {
      const row = el("div", "row favour");
      row.dataset.villageFavour = favourView.leader ?? "none";
      if (favourView.colour) {
        const chip = el("span", "favour-chip");
        chip.style.background = favourView.colour;
        chip.setAttribute("aria-hidden", "true");
        row.append(chip);
      }
      row.append(el("span", "favour-line", favourView.line));
      body.append(row);
    }
    if (scout) {
      const st = el("div", "row");
      st.append(el("span", "k", "Den strength"));
      const bar = el("span", "bar2");
      const fill = el("i");
      fill.style.width = `${Math.max(0, Math.min(100, scout.strength))}%`;
      bar.append(fill);
      st.append(bar, el("span", "v", String(scout.strength)));
      body.append(st);
      const g = el("div", "row");
      g.append(el("span", "k", "Guards"), el("span", "v", String(scout.guards.length)));
      body.append(g);
      const story = denStoryLine(scout, Date.now());
      if (story) {
        const line = el("p", "row note", story);
        line.dataset.denStory = "";
        body.append(line);
      }
      const guardNames = guardNamesLine(scout.guards);
      if (guardNames) {
        const line = el("p", "row note", guardNames);
        line.dataset.guardNames = "";
        body.append(line);
      }
    }
    if (view.note) body.append(el("p", "row note", view.note));
    if (message) {
      const m = el("p", "row note", message);
      m.setAttribute("role", "status");
      body.append(m);
      const summary = renderBattleSummary(challengeSummary, "row note");
      if (summary) body.append(summary);
    }
    if (view.actionable) {
      if (picker) {
        const list = el("ul", "picker");
        if (picker.creatures.length === 0)
          list.append(el("li", "note", "No creatures can fight right now."));
        for (const c of picker.creatures) {
          const li = el("li");
          const label = el("label");
          const box = el("input");
          box.type = "checkbox";
          box.checked = picker.selected.includes(c.id);
          box.addEventListener("change", () => {
            if (!picker) return;
            picker.selected = togglePick(picker.selected, c.id);
            picker.requestId = null;
            render();
          });
          label.append(
            box,
            `${c.speciesId.replaceAll("-", " ")} · bite ${c.stats.bite} · vigor ${c.stats.vigor}`,
          );
          li.append(label);
          list.append(li);
        }
        body.append(list);
      }
      const btns = el("div", "btns");
      const challenge = el("button", "primary");
      challenge.type = "button";
      challenge.dataset.cardAction = picker ? "attack" : "challenge";
      challenge.append(picker ? `Attack (${picker.selected.length})` : "Challenge");
      const em = el("em", undefined, `${ACTION_COSTS.challenge}⚡`);
      challenge.append(em);
      const scoutBtn = el("button");
      scoutBtn.type = "button";
      scoutBtn.dataset.cardAction = "scout";
      scoutBtn.append("Scout", el("em", undefined, `${ACTION_COSTS.scout}⚡`));
      btns.append(challenge, scoutBtn);
      body.append(btns);
      void deps.signedIn().then((ok) => {
        const api = deps.api();
        const usable = ok && api !== null && !busy;
        challenge.disabled = !usable || (picker !== null && picker.selected.length === 0);
        scoutBtn.disabled = !usable;
        if (!ok && !body.querySelector("[data-signin-note]")) {
          const n = el("p", "row note", "Sign in from the side panel to scout and challenge.");
          n.dataset.signinNote = "";
          body.append(n);
        }
      });
      challenge.addEventListener("click", () => void (picker ? attack() : openPicker()));
      scoutBtn.addEventListener("click", () => void doScout());
    }
    if (view.key !== null) {
      const battleRow = el("div", "btns");
      const lastBattleBtn = el("button");
      lastBattleBtn.type = "button";
      lastBattleBtn.dataset.cardAction = "last-battle";
      lastBattleBtn.textContent = battle.status === "loading" ? "Loading…" : "Last battle";
      lastBattleBtn.disabled = busy || battle.status === "loading";
      lastBattleBtn.addEventListener("click", () => void loadBattle());
      battleRow.append(lastBattleBtn);
      body.append(battleRow);
      void deps.signedIn().then((ok) => {
        const api = deps.api();
        lastBattleBtn.disabled = !(ok && api !== null) || busy || battle.status === "loading";
        if (!ok && !body.querySelector("[data-signin-note]")) {
          const n = el("p", "row note", "Sign in from the side panel to scout and challenge.");
          n.dataset.signinNote = "";
          body.append(n);
        }
      });
    }
    if (battle.status === "shown") {
      const log = el("div");
      log.dataset.lastBattle = "shown";
      log.append(el("p", "row note", battle.view.title));
      // ORI's battle-summary lines mount above the replay (ADR-0069);
      // the replay root below is KAI's and stays the last battle element.
      const summary = renderBattleSummary(battle.view.summary, "row note");
      if (summary) log.append(summary);
      if (replay) log.append(replay.root);
      else for (const line of battle.view.lines) log.append(el("p", "row note", line));
      body.append(log);
    } else if (battle.status === "error") {
      const err = el("p", "row note", battle.text);
      err.dataset.lastBattle = "error";
      body.append(err);
    }
    root.append(hero, body, el("span", "tail"));
    applyPlace();
  }

  return {
    open(sel: AtlasSelection, hereDomain: string | null): void {
      current = { sel, view: cardView(sel, hereDomain) };
      scout = null;
      favourView = null;
      message = null;
      challengeSummary = [];
      picker = null;
      battle = { status: "idle" };
      dropReplay();
      render();
      void loadFavour(current.view);
    },
    close,
    /**
     * Places the card beside a screen point, flipping to the left near the
     * right edge and clamping inside the map; below 560px it docks as a
     * bottom sheet (task #124, denCardPlacement).
     */
    place(x: number, y: number, bounds: { width: number; height: number }): void {
      if (root.hidden) return;
      placed = { x, y, bounds };
      applyPlace();
    },
    selection: () => current?.sel ?? null,
  };
}
