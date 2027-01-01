import type { CreatureSpeciesId, CreatureStatus } from "@wildweb/shared";
import { namedTitle, renderBondRow } from "../bond-view";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "../creature-art";
import type { RosterCreature } from "../roster";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { creatureTypeChips, renderTypeChips } from "../type-chips";

// Hub Team tab (onboarding-v2 O11, ADR-0083): the roster the side panel cached
// on this device (ADR-0033), read-only, in the same words as the panel's Team
// tab. Training, Tend and guarding stay in the side panel; the clan moved to
// the panel's Tribe tab, so this tab links out to both.

export const TEAM_STATUS_WORDS: Readonly<Record<CreatureStatus, string>> = {
  home: "Ready",
  posted: "Guarding a den",
  ko: "Resting",
};

export const TEAM_EMPTY_TITLE = "No team here yet";
export const TEAM_EMPTY_BODY =
  "Open the side panel and sign in. Your starter and every creature you catch will show up here.";

/** "3 creatures · 1 guarding · 1 resting". */
export function teamSummary(roster: readonly Pick<RosterCreature, "status">[]): string {
  if (roster.length === 0) return TEAM_EMPTY_TITLE;
  const posted = roster.filter((c) => c.status === "posted").length;
  const resting = roster.filter((c) => c.status === "ko").length;
  const bits = [`${roster.length} creature${roster.length === 1 ? "" : "s"}`];
  if (posted > 0) bits.push(`${posted} guarding`);
  if (resting > 0) bits.push(`${resting} resting`);
  return bits.join(" · ");
}

export interface TeamTabHooks {
  openPanel: () => Promise<string>;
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

export function renderTeam(
  host: HTMLElement,
  roster: readonly RosterCreature[],
  hooks: TeamTabHooks,
  highlight: CreatureSpeciesId | null = null,
): void {
  const status = el("p", "dex-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const openPanel = () => {
    const open = el("button", "dex-action", "Open the side panel");
    open.type = "button";
    open.dataset.action = "open-panel";
    open.addEventListener("click", () => {
      void hooks.openPanel().then((text) => {
        status.textContent = text;
      });
    });
    return open;
  };

  const header = el("header", "dex-header");
  const words = el("div", "dex-heading");
  words.append(el("h2", "", "Team"));
  const summary = el(
    "p",
    "dex-sub",
    roster.length === 0 ? "Your creatures, as the side panel last saw them." : teamSummary(roster),
  );
  summary.dataset.rosterStatus = "";
  words.append(summary);
  header.append(words);
  host.replaceChildren(header);

  if (roster.length === 0) {
    const box = el("div", "dex-empty");
    box.dataset.teamEmpty = "";
    box.append(el("h3", "", TEAM_EMPTY_TITLE), el("p", "", TEAM_EMPTY_BODY), openPanel());
    host.append(box, status);
  } else {
    const list = el("ul", "roster");
    list.dataset.roster = "";
    let first: HTMLElement | null = null;
    for (const creature of roster) {
      const item = el("li", `roster-card is-${creature.status}`);
      item.dataset.creature = creature.id;
      if (highlight && creature.speciesId === highlight) {
        item.classList.add("is-highlight");
        first ??= item;
      }
      const name = el("h3", "", namedTitle(creature, creatureDisplayName(creature)));
      const badges = variantBadgeElement(creature);
      if (badges) name.append(" ", badges);
      const frame = el("span", "team-art");
      frame.append(creatureArt(creature, 2));
      const state = el(
        "p",
        `team-status is-${creature.status}`,
        TEAM_STATUS_WORDS[creature.status] ?? "",
      );
      item.append(
        frame,
        name,
        renderTypeChips(creatureTypeChips(creature)),
        state,
        renderBondRow(creature),
      );
      // Read-only stat panel (ADR-0040); training happens in the side panel.
      const model = statPanelModel(creature);
      if (model) item.append(renderStatPanel(model));
      list.append(item);
    }
    host.append(list);
    if (highlight) {
      status.textContent = first ? "Here they are." : "None of that kind on your team right now.";
      host.insertBefore(status, list);
      first?.scrollIntoView({ block: "center" });
    }
  }

  const more = el("aside", "team-more");
  more.append(
    el(
      "p",
      "",
      "Train, tend and send creatures to guard from the side panel. Your clan lives in its Tribe tab.",
    ),
    openPanel(),
  );
  host.append(more);
  if (!status.isConnected) host.append(status);
}
