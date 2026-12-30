import "./sidepanel.css";

export type PanelState = "signed-out" | "signed-in";

const STATE_KEY = "wildweb.placeholderSignedIn";

function isPanelState(value: unknown): value is PanelState {
  return value === "signed-out" || value === "signed-in";
}

async function readSavedState(): Promise<PanelState> {
  const stored = await chrome.storage.local.get(STATE_KEY);
  return stored[STATE_KEY] === true ? "signed-in" : "signed-out";
}

async function saveState(state: PanelState): Promise<void> {
  await chrome.storage.local.set({ [STATE_KEY]: state === "signed-in" });
}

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

function render(state: PanelState, hostname: string | null): void {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) {
    return;
  }

  root.replaceChildren();

  const heading = document.createElement("h1");
  heading.textContent = "Wildweb";
  root.append(heading);

  const site = document.createElement("p");
  site.dataset.site = "";
  site.textContent = hostname ? `Current site: ${hostname}` : "No website active.";
  root.append(site);

  const section = document.createElement("section");
  section.dataset.state = state;

  const status = document.createElement("p");
  status.dataset.status = "";
  status.textContent =
    state === "signed-in"
      ? "Signed in as Placeholder Player."
      : "Signed out. Sign in is coming soon.";
  section.append(status);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.dataset.toggle = "";
  toggle.textContent = state === "signed-in" ? "Sign out (placeholder)" : "Sign in (placeholder)";
  toggle.addEventListener("click", () => {
    void (async () => {
      const next: PanelState = state === "signed-in" ? "signed-out" : "signed-in";
      await saveState(next);
      render(next, hostname);
    })();
  });
  section.append(toggle);

  root.append(section);
}

async function init(): Promise<void> {
  const [state, hostname] = await Promise.all([readSavedState(), readActiveHostname()]);
  render(isPanelState(state) ? state : "signed-out", hostname);
}

void init();
