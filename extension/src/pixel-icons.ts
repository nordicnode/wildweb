// Procedural pixel icons for the side panel (ADR-0054). Each icon is a small
// character grid plus a palette, painted to a canvas at an integer scale, so
// it shares the creature sprites' hard-edged, outlined style and ships no
// image files.

export interface PixelIcon {
  width: number;
  height: number;
  /** One string per row; "." is transparent, other characters index PALETTE. */
  rows: string[];
  /** Colours that replace the shared palette's, by character (ADR-0055 eggs). */
  palette?: Record<string, string>;
}

const PALETTE: Record<string, string> = {
  k: "#1a1020", // outline
  w: "#fff3d6", // highlight
  a: "#f6d488", // light shell
  b: "#e9b552", // body (the panel accent)
  c: "#b27a22", // shade
  d: "#7a4a14", // deep shade
  p: "#f08fa8", // pearl blush
  g: "#7fcf6a", // check green
  s: "#7fd3e6", // sparkle
  f: "#d9c9a4", // egg mid shade
  h: "#a8956c", // egg deep shade
  m: "#c9a46a", // egg spot
  n: "#e0bf86", // egg small spot
  y: "#ffe27a", // hatch glow
  v: "#c58cff", // blight light
  u: "#8a4fd6", // blight body
  t: "#4e2a8a", // blight shade
  e: "#d7f7ff", // cleansed glint
  l: "#8fe3a0", // cleansed leaf
  j: "#3f9a5a", // cleansed leaf shade
};

/** The Shells currency: a scallop shell with a ridged fan and a bright rim. */
export const SHELL_ICON: PixelIcon = {
  width: 12,
  height: 12,
  rows: [
    "....kkkk....",
    "..kkabwakk..",
    ".kabcabacak.",
    ".kabcabacak.",
    "kabbcabbcabk",
    "kabbcabbcbbk",
    "kabbcabbcbck",
    "kbbbcbbbcbck",
    ".kbbcbbbcbk.",
    ".kcbcdbcbck.",
    "..kkcdddkk..",
    ".....kk.....",
  ],
};

/** A tick for finished quests. */
export const TICK_ICON: PixelIcon = {
  width: 9,
  height: 8,
  rows: [
    "........k",
    ".......kg",
    "......kgg",
    "k....kggk",
    "gk..kggk.",
    "ggkkggk..",
    ".kggggk..",
    "..kkkk...",
  ],
};

/** An egg: speckled shell, outlined and shaded like the creature sprites. */
export const EGG_ICON: PixelIcon = {
  width: 12,
  height: 14,
  rows: [
    "....kkkk....",
    "..kkwwaakk..",
    ".kwwaaaaaak.",
    ".kwaamaaaak.",
    "kwaammaaaafk",
    "kwaaaaaanaak",
    "kaaaaaaaaafk",
    "kaaannaaaafk",
    "kaaannaamafk",
    "kafaaaaammfk",
    ".kffaaaaffk.",
    ".kfffffffhk.",
    "..kkhhhhkk..",
    "....kkkk....",
  ],
};

/** The same egg, cracked open with the light inside showing (ready to hatch). */
export const EGG_CRACKED_ICON: PixelIcon = {
  width: 12,
  height: 14,
  rows: [
    "....kkkk....",
    "..kkwwaakk..",
    ".kwwaaakaak.",
    ".kwaamkyaak.",
    "kwaammkkyafk",
    "kwaaaaakkyak",
    "kaaaakkkyafk",
    "kaaannkyaafk",
    "kaaakkyamafk",
    "kafaakyaamfk",
    ".kffaaaaffk.",
    ".kfffffffhk.",
    "..kkhhhhkk..",
    "....kkkk....",
  ],
};

/** The Blight mark: a dripping purple spore with a pale glint (ADR-0057). */
export const BLIGHT_ICON: PixelIcon = {
  width: 9,
  height: 11,
  rows: [
    "....k....",
    "...kuk...",
    "..kuvuk..",
    "..kuvuk..",
    ".kuvuuuk.",
    ".kuvuutk.",
    "kuuuuuutk",
    "kuuuuuttk",
    "kuuuutttk",
    ".kuttttk.",
    "..kkkkk..",
  ],
};

/** The Cleansed mark: a green sprig with a bright glint (ADR-0057). */
export const CLEANSED_ICON: PixelIcon = {
  width: 11,
  height: 11,
  rows: [
    ".....e.....",
    "....eke....",
    "..kk.k.kk..",
    ".kllkjkllk.",
    "kllllkjllsk",
    "kllljkjjlsk",
    ".kjjjkjjjk.",
    "..kkkjkkk..",
    ".....jk....",
    ".....jk....",
    "....kkk....",
  ],
};

export function paintIcon(icon: PixelIcon, canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (let y = 0; y < icon.height; y++) {
    const row = icon.rows[y] ?? "";
    for (let x = 0; x < icon.width; x++) {
      const colour = icon.palette?.[row[x] ?? "."] ?? PALETTE[row[x] ?? "."];
      if (colour) {
        ctx.fillStyle = colour;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
}

/** A decorative canvas of the icon at an integer scale. */
export function iconCanvas(icon: PixelIcon, scale = 2, name = "icon"): HTMLCanvasElement {
  const factor = Math.max(1, Math.round(scale));
  const canvas = document.createElement("canvas");
  canvas.width = icon.width;
  canvas.height = icon.height;
  canvas.style.width = `${icon.width * factor}px`;
  canvas.style.height = `${icon.height * factor}px`;
  canvas.className = `pixel-art art-icon art-${name}`;
  canvas.setAttribute("aria-hidden", "true");
  paintIcon(icon, canvas);
  canvas.dataset.painted = "true";
  return canvas;
}

/** Validates a grid (used by tests): every row is `width` long and uses known colours. */
export function iconProblems(icon: PixelIcon): string[] {
  const problems: string[] = [];
  if (icon.rows.length !== icon.height) problems.push(`has ${icon.rows.length} rows`);
  icon.rows.forEach((row, y) => {
    if (row.length !== icon.width) problems.push(`row ${y} is ${row.length} wide`);
    for (const ch of row) {
      if (ch !== "." && !PALETTE[ch]) problems.push(`row ${y} has unknown colour ${ch}`);
    }
  });
  return problems;
}

/** Number of lit segments (out of `segments`) for progress n/goal; a started quest always lights one. */
export function barSegments(progress: number, goal: number, segments = 10): number {
  if (goal <= 0) return 0;
  const clamped = Math.max(0, Math.min(progress, goal));
  if (clamped >= goal) return segments;
  const lit = Math.floor((clamped / goal) * segments);
  return clamped > 0 ? Math.max(1, lit) : 0;
}

/** Care pips for a Blighted creature: how many of `total` care days are done (ADR-0057). */
export function carePips(days: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total, Math.floor(days)));
}
