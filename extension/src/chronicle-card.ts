// The Chronicle card (ADR-0170): the lasting record of great moments, plain
// text in the existing site-card / quest-list classes. No CSS or art; a
// `Needs graphics:` line asks Hark for the Chronicle history layout.
import type { ChronicleEntry } from "@wildweb/shared";

export const CHRONICLE_EMPTY =
  "Nothing recorded yet. Great moments — a broken Heart, a den taken, a herd arriving — will show up here.";

export interface ChronicleCardDeps {
  entries: readonly ChronicleEntry[];
  onOlder: () => void;
  hasOlder: boolean;
}

export function renderChronicleCard(deps: ChronicleCardDeps): HTMLElement {
  const card = document.createElement("div");
  card.className = "site-card";
  card.dataset.chronicle = "";
  const heading = document.createElement("h2");
  heading.textContent = "Chronicle";
  card.append(heading);
  if (deps.entries.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = CHRONICLE_EMPTY;
    empty.dataset.chronicleEmpty = "";
    card.append(empty);
    return card;
  }
  const list = document.createElement("ul");
  list.className = "quest-list";
  list.dataset.chronicleList = "";
  for (const entry of deps.entries) {
    const item = document.createElement("li");
    item.dataset.chronicleRow = entry.kind;
    item.dataset.chronicleId = String(entry.id);
    const text = document.createElement("p");
    text.textContent = entry.text;
    item.append(text);
    list.append(item);
  }
  card.append(list);
  if (deps.hasOlder) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.chronicleOlder = "";
    button.textContent = "Older moments";
    button.addEventListener("click", () => deps.onOlder());
    card.append(button);
  }
  return card;
}
