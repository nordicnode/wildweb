import { speciesName } from "@wildweb/shared";
import type { Egg } from "./api";

// Egg view model for the side panel (ADR-0102). Pure and DOM-free so the
// hatching decisions (what text to show, when a Hatch button appears) are
// unit-tested.

/** Ms until the egg can hatch; 0 when it is ready (or its time is unreadable). */
export function eggRemainingMs(egg: Pick<Egg, "hatchAt">, now: number): number {
  const at = Date.parse(egg.hatchAt);
  if (!Number.isFinite(at)) {
    return 0;
  }
  return Math.max(0, at - now);
}

export function canHatchEgg(egg: Pick<Egg, "hatchAt">, now: number): boolean {
  return eggRemainingMs(egg, now) === 0;
}

/** "Hatches in 5 h", "Hatches in 40 min" or "Ready to hatch". */
export function eggHatchText(
  egg: Pick<Egg, "hatchAt">,
  now: number,
  options: { lowercase?: boolean } = {},
): string {
  const remaining = eggRemainingMs(egg, now);
  const text =
    remaining <= 0
      ? "Ready to hatch"
      : remaining >= 3_600_000
        ? `Hatches in ${Math.ceil(remaining / 3_600_000)} h`
        : `Hatches in ${Math.max(1, Math.ceil(remaining / 60_000))} min`;
  return options.lowercase ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** "Bognewt egg · Hatches in 5 h" (a bred egg says so). */
export function eggLine(egg: Pick<Egg, "speciesId" | "hatchAt" | "bred">, now: number): string {
  const species = speciesName(egg.speciesId);
  const what = egg.bred ? `Bred ${species} egg` : `${species} egg`;
  return `${what} · ${eggHatchText(egg, now)}`;
}

export interface EggRow {
  id: string;
  speciesId: string;
  bred: boolean;
  text: string;
  canHatch: boolean;
}

export function eggRows(eggs: readonly Egg[], now: number): EggRow[] {
  return eggs.map((egg) => ({
    id: egg.id,
    speciesId: egg.speciesId,
    bred: egg.bred,
    text: eggLine(egg, now),
    canHatch: canHatchEgg(egg, now),
  }));
}

const SHELL_THEMES: Array<Record<string, string>> = [
  {}, // cream
  { w: "#f0fff0", a: "#bfe8c4", f: "#8fc79a", h: "#5e946b", m: "#6fb07c", n: "#9bd3a5" }, // mint
  { w: "#effaff", a: "#bfe0f2", f: "#8fb9d6", h: "#5f8aa8", m: "#6aa0c4", n: "#9cc6e0" }, // sky
  { w: "#f8f0ff", a: "#d9c7ee", f: "#b19ad0", h: "#8168a3", m: "#9f7fc7", n: "#c2a8e0" }, // lilac
  { w: "#fff0e6", a: "#f0c8a8", f: "#d09a74", h: "#9c6a46", m: "#c0784a", n: "#e0a47c" }, // clay
];

/**
 * Shell colours for an egg (ADR-0055): the species picks the shell family, a bred egg
 * gets pink spots. Deterministic, so a species' egg always looks the same.
 */
export function eggPalette(speciesId: string, bred: boolean): Record<string, string> {
  let hash = 0;
  for (const ch of speciesId) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  }
  const theme = SHELL_THEMES[hash % SHELL_THEMES.length] ?? {};
  return bred ? { ...theme, m: "#f08fa8", n: "#f7b8c8" } : { ...theme };
}
