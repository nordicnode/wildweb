import type { CreatureSpeciesId, CreatureStatus, WorldPulse } from "@wildweb/shared";
import type { EvolveResult } from "../api";
import { renderBondRow } from "../bond-view";
import { creatureArt, creatureDisplayName, variantBadgeElement } from "../creature-art";
import {
  evolutionCardModel,
  evolutionErrorLine,
  evolutionSignatureName,
  evolutionTitle,
  renderEvolutionCard,
  renderEvolutionReveal,
} from "../evolution-view";
import type { RosterCreature } from "../roster";
import { renderStatPanel, statPanelModel } from "../stat-panel";
import { creatureTypeChips, renderTypeChips } from "../type-chips";

// Hub Team tab (onboarding-v2 O11, ADR-0083): the roster the side panel cached
// on this device (ADR-0033), in the same words as the panel's Team tab.
// Training, Tend and guarding stay in the side panel; the clan moved to the
// panel's Tribe tab, so this tab links out to both. Evolution (task #33) is
// the exception: the same prompt, branch picker and reveal as the panel,
// posting api.evolve with no biome (the server derives it, ADR-0176).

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
  /** This hour's World Pulse for the evolution preview, or null until loaded. */
  pulse?: WorldPulse | null;
  /** POST /evolve (creatureId, branch) — no biome; absent means read-only. */
  evolve?: (creatureId: string, branch: string) => Promise<EvolveResult>;
  /** Persist the locally updated roster after an evolve, so a rerender agrees. */
  onEvolved?: (roster: RosterCreature[]) => void;
}

// Pick/confirm/reveal state survives roster-cache rerenders (the panel
// rewriting the cache must not wipe a reveal the player is looking at).
const evolvePicked = new Map<string, string>();
const evolveBusy = new Set<string>();
const evolveError = new Map<string, string>();
const evolveReveal = new Map<
  string,
  { fromName: string; branchName: string; signatureName: string | null }
>();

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
      const name = el("h3", "", evolutionTitle(creature, creatureDisplayName(creature)));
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
      // Evolution (task #33): prompt, branch picker and reveal, same card as
      // the panel. No advisory biome here — the Hub has no current site, so a
      // biome branch previews as unproven and the server decides.
      const reveal = evolveReveal.get(creature.id);
      if (reveal) {
        item.append(
          renderEvolutionReveal({
            creatureName: reveal.fromName,
            branchName: reveal.branchName,
            signatureName: reveal.signatureName,
            beforeArt: creatureArt({ ...creature, stage: 0, evolution: null }, 2),
            art: creatureArt(creature, 2),
            onContinue: () => {
              evolveReveal.delete(creature.id);
              renderTeam(host, roster, hooks, highlight);
            },
          }),
        );
      } else if (hooks.evolve) {
        const evolve = hooks.evolve;
        item.append(
          renderEvolutionCard(
            evolutionCardModel(creature, {
              pulse: hooks.pulse ?? null,
              advisoryBiome: null,
              now: Date.now(),
            }),
            {
              creatureName: evolutionTitle(creature, creatureDisplayName(creature)),
              busy: evolveBusy.has(creature.id),
              pickedKey: evolvePicked.get(creature.id) ?? null,
              onPick: (branch) => {
                evolvePicked.set(creature.id, branch);
                evolveError.delete(creature.id);
                renderTeam(host, roster, hooks, highlight);
              },
              onCancelPick: () => {
                evolvePicked.delete(creature.id);
                renderTeam(host, roster, hooks, highlight);
              },
              onConfirm: (branch) => {
                if (evolveBusy.has(creature.id)) return;
                evolveBusy.add(creature.id);
                evolveError.delete(creature.id);
                renderTeam(host, roster, hooks, highlight);
                const fromName = evolutionTitle(creature, creatureDisplayName(creature));
                void evolve(creature.id, branch)
                  .then((result) => {
                    evolvePicked.delete(creature.id);
                    if (result.creature.stage !== undefined) {
                      creature.stage = result.creature.stage;
                    }
                    if (result.creature.evolution !== undefined) {
                      creature.evolution = result.creature.evolution;
                    }
                    if (result.creature.bond !== undefined) creature.bond = result.creature.bond;
                    if (result.creature.xp !== undefined) creature.xp = result.creature.xp;
                    evolveReveal.set(creature.id, {
                      fromName,
                      branchName: result.branch.name,
                      signatureName: evolutionSignatureName(result.branch),
                    });
                    hooks.onEvolved?.(roster.map((entry) => ({ ...entry })));
                  })
                  .catch((error: unknown) => {
                    evolvePicked.delete(creature.id);
                    evolveError.set(
                      creature.id,
                      evolutionErrorLine(error) ??
                        "That didn't work. Try again in a moment, or evolve from the side panel.",
                    );
                  })
                  .finally(() => {
                    evolveBusy.delete(creature.id);
                    renderTeam(host, roster, hooks, highlight);
                  });
              },
            },
          ),
        );
        const errorLine = evolveError.get(creature.id);
        if (errorLine) {
          const line = el("p", "evolution-error", errorLine);
          line.setAttribute("role", "alert");
          item.append(line);
        }
      }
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
