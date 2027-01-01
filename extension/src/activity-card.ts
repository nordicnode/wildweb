// The activity Log card (ADR-0156): plain-text feed rows with one button each,
// using the existing site-card and quest-list classes. Pure DOM, no CSS or art;
// the entries themselves come from the shared buildActivityFeed model.
import { ACTIVITY_EMPTY, type ActivityActionKind, type ActivityEntry } from "@wildweb/shared";

export interface ActivityCardDeps {
  entries: readonly ActivityEntry[];
  onAction: (kind: ActivityActionKind) => void;
}

export function renderActivityCard(deps: ActivityCardDeps): HTMLElement {
  const card = document.createElement("div");
  card.className = "site-card";
  card.dataset.activity = "";
  const heading = document.createElement("h2");
  heading.textContent = "Log";
  card.append(heading);
  if (deps.entries.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = ACTIVITY_EMPTY;
    empty.dataset.activityEmpty = "";
    card.append(empty);
    return card;
  }
  const list = document.createElement("ul");
  list.className = "quest-list";
  list.dataset.activityList = "";
  for (const entry of deps.entries) {
    const item = document.createElement("li");
    item.dataset.activityRow = entry.kind;
    item.dataset.activityId = entry.id;
    const text = document.createElement("p");
    text.textContent = entry.text;
    item.append(text);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.activityAction = `${entry.kind}:${entry.action.kind}`;
    button.textContent = entry.action.label;
    button.addEventListener("click", () => deps.onAction(entry.action.kind));
    item.append(button);
    list.append(item);
  }
  card.append(list);
  return card;
}
