// The Chronicle card (ADR-0185): the world's shared history in the side
// panel, beside the Log. Rows are plain server-written lines only — never a
// den key or a domain (ADR-0043). Pure DOM like activity-card.ts; the panel
// owns fetching through getChronicle({ before, limit }).
import { CHRONICLE_EMPTY, type ChronicleEntry } from "@wildweb/shared";

export type ChronicleCardState =
  | { status: "signed-out" }
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      entries: readonly ChronicleEntry[];
      nextBefore: number | null;
      loadingOlder?: boolean;
      olderError?: boolean;
    };

export interface ChronicleCardDeps {
  state: ChronicleCardState;
  now: number;
  onReadOlder: () => void;
  onRetry: () => void;
}

/** Plain-words age for a Chronicle line; never a raw date or clock time. */
export function chronicleWhen(createdAt: number, now: number): string {
  const minutes = Math.floor((now - createdAt) / 60_000);
  if (minutes < 2) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 h ago" : `${hours} h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days === 1) {
    return "yesterday";
  }
  if (days < 7) {
    return `${days} days ago`;
  }
  const weeks = Math.floor(days / 7);
  return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
}

function note(text: string, hook: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "tend-note";
  p.textContent = text;
  p.dataset[hook] = "";
  return p;
}

function button(label: string, hook: string, onClick: () => void, disabled = false): HTMLElement {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.dataset[hook] = "";
  node.disabled = disabled;
  node.addEventListener("click", onClick);
  return node;
}

export function renderChronicleCard(deps: ChronicleCardDeps): HTMLElement {
  const card = document.createElement("div");
  card.className = "site-card chronicle-card";
  card.dataset.chronicle = "";
  const heading = document.createElement("h2");
  heading.textContent = "Chronicle";
  card.append(heading);
  const state = deps.state;
  if (state.status === "signed-out") {
    card.append(
      note(
        "Sign in to read the Chronicle, the great moments every player shares.",
        "chronicleSignedOut",
      ),
    );
    return card;
  }
  if (state.status === "loading") {
    card.append(note("Fetching the Chronicle…", "chronicleLoading"));
    return card;
  }
  if (state.status === "error") {
    card.append(
      note(
        "Couldn't fetch the Chronicle. Check your connection, then try again.",
        "chronicleError",
      ),
    );
    card.append(button("Try again", "chronicleRetry", deps.onRetry));
    return card;
  }
  if (state.entries.length === 0) {
    card.append(note(CHRONICLE_EMPTY, "chronicleEmpty"));
    return card;
  }
  const list = document.createElement("ul");
  list.className = "quest-list";
  list.dataset.chronicleList = "";
  for (const entry of state.entries) {
    const item = document.createElement("li");
    item.className = "chronicle-row";
    item.dataset.chronicleRow = entry.kind;
    const text = document.createElement("p");
    text.textContent = entry.text;
    const when = document.createElement("small");
    when.className = "chronicle-when";
    when.textContent = chronicleWhen(entry.createdAt, deps.now);
    item.append(text, when);
    list.append(item);
  }
  card.append(list);
  if (state.olderError) {
    card.append(
      note("Couldn't fetch older pages. Try Read older again in a moment.", "chronicleOlderError"),
    );
  }
  if (state.nextBefore !== null) {
    card.append(
      button(
        state.loadingOlder ? "Reading older…" : "Read older",
        "chronicleOlder",
        deps.onReadOlder,
        Boolean(state.loadingOlder),
      ),
    );
  } else {
    card.append(note("That's the whole Chronicle so far.", "chronicleEnd"));
  }
  return card;
}
