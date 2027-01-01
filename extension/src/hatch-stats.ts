import { displayStatsFor } from "@wildweb/shared";
import type { Creature } from "./api";

// The hatch reveal card's stat list (issue #210). It shows the same seven
// battle-v2 rows the Hub's stat panel draws — one shared view model, so a new
// player's first look at their creature matches every later screen.
//
// Legacy creatures whose species the shared model cannot read keep the old
// four-stat row, so a reveal is never empty.

export interface RevealStatRow {
  name: string;
  value: number;
}

const LEGACY_REVEAL_STATS: Array<{ key: keyof Creature["stats"]; label: string }> = [
  { key: "vigor", label: "Vigor" },
  { key: "bite", label: "Bite" },
  { key: "guard", label: "Guard" },
  { key: "wits", label: "Wits" },
];

/** The name and value of each row the hatch card shows, in bar order. */
export function revealStatRows(creature: Creature): RevealStatRow[] {
  const display = displayStatsFor(creature);
  if (display) {
    return display.rows.map((row) => ({ name: row.name, value: row.value }));
  }
  return LEGACY_REVEAL_STATS.map(({ key, label }) => ({
    name: label,
    value: creature.stats[key],
  }));
}

/** The reveal card's `<ul data-stats>`, filled from the shared view model. */
export function revealStatsList(creature: Creature): HTMLElement {
  const list = document.createElement("ul");
  list.dataset.stats = "";
  for (const row of revealStatRows(creature)) {
    const li = document.createElement("li");
    li.textContent = `${row.name}: ${row.value}`;
    list.append(li);
  }
  return list;
}
