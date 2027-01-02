import { BIOME_ART, LOGO_ART, pixelArt } from "../art";
import { WELCOME_SITES, welcomePinLine } from "../onboarding";
import { detectPanelKind, type PanelKind, resolvePanelHost } from "../platform";

// The welcome page (onboarding-v2 O8, ADR-0711): hub.html#welcome, opened
// once on install. One pixel-art screen — the emblem, one line, an arrow to
// the browser's extensions button (the sidebar on Firefox), and a "Pick a
// site to start" row so the first panel opens on a real website. Loaded
// only for #welcome, so the Map never pays for it.

function panelKind(): PanelKind {
  try {
    return detectPanelKind(resolvePanelHost());
  } catch {
    return "none";
  }
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderWelcome(host: HTMLElement): void {
  const kind = panelKind();
  const page = el("div", "welcome-page");
  page.dataset.welcome = kind;

  const emblem = el("div", "welcome-emblem");
  emblem.append(pixelArt(LOGO_ART.lockup, "logo", 3));
  page.append(emblem);
  page.append(el("h2", "welcome-line", "Every website is a wild place"));

  const pin = el("div", "welcome-pin");
  const arrow = el("span", "welcome-arrow");
  arrow.setAttribute("aria-hidden", "true");
  const pinText = el("p", "welcome-pin-line", welcomePinLine(kind));
  pinText.dataset.welcomePin = kind;
  pin.append(arrow, pinText);
  page.append(pin);
  page.append(
    el(
      "p",
      "welcome-note",
      kind === "sidebar"
        ? "The sidebar is where you catch creatures, join a tribe and hold dens."
        : "The puzzle-piece menu hides new extensions. Pin Wildweb so its button stays in sight, then click it on any site.",
    ),
  );

  page.append(el("h3", "welcome-sites-title", "Pick a site to start"));
  const row = el("div", "welcome-sites");
  for (const site of WELCOME_SITES) {
    const card = document.createElement("a");
    card.className = "welcome-site";
    card.href = site.url;
    card.target = "_blank";
    card.rel = "noopener noreferrer";
    card.dataset.welcomeSite = site.biome;
    card.append(pixelArt(BIOME_ART[site.biome], "biome"));
    card.append(el("span", "welcome-site-name", site.name));
    card.append(el("span", "welcome-site-line", site.line));
    row.append(card);
  }
  page.append(row);
  page.append(
    el("p", "welcome-note", "Open one, then click the Wildweb button there to meet its creatures."),
  );

  const map = document.createElement("a");
  map.className = "welcome-map-link";
  map.href = "hub.html";
  map.textContent = "See the map";
  map.dataset.welcomeMap = "";
  page.append(map);

  host.replaceChildren(page);
}
