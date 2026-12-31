import type { StatusId } from "@wildweb/shared";
import type { PixelIcon } from "./pixel-icons";

// Battle status icons (ADR-0065): one 16x16 pixel-art icon per battle status
// in data/statuses.json, drawn in code like the world icons (ADR-0034) and the
// side-panel icons (ADR-0054). Each icon is painted from a few shapes in
// four-tone ramps, auto-shaded with top-left light, then given the shared dark
// outline on every empty pixel that touches a painted one. The result is a
// PixelIcon grid, so `iconCanvas` from pixel-icons.ts can draw it at any
// integer scale. Battle UI reads STATUS_ICONS by status id.

export const STATUS_ICON_SIZE = 16;

const SIZE = STATUS_ICON_SIZE;
const OUTLINE = "#1a1626";

/** Four tones per ramp: light, base, shade, deep. */
const RAMPS = {
  ink: [OUTLINE, OUTLINE, OUTLINE, OUTLINE],
  toxic: ["#d6f78c", "#8fd33a", "#4a9a2c", "#25602a"],
  glass: ["#f4f7fb", "#c9d8e8", "#8ea3c0", "#5b6a8a"],
  cork: ["#e8c08a", "#b27a3a", "#7a4a1a", "#4a2a10"],
  spark: ["#fffbd0", "#fcdf30", "#e0a010", "#9a5e0a"],
  brass: ["#d8c48a", "#a8925a", "#6f6038", "#43391f"],
  verdigris: ["#a8ecc8", "#4fb08a", "#2f7a62", "#1d4c42"],
  flame: ["#fcdf30", "#fc9509", "#dd4c13", "#8a2a10"],
  char: ["#7a6a7e", "#4f4258", "#33293b", "#241c2c"],
  crystal: ["#e6fcff", "#7fe3f0", "#3aa8c8", "#1f5f86"],
  magenta: ["#ffb0e0", "#e848a8", "#a82078", "#601048"],
  cyan: ["#c8fbff", "#4fe3ff", "#1ea0c8", "#10607e"],
  water: ["#bfe6ff", "#4aa3ff", "#2a64c8", "#1a3a80"],
  moon: ["#f4f7fb", "#bcd0f0", "#7d95c8", "#4b5f94"],
  rope: ["#f0d09a", "#c48a48", "#86562a", "#52321a"],
  leaf: ["#bff59a", "#5fbf4a", "#2f8a3a", "#1c5a2a"],
  pink: ["#ffc8e0", "#f070a8", "#b83a78", "#701e48"],
  gust: ["#ffffff", "#d6e2f0", "#9aaac4", "#5b6a8a"],
  ice: ["#f2feff", "#b8ecff", "#72c0e8", "#3c80b8"],
  steel: ["#d4dae4", "#9aa4b6", "#5f6a80", "#3d4454"],
  red: ["#ffb0a0", "#f04848", "#b02030", "#6a1020"],
  blight: ["#e0b0ff", "#9a5ae0", "#5e2a9e", "#361660"],
  heal: ["#e0ffc0", "#58d070", "#2f9e4f", "#1a6a36"],
  ember: ["#ffd0a0", "#ff7a3a", "#d8401c", "#8a2010"],
  teal: ["#b8fff2", "#36d6bf", "#1d9a90", "#106058"],
  azure: ["#c8e4ff", "#4a8cf0", "#2a56b8", "#1a3274"],
  gold: ["#fff3b0", "#ffc93c", "#c98a12", "#7a520a"],
  bone: ["#ffffff", "#f4ecd8", "#c8b890", "#8a7a58"],
} as const;

type RampId = keyof typeof RAMPS;
/** 0 light, 1 base, 2 shade, 3 deep; "auto" picks by position (top-left light). */
type Tone = 0 | 1 | 2 | 3 | "auto";
type Cell = { ramp: RampId; tone: Tone } | null;

class Grid {
  readonly cells: Cell[] = Array.from({ length: SIZE * SIZE }, () => null);

  get(x: number, y: number): Cell {
    return x < 0 || y < 0 || x >= SIZE || y >= SIZE ? null : (this.cells[y * SIZE + x] ?? null);
  }

  /** Paints one pixel; the outer ring stays free for the outline. */
  px(x: number, y: number, ramp: RampId, tone: Tone = "auto"): void {
    if (x >= 1 && y >= 1 && x < SIZE - 1 && y < SIZE - 1) {
      this.cells[y * SIZE + x] = { ramp, tone };
    }
  }

  clear(x: number, y: number): void {
    if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) this.cells[y * SIZE + x] = null;
  }

  fill(test: (x: number, y: number) => boolean, ramp: RampId, tone: Tone = "auto"): void {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        if (test(x, y)) this.px(x, y, ramp, tone);
      }
    }
  }

  rect(x0: number, y0: number, w: number, h: number, ramp: RampId, tone: Tone = "auto"): void {
    this.fill((x, y) => x >= x0 && y >= y0 && x < x0 + w && y < y0 + h, ramp, tone);
  }

  disc(cx: number, cy: number, r: number, ramp: RampId, tone: Tone = "auto"): void {
    this.fill((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, ramp, tone);
  }

  line(x0: number, y0: number, x1: number, y1: number, ramp: RampId, tone: Tone = "auto"): void {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) {
      this.px(
        Math.round(x0 + ((x1 - x0) * i) / steps),
        Math.round(y0 + ((y1 - y0) * i) / steps),
        ramp,
        tone,
      );
    }
  }

  /** A drop: round bottom at (cx, cy) radius r, tapering to a point `tip` rows above. */
  drop(cx: number, cy: number, r: number, tip: number, ramp: RampId): void {
    this.disc(cx, cy, r, ramp);
    this.fill(
      (x, y) => y < cy && y >= cy - tip && Math.abs(x - cx) <= r * ((y - (cy - tip)) / tip),
      ramp,
    );
  }
}

/** Resolves "auto" tones: light where the top or left edge is open, shade on the bottom-right. */
function shade(g: Grid): Array<{ ramp: RampId; tone: 0 | 1 | 2 | 3 } | null> {
  return g.cells.map((cell, i) => {
    if (!cell) return null;
    if (cell.tone !== "auto") return { ramp: cell.ramp, tone: cell.tone };
    const x = i % SIZE;
    const y = Math.floor(i / SIZE);
    const same = (dx: number, dy: number) => g.get(x + dx, y + dy)?.ramp === cell.ramp;
    if (!same(0, -1) || !same(-1, 0)) return { ramp: cell.ramp, tone: 0 };
    if (!same(0, 1) || !same(1, 0)) return { ramp: cell.ramp, tone: 2 };
    return { ramp: cell.ramp, tone: 1 };
  });
}

const CHARS = "abcdefghijlmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Shades, outlines and packs a grid into a PixelIcon ("k" is the outline). */
function finish(g: Grid): PixelIcon {
  const tones = shade(g);
  const colours = tones.map((t) => (t ? RAMPS[t.ramp][t.tone] : null));
  for (let i = 0; i < colours.length; i++) {
    if (colours[i] !== null) continue;
    const x = i % SIZE;
    const y = Math.floor(i / SIZE);
    const near = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].some(([dx = 0, dy = 0]) => {
      const nx = x + dx;
      const ny = y + dy;
      return nx >= 0 && ny >= 0 && nx < SIZE && ny < SIZE && tones[ny * SIZE + nx] !== null;
    });
    if (near) colours[i] = OUTLINE;
  }
  const palette: Record<string, string> = { k: OUTLINE };
  const byColour = new Map<string, string>([[OUTLINE, "k"]]);
  const rows: string[] = [];
  for (let y = 0; y < SIZE; y++) {
    let row = "";
    for (let x = 0; x < SIZE; x++) {
      const colour = colours[y * SIZE + x];
      if (!colour) {
        row += ".";
        continue;
      }
      let ch = byColour.get(colour);
      if (!ch) {
        ch = CHARS[byColour.size - 1] as string;
        byColour.set(colour, ch);
        palette[ch] = colour;
      }
      row += ch;
    }
    rows.push(row);
  }
  return { width: SIZE, height: SIZE, rows, palette };
}

const PAINTERS: Readonly<Record<StatusId, (g: Grid) => void>> = {
  /** A stoppered flask of bubbling green poison. */
  poisoned: (g) => {
    g.disc(7.5, 10, 4.3, "glass");
    g.rect(6, 3, 4, 4, "glass");
    g.rect(5, 1, 6, 2, "cork");
    g.fill((x, y) => y >= 9 && (x - 7.5) ** 2 + (y - 10) ** 2 <= 3.3 ** 2, "toxic");
    g.px(6, 10, "toxic", 0);
    g.px(9, 11, "glass", 0);
    g.px(7, 7, "toxic", 1);
    g.px(8, 5, "toxic", 0);
    g.px(5, 8, "glass", 0);
  },
  /** A crackling yellow starburst with a white-hot core. */
  shocked: (g) => {
    const rays: Array<Array<[number, number]>> = [
      [
        [7, 5],
        [8, 3],
        [7, 1],
      ],
      [
        [10, 7],
        [12, 8],
        [14, 7],
      ],
      [
        [8, 10],
        [7, 12],
        [8, 14],
      ],
      [
        [5, 8],
        [3, 7],
        [1, 8],
      ],
      [
        [10, 5],
        [12, 3],
      ],
      [
        [5, 10],
        [3, 12],
      ],
      [
        [5, 5],
        [3, 3],
      ],
      [
        [10, 10],
        [12, 12],
      ],
    ];
    for (const ray of rays) {
      let [px, py] = [7.5, 7.5];
      for (const [x, y] of ray) {
        g.line(Math.round(px), Math.round(py), x, y, "spark", 1);
        [px, py] = [x, y];
      }
    }
    g.disc(7.5, 7.5, 2.5, "spark");
    g.rect(7, 7, 2, 2, "spark", 0);
  },
  /** A dull brass coin eaten by verdigris, with a dark crack. */
  tarnished: (g) => {
    g.disc(7.5, 7.5, 6, "brass");
    g.fill((x, y) => (x - 7.5) ** 2 + (y - 7.5) ** 2 <= 3.6 ** 2, "brass", 2);
    g.disc(10.5, 10, 2, "verdigris");
    g.disc(4.5, 5.5, 1.3, "verdigris");
    g.px(9, 4, "verdigris", 1);
    g.px(4, 10, "verdigris", 1);
    g.line(6, 2, 8, 6, "ink");
    g.line(8, 6, 7, 9, "ink");
  },
  /** Flames licking up from a bed of charred coals. */
  scorched: (g) => {
    g.rect(2, 11, 12, 3, "char");
    g.drop(5, 8.5, 2.2, 6, "flame");
    g.drop(10.5, 8, 2.5, 7, "flame");
    g.px(5, 9, "flame", 0);
    g.px(5, 8, "flame", 0);
    g.px(10, 8, "flame", 0);
    g.px(11, 9, "flame", 0);
    g.px(10, 7, "flame", 0);
    g.px(4, 12, "ember", 1);
    g.px(8, 12, "ember", 1);
    g.px(12, 13, "ember", 2);
  },
  /** A crystal split clean down the middle, the halves pushed apart. */
  fractured: (g) => {
    const diamond = (cx: number) => (x: number, y: number) =>
      Math.abs(x - cx) / 4.6 + Math.abs(y - 7.5) / 6.6 <= 1;
    g.fill((x, y) => x <= 6 && diamond(6.5)(x + 1, y), "crystal");
    g.fill((x, y) => x >= 9 && diamond(8.5)(x - 1, y), "crystal");
    g.px(4, 5, "crystal", 0);
    g.px(10, 5, "crystal", 0);
  },
  /** A screen torn into shifted magenta and cyan scanlines. */
  glitched: (g) => {
    const rows: Array<[number, number, number, RampId]> = [
      [2, 3, 8, "magenta"],
      [3, 5, 8, "magenta"],
      [4, 2, 6, "cyan"],
      [5, 4, 9, "magenta"],
      [6, 7, 7, "cyan"],
      [7, 2, 7, "magenta"],
      [8, 6, 8, "cyan"],
      [9, 3, 6, "cyan"],
      [10, 5, 9, "magenta"],
      [11, 2, 5, "cyan"],
      [12, 8, 6, "magenta"],
      [13, 4, 7, "cyan"],
    ];
    for (const [y, x, w, ramp] of rows) {
      g.rect(x, y, w, 1, ramp, y % 2 === 0 ? 1 : 2);
    }
    g.px(3, 2, "magenta", 0);
    g.px(11, 4, "cyan", 0);
    g.px(12, 9, "cyan", 0);
  },
  /** Three water drops falling together. */
  soaked: (g) => {
    g.drop(5.5, 10, 3.2, 6, "water");
    g.drop(11.5, 5, 2, 4, "water");
    g.drop(11.5, 12, 1.6, 3, "water");
    g.px(4, 9, "water", 0);
    g.px(4, 10, "water", 0);
  },
  /** A big pale Z with a little z above it. */
  asleep: (g) => {
    g.rect(2, 6, 8, 2, "moon");
    g.rect(2, 12, 8, 2, "moon");
    for (let i = 0; i < 4; i++) {
      g.rect(7 - i * 2, 8 + i, 3, 1, "moon");
    }
    g.rect(10, 1, 4, 1, "moon", 0);
    g.px(12, 2, "moon", 1);
    g.px(11, 3, "moon", 1);
    g.rect(10, 4, 4, 1, "moon", 2);
  },
  /** A rope net knotted tight. */
  snared: (g) => {
    g.fill(
      (x, y) =>
        x >= 2 && x <= 13 && y >= 2 && y <= 13 && ((x + y) % 4 === 1 || (x - y + 16) % 4 === 1),
      "rope",
      1,
    );
    g.fill((x, y) => x >= 2 && x <= 13 && y >= 2 && y <= 13 && (x + y) % 4 === 1, "rope", 0);
    g.fill((x, y) => (x === 2 || x === 13 || y === 2 || y === 13) && (x + y) % 2 === 0, "rope", 2);
    for (const [x, y] of [
      [4, 5],
      [8, 5],
      [6, 7],
      [10, 7],
      [4, 9],
      [8, 9],
      [6, 11],
      [10, 11],
    ] as const) {
      g.px(x + 1, y - 2, "rope", 2);
    }
  },
  /** A dizzy pink spiral. */
  rattled: (g) => {
    for (let t = 0; t <= 5.2 * Math.PI; t += 0.05) {
      const r = 0.35 * t + 0.3;
      const lit = Math.cos(t) + Math.sin(t);
      const tone = lit < -0.6 ? 0 : lit > 0.6 ? 2 : 1;
      g.px(Math.round(7.5 + r * Math.cos(t)), Math.round(7.5 + r * Math.sin(t)), "pink", tone);
    }
    g.px(7, 7, "pink", 0);
    g.px(8, 8, "pink", 0);
  },
  /** Three curling gusts of wind. */
  buffeted: (g) => {
    const gust = (y: number, x0: number, x1: number) => {
      g.line(x0, y, x1, y, "gust", 0);
      g.line(x0 + 1, y + 1, x1 - 1, y + 1, "gust", 2);
      g.px(x1 + 1, y - 1, "gust", 1);
      g.px(x1 + 1, y - 2, "gust", 1);
      g.px(x1, y - 3, "gust", 1);
      g.px(x1 - 1, y - 2, "gust", 2);
    };
    gust(4, 1, 9);
    gust(8, 4, 12);
    gust(12, 1, 7);
  },
  /** A thermometer with its blue column sunk to the bulb. */
  chilled: (g) => {
    g.rect(6, 1, 4, 10, "glass");
    g.disc(7.5, 11.5, 2.9, "ice");
    g.disc(7.5, 11.5, 2.2, "water");
    g.rect(7, 7, 2, 4, "water", 1);
    g.rect(7, 2, 2, 5, "glass", 0);
    g.px(6, 11, "water", 0);
    for (const y of [3, 5, 7]) {
      g.px(11, y, "ink");
      g.px(12, y, "ink");
    }
  },
  /** An ice block seen corner-on: bright top, lit left face, shaded right face. */
  frozen: (g) => {
    const slope = 3 / 5.5;
    g.fill(
      (x, y) => {
        const top = 4.5 + (x - 2) * slope;
        return x >= 2 && x <= 7 && y >= top && y <= top + 7;
      },
      "ice",
      1,
    );
    g.fill(
      (x, y) => {
        const top = 4.5 + (13 - x) * slope;
        return x >= 8 && x <= 13 && y >= top && y <= top + 7;
      },
      "ice",
      2,
    );
    g.fill((x, y) => Math.abs(x - 7.5) / 5.6 + Math.abs(y - 4.5) / 3.1 <= 1, "ice", 0);
    g.px(4, 8, "glass", 0);
    g.px(4, 9, "glass", 0);
    g.px(5, 10, "ice", 0);
    g.px(11, 10, "ice", 3);
    g.px(10, 11, "ice", 3);
    g.px(6, 3, "glass", 0);
    g.px(7, 3, "glass", 0);
  },
  /** A spent stamina battery: one red sliver left. */
  winded: (g) => {
    g.rect(1, 4, 12, 8, "steel");
    g.rect(13, 6, 1, 4, "steel", 2);
    g.rect(3, 6, 8, 4, "char", 3);
    g.rect(3, 6, 2, 4, "red");
  },
  /** A dripping purple goo blot with hollow eyes. */
  blighted: (g) => {
    g.disc(7.5, 6.5, 5, "blight");
    g.rect(4, 9, 2, 4, "blight");
    g.rect(9, 9, 2, 5, "blight");
    g.rect(7, 10, 1, 2, "blight", 2);
    g.px(4, 13, "blight", 2);
    g.px(5, 4, "blight", 0);
    g.rect(5, 6, 2, 2, "ink");
    g.rect(9, 6, 2, 2, "ink");
  },
  /** A green healing cross with a sparkle. */
  regenerating: (g) => {
    g.rect(6, 2, 4, 11, "heal");
    g.rect(2, 6, 11, 4, "heal");
    g.px(13, 2, "bone", 0);
    g.px(12, 1, "bone", 1);
    g.px(12, 3, "bone", 1);
    g.px(11, 2, "bone", 1);
  },
  /** A bold orange arrow pointing up. */
  invigorated: (g) => {
    g.fill((x, y) => y >= 1 && y <= 7 && Math.abs(x - 7.5) <= y - 0.5, "ember");
    g.rect(5, 8, 6, 6, "ember");
  },
  /** A teal double chevron darting sideways. */
  evading: (g) => {
    for (const ox of [0, 6]) {
      g.fill((x, y) => {
        const d = x - ox - 2 - (6 - Math.abs(y - 7.5) + 0.5);
        return y >= 2 && y <= 13 && d <= 0 && d >= -2.6;
      }, "teal");
    }
  },
  /** A blue shield with a gold rim stripe. */
  warded: (g) => {
    g.fill((x, y) => {
      if (y < 2 || y > 13 || x < 2 || x > 13) return false;
      if (y <= 8) return true;
      return Math.abs(x - 7.5) <= 6 - (y - 8) * 1.15;
    }, "azure");
    g.rect(7, 3, 2, 9, "gold");
  },
  /** A red and white target. */
  focused: (g) => {
    g.disc(7.5, 7.5, 6.3, "red");
    g.disc(7.5, 7.5, 4.6, "bone", 1);
    g.disc(7.5, 7.5, 3.2, "red");
    g.rect(7, 7, 2, 2, "bone", 0);
  },
  /** A yellow exclamation mark. */
  alert: (g) => {
    g.fill((x, y) => y >= 1 && y <= 9 && Math.abs(x - 7.5) <= 2 - y * 0.12, "gold");
    g.rect(6, 11, 4, 3, "gold");
  },
};

function draw(id: StatusId): PixelIcon {
  const g = new Grid();
  PAINTERS[id](g);
  return finish(g);
}

/** One icon per status id, for battle UI (draw with `iconCanvas` from pixel-icons.ts). */
export const STATUS_ICONS: Readonly<Record<StatusId, PixelIcon>> = Object.fromEntries(
  (Object.keys(PAINTERS) as StatusId[]).map((id) => [id, draw(id)]),
) as Record<StatusId, PixelIcon>;

/** The status's icon, for battle UI. */
export function statusIcon(id: StatusId): PixelIcon {
  return STATUS_ICONS[id];
}
