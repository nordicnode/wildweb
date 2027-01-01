// Code-drawn 8x8 icons for the side-panel tab bar and header (ADR-0082), painted
// 2x to 16 px with the shared pixel-icon palette, so they match the Shell and
// egg icons and ship no image files.
import type { PixelIcon } from "../pixel-icons";
import type { PanelTab } from "./core";

/** Here: a map pin over the site you are on. */
export const HERE_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    "..kkkk..",
    ".kbbbbk.",
    "kbbwwbbk",
    "kbbwwcbk",
    ".kbbbck.",
    "..kbck..",
    "...kk...",
    "..kkkk..",
  ],
};

/** Team: a paw print. */
export const TEAM_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    ".kk..kk.",
    "kabkkabk",
    ".kk..kk.",
    "..kkkk..",
    ".kbbbbk.",
    "kbawbbbk",
    "kbbbbcbk",
    ".kkkkkk.",
  ],
};

/** Quests: a rolled scroll. */
export const QUESTS_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    ".kkkkkk.",
    "kaaaaack",
    ".kwwwwk.",
    ".kwkkwk.",
    ".kwwwwk.",
    ".kwkkwk.",
    "kaaaaack",
    ".kkkkkk.",
  ],
};

/** Tribe: a banner on a pole. */
export const TRIBE_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    "kkkkkk..",
    "kbbbbbk.",
    "kbwbbbbk",
    "kbbbbck.",
    "kbbbbcbk",
    "kkkkkkk.",
    "k.......",
    "k.......",
  ],
};

/** Settings: a small gear. */
export const GEAR_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    "...kk...",
    ".kkaakk.",
    ".kaaaak.",
    "kaakkack",
    "kaakkcck",
    ".kaacck.",
    ".kkcckk.",
    "...kk...",
  ],
};

/** A material bag for the Team tab's Bag card. */
export const BAG_ICON: PixelIcon = {
  width: 8,
  height: 8,
  rows: [
    "..kkkk..",
    "...kk...",
    "..kcck..",
    ".kbbbbk.",
    "kbawbbbk",
    "kbbbbbck",
    "kbbbbcck",
    ".kkkkkk.",
  ],
};

export const TAB_ICONS: Readonly<Record<PanelTab, PixelIcon>> = {
  here: HERE_ICON,
  team: TEAM_ICON,
  quests: QUESTS_ICON,
  tribe: TRIBE_ICON,
};

export const TAB_LABELS: Readonly<Record<PanelTab, string>> = {
  here: "Here",
  team: "Team",
  quests: "Quests",
  tribe: "Tribe",
};
