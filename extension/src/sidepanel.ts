import "./sidepanel.css";
import {
  ACTION_COSTS,
  BIOMES,
  classifySite,
  denKeyFor,
  encounterSlot,
  type SiteInfo,
  SPECIES,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
} from "@wildweb/shared";
import {
  ApiError,
  type Creature,
  createApiClient,
  type DexResponse,
  type MeResponse,
  type Nudge,
  type ScoutResult,
} from "./api";
import { BIOME_ART, CREATURE_ART, pixelArt, TRIBE_ART } from "./art";
import { AuthError, chromeLaunchWebAuthFlow, createAuthManager, type OAuthProvider } from "./auth";
import { isSignInConfigured, isTurnstileConfigured, readExtensionConfig } from "./config";
import { badgeFor, loadDenSnapshot } from "./dens";
import {
  type AttemptOutcome,
  applyCatchToDex,
  attemptKey,
  catchErrorMessage,
  catchMessage,
  currentSpawn,
  dexRows,
  dexSummary,
  encounterView,
} from "./encounter";
import { applyHatch, guardChoices, type PanelStep, resolveStep } from "./flow";
import { createAuthStore, createChromeKeyValueStore } from "./session";
import { obtainTurnstileToken } from "./turnstile";

const config = readExtensionConfig();
const signInConfigured = isSignInConfigured(config);
const turnstileConfigured = isTurnstileConfigured(config);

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

const api = createApiClient({ apiUrl: config.apiUrl, auth });
const localStore = createChromeKeyValueStore(chrome.storage.local);

interface ActiveTab {
  tabId: number | null;
  hostname: string | null;
}

// Reads only the active tab's hostname, which activeTab grants after the player
// opens the panel. Nothing is sent anywhere until the player clicks an action.
export async function readActiveTab(): Promise<ActiveTab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = typeof tab?.id === "number" ? tab.id : null;
  if (!tab?.url) {
    return { tabId, hostname: null };
  }
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { tabId, hostname: null };
    }
    return { tabId, hostname: url.hostname || null };
  } catch {
    return { tabId, hostname: null };
  }
}

interface UiState {
  step: PanelStep;
  me: MeResponse | null;
  hostname: string | null;
  tabId: number | null;
  site: SiteInfo | null;
  /** The site's den key, computed on the device (hashed for wild sites, ADR-0027). */
  denKey: string | null;
  scout: ScoutResult | null;
  busy: boolean;
  message: string | null;
  nudge: Nudge | null;
  reveal: Creature | null;
  /** Positive feedback (catches); `message` stays for errors. */
  notice: string | null;
  dex: DexResponse | null;
  /** Spawns already tried this panel session, by `attemptKey`. */
  attempts: Map<string, AttemptOutcome>;
  /** Drives the catch animation on the encounter card. */
  catchAnim: "throw" | "caught" | "escaped" | null;
}

const state: UiState = {
  step: "signed-out",
  me: null,
  hostname: null,
  tabId: null,
  site: null,
  denKey: null,
  scout: null,
  busy: false,
  message: null,
  nudge: null,
  reveal: null,
  notice: null,
  dex: null,
  attempts: new Map(),
  catchAnim: null,
};

const REVEAL_STATS: Array<{ key: keyof Creature["stats"]; label: string }> = [
  { key: "vigor", label: "Vigor" },
  { key: "bite", label: "Bite" },
  { key: "guard", label: "Guard" },
  { key: "wits", label: "Wits" },
];

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return "Sign-in expired. Please sign in again.";
    }
    if (error.status === 429) {
      return "Too many requests. Wait a moment and try again.";
    }
    if (error.code === "turnstile_failed") {
      return "Human verification failed. Try again.";
    }
    if (error.code === "already_hatched") {
      return "Your starter has already hatched.";
    }
    if (error.code === "tribe_locked") {
      return "Your tribe is already locked in.";
    }
    if (error.code === "insufficient_energy") {
      return "Not enough energy yet. It refills 1 every 20 minutes.";
    }
    if (error.code === "post_cap") {
      return "You already have 3 creatures posted. Wait for a post to fade first.";
    }
    if (error.code === "creature_ko") {
      return "That creature is recovering and can't guard yet.";
    }
    if (error.code === "creature_posted") {
      return "That creature is already guarding another den.";
    }
    return error.message;
  }
  if (error instanceof AuthError) {
    return error.message;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

function handleError(error: unknown): void {
  state.message = describeError(error);
  if (error instanceof ApiError && error.status === 401) {
    state.step = "signed-out";
    state.me = null;
    state.nudge = null;
    state.reveal = null;
  }
}

async function withBusy(task: () => Promise<void>): Promise<void> {
  if (state.busy) {
    return;
  }
  state.busy = true;
  state.message = null;
  state.notice = null;
  render();
  try {
    await task();
  } catch (error) {
    handleError(error);
  } finally {
    state.busy = false;
    render();
  }
}

async function refreshMe(): Promise<void> {
  const me = await api.getMe();
  state.me = me;
  state.step = resolveStep(me);
  if (state.step !== "hatch") {
    state.nudge = null;
  }
  if (state.step === "home") {
    void loadDex();
  }
}

async function loadDex(): Promise<void> {
  try {
    state.dex = await api.getDex();
    render();
  } catch {
    // The dex is decoration around the main flow; a failed read leaves it hidden.
  }
}

function catchSpawn(slot: number): void {
  const denKey = state.denKey;
  if (!denKey) {
    return;
  }
  const key = attemptKey(denKey, slot);
  state.catchAnim = "throw";
  void withBusy(async () => {
    try {
      const result = await api.catchEncounter(denKey, slot);
      state.attempts.set(key, result.outcome);
      applyEnergy(result.energy, result.energyUpdatedAt);
      state.dex = applyCatchToDex(state.dex, result);
      if (result.creature && state.me) {
        state.me = { ...state.me, creatures: [...state.me.creatures, result.creature] };
      }
      state.notice = catchMessage(result);
      state.catchAnim = result.outcome;
    } catch (error) {
      state.catchAnim = null;
      const explained = error instanceof ApiError ? catchErrorMessage(error.code) : null;
      if (!explained || !(error instanceof ApiError)) {
        throw error;
      }
      if (error.code === "already_attempted" || error.code === "no_spawn") {
        state.attempts.set(key, "tried");
      }
      state.message = explained;
    }
  });
}

function signIn(provider: OAuthProvider): void {
  if (!signInConfigured) {
    return;
  }
  void withBusy(async () => {
    await auth.signIn(provider);
    await refreshMe();
  });
}

function completeSignup(): void {
  if (!turnstileConfigured) {
    return;
  }
  void withBusy(async () => {
    const token = await obtainTurnstileToken({
      apiUrl: config.apiUrl,
      siteKey: config.turnstileSiteKey,
      redirectUri: chrome.identity.getRedirectURL("turnstile"),
      launchWebAuthFlow: chromeLaunchWebAuthFlow,
    });
    if (!token) {
      throw new AuthError("Human verification was cancelled");
    }
    await api.completeSignup(token);
    await refreshMe();
  });
}

function pickTribe(tribeId: TribeId): void {
  void withBusy(async () => {
    const result = await api.pickTribe(tribeId);
    if (state.me) {
      state.me = { ...state.me, profile: result.profile };
    }
    state.nudge = result.nudge;
    state.step = resolveStep(state.me);
  });
}

function hatchStarter(): void {
  void withBusy(async () => {
    const { creature } = await api.hatchStarter();
    state.reveal = creature;
    state.me = applyHatch(state.me, creature);
    state.step = resolveStep(state.me);
    state.nudge = null;
  });
}

async function updateBadge(force = false): Promise<void> {
  if (state.tabId === null) {
    return;
  }
  const snapshot = config.apiUrl
    ? await loadDenSnapshot({
        store: localStore,
        fetchSnapshot: async () => (await api.getDenSnapshot()).dens,
        now: () => Date.now(),
        force,
      })
    : null;
  const badge = badgeFor(state.site, state.denKey, snapshot);
  await Promise.all([
    chrome.action.setBadgeText({ tabId: state.tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ tabId: state.tabId, color: badge.color }),
  ]);
}

function applyEnergy(energy: number, energyUpdatedAt: string): void {
  const profile = state.me?.profile;
  if (profile) {
    profile.energy = energy;
    profile.energyUpdatedAt = energyUpdatedAt;
  }
}

function scoutSite(): void {
  const denKey = state.denKey;
  if (!state.site || !denKey) {
    return;
  }
  void withBusy(async () => {
    const result = await api.scout(denKey);
    state.scout = result;
    applyEnergy(result.energy, result.energyUpdatedAt);
    if (result.egg) {
      state.message = `You found a ${SPECIES[result.egg.speciesId].name} egg!`;
    }
  });
}

function guardSite(creature: Creature): void {
  const site = state.site;
  const denKey = state.denKey;
  if (!site || !denKey) {
    return;
  }
  void withBusy(async () => {
    const result = await api.guard(denKey, creature.id);
    applyEnergy(result.energy, result.energyUpdatedAt);
    state.message = result.refreshed
      ? `${SPECIES[creature.speciesId].name}'s post here is refreshed.`
      : `${SPECIES[creature.speciesId].name} is now guarding ${site.domain}.`;
    await refreshMe();
    state.scout = await api.scout(denKey).catch(() => state.scout);
    await updateBadge(true).catch(() => undefined);
  });
}

function signOut(): void {
  void withBusy(async () => {
    await auth.signOut();
    state.me = null;
    state.nudge = null;
    state.reveal = null;
    state.step = "signed-out";
  });
}

function el(
  tag: string,
  options: { text?: string; className?: string; data?: Record<string, string> } = {},
): HTMLElement {
  const node = document.createElement(tag);
  if (options.text !== undefined) {
    node.textContent = options.text;
  }
  if (options.className) {
    node.className = options.className;
  }
  if (options.data) {
    for (const [key, value] of Object.entries(options.data)) {
      node.dataset[key] = value;
    }
  }
  return node;
}

function actionButton(
  label: string,
  data: Record<string, string>,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  Object.assign(node.dataset, data);
  node.disabled = disabled || state.busy;
  node.addEventListener("click", onClick);
  return node;
}

function signOutButton(): HTMLButtonElement {
  return actionButton("Sign out", { action: "signout" }, signOut);
}

function renderSignedOut(section: HTMLElement): void {
  section.append(
    el("p", {
      text: signInConfigured
        ? "Signed out. Sign in to start your tribe."
        : "Signed out. Sign-in is not configured in this build.",
      data: { status: "" },
    }),
  );
  const providers: Array<{ provider: OAuthProvider; label: string }> = [
    { provider: "google", label: "Sign in with Google" },
    { provider: "github", label: "Sign in with GitHub" },
  ];
  for (const { provider, label } of providers) {
    section.append(
      actionButton(label, { signin: provider }, () => signIn(provider), !signInConfigured),
    );
  }
  if (!signInConfigured) {
    section.append(
      el("p", {
        text: "Set VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY and VITE_API_URL when building the extension.",
        data: { note: "unconfigured" },
      }),
    );
  }
}

function renderSignup(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Almost there. Complete the human check to create your account.",
      data: { status: "" },
    }),
  );
  section.append(
    actionButton(
      "Verify and finish signup",
      { action: "signup" },
      completeSignup,
      !turnstileConfigured,
    ),
  );
  if (!turnstileConfigured) {
    section.append(
      el("p", {
        text: "Turnstile is not configured in this build (VITE_TURNSTILE_SITE_KEY).",
        data: { note: "turnstile-unconfigured" },
      }),
    );
  }
  section.append(signOutButton());
}

function renderTribe(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Pick your tribe. It is locked for the season.",
      data: { status: "" },
    }),
  );
  const list = el("div", { data: { tribeList: "" } });
  for (const id of TRIBE_IDS) {
    const tribe = TRIBES[id];
    const row = el("div", { className: "tribe-row", data: { tribeRow: id } });
    const emblem = pixelArt(TRIBE_ART[id], "tribe");
    emblem.style.borderColor = tribe.colour;
    row.append(emblem, el("span", { text: tribe.name }));
    row.append(actionButton(`Join ${tribe.name}`, { tribe: id }, () => pickTribe(id)));
    list.append(row);
  }
  section.append(list);
  section.append(
    el("p", {
      text: "The smallest-tribe nudge is revealed after you pick.",
      data: { nudgeNote: "" },
    }),
  );
  section.append(signOutButton());
}

function renderHatch(section: HTMLElement): void {
  section.append(
    el("p", {
      text: "Your tribe is locked in. Hatch your starter creature.",
      data: { status: "" },
    }),
  );
  if (state.nudge) {
    const nudge = state.nudge;
    const nudgeTribe = TRIBES[nudge.smallestTribe];
    const counts = TRIBE_IDS.map((id) => `${TRIBES[id].name} ${nudge.counts[id] ?? 0}`).join(" · ");
    section.append(
      el("p", {
        text: `Smallest tribe right now: ${nudgeTribe.name} (${counts}).`,
        data: { nudge: nudge.smallestTribe },
      }),
    );
  }
  section.append(actionButton("Hatch my starter", { action: "hatch" }, hatchStarter));
  section.append(signOutButton());
}

function renderHome(section: HTMLElement): void {
  const profile = state.me?.profile;
  const creature = state.me?.creatures[0];
  if (!profile) {
    return;
  }
  const tribeName = profile.tribeId ? TRIBES[profile.tribeId].name : "No tribe";
  const status = el("p", {
    text: `${profile.displayName} · ${tribeName}`,
    className: "with-art",
    data: { status: "" },
  });
  if (profile.tribeId) {
    status.prepend(pixelArt(TRIBE_ART[profile.tribeId], "tribe"));
  }
  section.append(status);
  section.append(el("p", { text: `Energy: ${profile.energy}`, data: { energy: "" } }));
  if (profile.smallestTribeBonus) {
    section.append(
      el("p", {
        text: "Smallest-tribe bonus: +1 starter care",
        data: { bonus: "" },
      }),
    );
  }
  section.append(renderSiteCard(profile.energy));
  const encounter = renderEncounter(profile.energy);
  if (encounter) {
    section.append(encounter);
  }
  if (creature) {
    const card = el("div", { className: "creature-card", data: { creature: creature.id } });
    const species = SPECIES[creature.speciesId];
    card.append(pixelArt(CREATURE_ART[creature.speciesId], "creature", 2));
    card.append(el("h2", { text: species.name }));
    card.append(el("p", { text: `Care ${creature.care} · ${creature.status}` }));
    card.append(
      el("p", {
        text: `Vigor ${creature.stats.vigor} · Bite ${creature.stats.bite} · Guard ${creature.stats.guard} · Wits ${creature.stats.wits}`,
      }),
    );
    section.append(card);
  }
  const roster = state.me?.creatures.length ?? 0;
  if (roster > 1) {
    section.append(
      el("p", { text: `Roster: ${roster} creatures`, data: { roster: String(roster) } }),
    );
  }
  section.append(renderDex());
  section.append(signOutButton());
}

function renderEncounter(energy: number): HTMLElement | null {
  const spawn = currentSpawn(state.me?.userId, state.site, state.denKey, Date.now());
  if (!spawn || !state.denKey) {
    return null;
  }
  const view = encounterView({
    spawn,
    energy,
    outcome: state.attempts.get(attemptKey(state.denKey, spawn.slot)) ?? null,
    busy: state.busy,
  });
  const card = el("div", {
    className: "encounter-card",
    data: { encounter: view.speciesId, rarity: view.rarity, anim: state.catchAnim ?? "idle" },
  });
  card.append(pixelArt(view.art, "creature", 2));
  card.append(el("h2", { text: view.title }));
  card.append(
    el("p", {
      text: `${view.rarityLabel} · ${view.oddsHint}`,
      className: `rarity rarity-${view.rarity}`,
    }),
  );
  if (view.outcome === null) {
    card.append(
      actionButton(
        view.catchLabel,
        { action: "catch" },
        () => catchSpawn(view.slot),
        !view.canCatch,
      ),
    );
  }
  if (view.note) {
    card.append(el("p", { text: view.note, data: { encounterNote: view.outcome ?? "info" } }));
  }
  return card;
}

function renderDex(): HTMLElement {
  const details = document.createElement("details");
  details.className = "dex";
  details.dataset.dex = "";
  details.append(el("summary", { text: dexSummary(state.dex) }));
  const rows = dexRows(state.dex);
  if (rows.length === 0) {
    details.append(el("p", { text: "Catch creatures on your travels to fill the dex." }));
    return details;
  }
  const grid = el("ul", { className: "dex-grid" });
  for (const row of rows) {
    const item = el("li", {
      className: `dex-${row.state}`,
      data: { dexEntry: row.speciesId, state: row.state },
    });
    const sprite = pixelArt(row.art, "creature");
    if (row.silhouette) {
      sprite.classList.add("silhouette");
    }
    item.append(sprite, el("span", { text: row.label }));
    grid.append(item);
  }
  details.append(grid);
  return details;
}

function renderSiteCard(energy: number): HTMLElement {
  const card = el("div", { className: "site-card", data: { siteCard: "" } });
  const site = state.site;
  if (!site) {
    card.append(
      el("p", {
        text: "Outside the game. Nothing to claim here.",
        data: { untamed: "" },
      }),
    );
    return card;
  }
  const biome = BIOMES[site.biome];
  card.append(pixelArt(BIOME_ART[site.biome], "biome", 2));
  // The domain shown here is local; the server only ever sees the den key.
  if (site.tier === "wilds") {
    card.append(
      el("h2", {
        text: `${site.domain} · Deep wilds (${biome.name})`,
        data: { wilds: site.biome },
      }),
    );
  } else {
    card.append(el("h2", { text: `${site.domain} · ${biome.name}` }));
  }
  const scout = state.denKey !== null && state.scout?.domain === state.denKey ? state.scout : null;
  if (scout) {
    const owner = scout.ownerTribe ? TRIBES[scout.ownerTribe].name : "Unclaimed";
    const denLine = el("p", {
      text: `${owner} den · strength ${scout.strength} · ${scout.guards.length} guard${scout.guards.length === 1 ? "" : "s"}`,
      className: "with-art",
      data: { denOwner: scout.ownerTribe ?? "none" },
    });
    if (scout.ownerTribe) {
      denLine.prepend(pixelArt(TRIBE_ART[scout.ownerTribe], "tribe"));
    }
    card.append(denLine);
  }
  card.append(
    actionButton(
      `Scout (${ACTION_COSTS.scout} energy)`,
      { action: "scout" },
      scoutSite,
      energy < ACTION_COSTS.scout,
    ),
  );
  for (const creature of guardChoices(state.me?.creatures ?? [])) {
    const name = SPECIES[creature.speciesId].name;
    card.append(
      actionButton(
        `Guard with ${name} (${ACTION_COSTS.guard} energy)`,
        { action: "guard", creatureId: creature.id },
        () => guardSite(creature),
        energy < ACTION_COSTS.guard || creature.status === "ko",
      ),
    );
  }
  return card;
}

function renderReveal(root: HTMLElement): void {
  const creature = state.reveal;
  if (!creature) {
    return;
  }
  const section = el("section", { data: { state: "reveal" } });
  const species = SPECIES[creature.speciesId];
  section.append(pixelArt(CREATURE_ART[creature.speciesId], "creature", 3));
  section.append(el("h2", { text: `A ${species.name} hatched!` }));
  const stats = el("ul", { data: { stats: "" } });
  for (const { key, label } of REVEAL_STATS) {
    stats.append(el("li", { text: `${label}: ${creature.stats[key]}` }));
  }
  section.append(stats);
  section.append(el("p", { text: `Care: ${creature.care}`, data: { care: "" } }));
  section.append(
    actionButton("Enter Wildweb", { action: "continue" }, () => {
      state.reveal = null;
      render();
    }),
  );
  root.append(section);
}

// Opens the full-page Hub (world map and more) in a new tab (ADR-0028).
export function openHub(): Promise<chrome.tabs.Tab> {
  return chrome.tabs.create({ url: chrome.runtime.getURL("hub.html") });
}

function openHubButton(): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = "Open the Hub";
  node.dataset.openHub = "";
  node.addEventListener("click", () => {
    void openHub().catch(() => undefined);
  });
  return node;
}

function render(): void {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) {
    return;
  }
  root.replaceChildren();
  root.append(el("h1", { text: "Wildweb" }));
  root.append(openHubButton());
  root.append(
    el("p", {
      text: state.hostname ? `Current site: ${state.hostname}` : "No website active.",
      data: { site: "" },
    }),
  );
  if (state.message) {
    root.append(el("p", { text: state.message, className: "message", data: { message: "" } }));
  }
  if (state.notice) {
    root.append(el("p", { text: state.notice, className: "notice", data: { notice: "" } }));
  }
  if (state.reveal) {
    renderReveal(root);
    return;
  }
  const section = el("section", { data: { state: state.step } });
  switch (state.step) {
    case "signed-out":
      renderSignedOut(section);
      break;
    case "signup":
      renderSignup(section);
      break;
    case "tribe":
      renderTribe(section);
      break;
    case "hatch":
      renderHatch(section);
      break;
    case "home":
      renderHome(section);
      break;
  }
  root.append(section);
}

async function init(): Promise<void> {
  const tab = await readActiveTab();
  state.tabId = tab.tabId;
  state.hostname = tab.hostname;
  state.site = tab.hostname ? classifySite(tab.hostname) : null;
  state.denKey = state.site ? await denKeyFor(state.site) : null;
  render();
  void updateBadge().catch(() => undefined);
  // Spawns re-roll on the UTC hour; redraw when the slot turns over.
  let shownSlot = encounterSlot(Date.now());
  setInterval(() => {
    const slot = encounterSlot(Date.now());
    if (slot !== shownSlot && !state.busy) {
      shownSlot = slot;
      state.catchAnim = null;
      render();
    }
  }, 30_000);
  if (!signInConfigured) {
    return;
  }
  try {
    if (await auth.hasSession()) {
      await withBusy(refreshMe);
    }
  } catch (error) {
    handleError(error);
    render();
  }
}

void init();
