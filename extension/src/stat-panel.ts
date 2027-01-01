import "./stat-panel.css";
import {
  type CreatureProgressFields,
  type DisplayStatRow,
  type DisplayStats,
  displayStatsFor,
  type Stat7Key,
} from "@wildweb/shared";

// Stat panel (creature depth D2, ADR-0040; issue #210): level and XP,
// temperament, and the seven stats as bars with their gene grade and training
// points. Shown on the side-panel creature cards and the Hub Creatures tab.
// The numbers come from `displayStatsFor` in shared — the same view model the
// hatch card reads — so the two screens cannot drift.

export type StatRow = DisplayStatRow;
export type StatPanelModel = DisplayStats;

export function statPanelModel(
  creature: CreatureProgressFields & {
    speciesId: string;
    /** The genome's size gene leans Vigor/Wits (ADR-0040). */
    genome?: unknown;
  },
): StatPanelModel | null {
  return displayStatsFor(creature);
}

function node(tag: string, className: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

export interface StatPanelOptions {
  /** When set and points are unspent, each row gets a "+" that trains it by 1 TP. */
  onTrain?: (stat: Stat7Key) => void;
  busy?: boolean;
}

export function renderStatPanel(
  model: StatPanelModel,
  options: StatPanelOptions = {},
): HTMLElement {
  const panel = node("div", "stat-panel");
  panel.dataset.statPanel = String(model.level);

  const head = node("div", "stat-head");
  head.append(node("span", "stat-level", `Lv ${model.level}`));
  const xp = node("span", "stat-xp");
  if (model.xpNeeded > 0) {
    const bar = node("span", "xp-bar");
    const fill = node("span", "xp-fill");
    fill.style.width = `${Math.round((model.xpInto / model.xpNeeded) * 100)}%`;
    bar.append(fill);
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", `XP ${model.xpInto} of ${model.xpNeeded}`);
    xp.append(bar, node("span", "xp-text", `${model.xpInto}/${model.xpNeeded} XP`));
  } else {
    xp.append(node("span", "xp-text", "Max level"));
  }
  head.append(xp);
  panel.append(head);

  const mood = node("p", "stat-mood", `${model.temperament} · ${model.temperamentNote}`);
  mood.dataset.temperament = model.temperament.toLowerCase();
  panel.append(mood);

  const list = node("ul", "stat-rows");
  const canTrain = Boolean(options.onTrain) && model.tpUnspent > 0;
  for (const row of model.rows) {
    const li = node("li", `stat-row${row.mood > 0 ? " is-up" : row.mood < 0 ? " is-down" : ""}`);
    li.dataset.stat = row.key;
    li.append(node("span", "stat-name", row.name));
    const bar = node("span", "stat-bar");
    const fill = node("span", "stat-fill");
    fill.style.width = `${row.pct}%`;
    bar.append(fill);
    li.append(bar, node("span", "stat-value", String(row.value)));
    const grade = node("span", `gene-grade grade-${row.grade}`, row.grade);
    grade.title = `Gene ${row.gene}/15 (${row.gradeName})`;
    grade.setAttribute("aria-label", `Gene grade ${row.grade}, ${row.gradeName}`);
    li.append(grade);
    li.append(node("span", "stat-tp", row.tp > 0 ? `+${row.tp}` : ""));
    if (canTrain && options.onTrain) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "train-btn";
      btn.textContent = "+";
      btn.title = `Train ${row.name} (1 point)`;
      btn.setAttribute("aria-label", `Train ${row.name}`);
      btn.dataset.train = row.key;
      btn.disabled = Boolean(options.busy) || row.tp >= 40;
      const train = options.onTrain;
      btn.addEventListener("click", () => train(row.key));
      li.append(btn);
    }
    list.append(li);
  }
  panel.append(list);
  if (model.tpUnspent > 0) {
    const tp = node(
      "p",
      "stat-tp-left",
      `${model.tpUnspent} training point${model.tpUnspent === 1 ? "" : "s"} to assign`,
    );
    tp.dataset.tpUnspent = String(model.tpUnspent);
    panel.append(tp);
  }
  return panel;
}
