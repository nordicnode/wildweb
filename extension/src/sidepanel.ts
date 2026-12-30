import "./sidepanel.css";
import { SPECIES, TRIBE_IDS, TRIBES, type TribeId } from "@wildweb/shared";
import { ApiError, type Creature, createApiClient, type MeResponse, type Nudge } from "./api";
import { AuthError, chromeLaunchWebAuthFlow, createAuthManager, type OAuthProvider } from "./auth";
import { isSignInConfigured, isTurnstileConfigured, readExtensionConfig } from "./config";
import { type PanelStep, resolveStep } from "./flow";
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

export async function readActiveHostname(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) {
    return null;
  }
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.hostname || null;
  } catch {
    return null;
  }
}

interface UiState {
  step: PanelStep;
  me: MeResponse | null;
  hostname: string | null;
  busy: boolean;
  message: string | null;
  nudge: Nudge | null;
  reveal: Creature | null;
}

const state: UiState = {
  step: "signed-out",
  me: null,
  hostname: null,
  busy: false,
  message: null,
  nudge: null,
  reveal: null,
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
    const me = await api.getMe();
    state.me = me;
    state.step = resolveStep(me);
    state.nudge = null;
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
    const swatch = el("span", { className: "swatch" });
    swatch.style.background = tribe.colour;
    row.append(swatch, el("span", { text: tribe.name }));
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
  section.append(
    el("p", {
      text: `${profile.displayName} · ${tribeName}`,
      data: { status: "" },
    }),
  );
  section.append(el("p", { text: `Energy: ${profile.energy}`, data: { energy: "" } }));
  if (profile.smallestTribeBonus) {
    section.append(
      el("p", {
        text: "Smallest-tribe bonus: +1 starter care",
        data: { bonus: "" },
      }),
    );
  }
  if (creature) {
    const card = el("div", { className: "creature-card", data: { creature: creature.id } });
    const species = SPECIES[creature.speciesId];
    card.append(el("h2", { text: species.name }));
    card.append(el("p", { text: `Care ${creature.care} · ${creature.status}` }));
    card.append(
      el("p", {
        text: `Vigor ${creature.stats.vigor} · Bite ${creature.stats.bite} · Guard ${creature.stats.guard} · Wits ${creature.stats.wits}`,
      }),
    );
    section.append(card);
  }
  section.append(signOutButton());
}

function renderReveal(root: HTMLElement): void {
  const creature = state.reveal;
  if (!creature) {
    return;
  }
  const section = el("section", { data: { state: "reveal" } });
  const species = SPECIES[creature.speciesId];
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

function render(): void {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) {
    return;
  }
  root.replaceChildren();
  root.append(el("h1", { text: "Wildweb" }));
  root.append(
    el("p", {
      text: state.hostname ? `Current site: ${state.hostname}` : "No website active.",
      data: { site: "" },
    }),
  );
  if (state.message) {
    root.append(el("p", { text: state.message, className: "message", data: { message: "" } }));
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
  state.hostname = await readActiveHostname();
  render();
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
