// Variant signature marks on the finished 48 px sprite (ADR-0045). Like the
// Charged bolts (ADR-0042) they are drawn after scaling so they keep a fixed
// pixel weight, and each variant gets a mark beyond its colour that reads at
// 48 px: Runed glowing rune glyphs; Blighted dark patches with purple veins;
// Titanborn a gold rim along its upper contour and a crown; Frost ice crystals and frosted tips;
// Ember glowing embers and smoke-dark tips; Abyssal a bioluminescent lateral
// line and a glowing fin edge; Verdant leaf sprouts. Marks recolour the coat,
// except crystals, sprouts and the crown, which add a few pixels above the
// back or head with their own outline, inside the frame and above the ground.

export type MarkCanvas = {
  codes: Int16Array;
  slots: Int8Array;
  size: number;
  empty: number;
  outline: number;
  /** Code of a glow (fx) shade 0-7. */
  fx: (shade: number) => number;
  /** Whether a code is a coat colour (primary, secondary, accent or the Chimera coat). */
  isCoat: (code: number) => boolean;
  /** Shade 0-7 of a code (its place on its own four-tone ramp, dark to light). */
  shade?: (code: number) => number;
  /** OKLab lightness 0-1 of a code as drawn (ADR-0051); absent: judged by shade. */
  lightness?: (code: number) => number;
  /** Slot indices. */
  body: number;
  tail: number;
  head: number;
  crest: number;
  wings: number;
  /** Feature slot indices on the head top (ears, horns). */
  tops: ReadonlySet<number>;
  /** The slot index added pixels take. */
  markIndex: number;
  ground: number;
  margin: number;
  /** Rightmost column added pixels may use (the fit box). */
  maxX: number;
};

type Box = { x0: number; y0: number; x1: number; y1: number };

function boxOf(cv: MarkCanvas, wanted: ReadonlySet<number>): Box | null {
  let b: Box | null = null;
  const N = cv.size;
  for (let i = 0; i < N * N; i++) {
    if (cv.codes[i] === cv.empty || !wanted.has(cv.slots[i] as number)) continue;
    const x = i % N;
    const y = Math.floor(i / N);
    if (!b) b = { x0: x, y0: y, x1: x, y1: y };
    else {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
    }
  }
  return b;
}

const inside = (cv: MarkCanvas, x: number, y: number) =>
  x >= 0 && y >= 0 && x < cv.size && y < cv.size;

function coatAt(cv: MarkCanvas, x: number, y: number, wanted: ReadonlySet<number>): boolean {
  if (!inside(cv, x, y)) return false;
  const i = y * cv.size + x;
  return wanted.has(cv.slots[i] as number) && cv.isCoat(cv.codes[i] as number);
}

/** Topmost coat pixel of `wanted` in column x, or -1. */
function topCoat(cv: MarkCanvas, x: number, wanted: ReadonlySet<number>): number {
  for (let y = 0; y < cv.size; y++) if (coatAt(cv, x, y, wanted)) return y;
  return -1;
}

function topAny(cv: MarkCanvas, x: number, wanted: ReadonlySet<number>): number {
  for (let y = 0; y < cv.size; y++) {
    const i = y * cv.size + x;
    if (cv.codes[i] !== cv.empty && wanted.has(cv.slots[i] as number)) return y;
  }
  return -1;
}

/**
 * Paints a glyph over the coat: `#` core, `+` second tone, and a one-pixel
 * rim of `rim` around the core where it lies on coat. Returns painted count.
 */
function paintGlyph(
  cv: MarkCanvas,
  glyph: readonly string[],
  ox: number,
  oy: number,
  core: number,
  rim: number | null,
  wanted: ReadonlySet<number>,
  second = core,
): number {
  const N = cv.size;
  const mark = new Map<number, number>();
  glyph.forEach((row, gy) => {
    [...row].forEach((ch, gx) => {
      const x = ox + gx;
      const y = oy + gy;
      if (ch === "." || !coatAt(cv, x, y, wanted)) return;
      mark.set(y * N + x, ch === "+" ? second : core);
    });
  });
  if (rim !== null) {
    for (const i of [...mark.keys()]) {
      const x = i % N;
      const y = Math.floor(i / N);
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ] as const) {
        const j = ny * N + nx;
        if (!mark.has(j) && coatAt(cv, nx, ny, wanted)) cv.codes[j] = rim;
      }
    }
  }
  for (const [i, c] of mark) cv.codes[i] = c;
  return mark.size;
}

/**
 * Adds a small shape above the silhouette (`#` core, `+` second tone): only
 * into empty pixels inside the frame, it must touch the creature, and every
 * added pixel next to empty space gets an outline rim.
 */
function addShape(
  cv: MarkCanvas,
  glyph: readonly string[],
  ox: number,
  oy: number,
  core: number,
  second: number,
): number {
  const N = cv.size;
  const free = (x: number, y: number) =>
    x >= cv.margin &&
    y >= cv.margin &&
    x <= Math.min(N - 1 - cv.margin, cv.maxX) &&
    y <= cv.ground - 1 &&
    cv.codes[y * N + x] === cv.empty;
  const add = new Map<number, number>();
  glyph.forEach((row, gy) => {
    [...row].forEach((ch, gx) => {
      const x = ox + gx;
      const y = oy + gy;
      if (ch === "." || !inside(cv, x, y)) return;
      if (!free(x, y)) return;
      add.set(y * N + x, ch === "+" ? second : core);
    });
  });
  if (add.size === 0) return 0;
  // Rim: empty 4-neighbours (sides and top) of added pixels become outline where room allows.
  const rim = new Set<number>();
  for (const i of add.keys()) {
    const x = i % N;
    const y = Math.floor(i / N);
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
    ] as const) {
      if (free(nx, ny) && !add.has(ny * N + nx)) rim.add(ny * N + nx);
    }
  }
  // Shape and rim together must rest on the creature along at least two
  // pixel edges (never float, never balance on one pixel; ADR-0048), the
  // same rule the gate's loneMarks check applies.
  let contacts = 0;
  for (const i of [...add.keys(), ...rim]) {
    const x = i % N;
    const y = Math.floor(i / N);
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ] as const) {
      const j = ny * N + nx;
      if (!inside(cv, nx, ny) || add.has(j) || rim.has(j)) continue;
      if (cv.codes[j] !== cv.empty) contacts++;
    }
  }
  if (contacts < 2) return 0;
  for (const [i, c] of add) {
    cv.codes[i] = c;
    cv.slots[i] = cv.markIndex;
  }
  for (const i of rim) {
    cv.codes[i] = cv.outline;
    cv.slots[i] = cv.markIndex;
  }
  return add.size;
}

/** A small deterministic hash of a creature's silhouette (so marks differ per creature). */
function silhouetteSeed(cv: MarkCanvas): number {
  let h = 2166136261;
  for (let i = 0; i < cv.size * cv.size; i++) {
    if (cv.codes[i] === cv.empty) continue;
    h = Math.imul(h ^ i, 16777619) >>> 0;
  }
  return h;
}

const RUNES: readonly (readonly string[])[] = [
  [".#.", "##.", ".##", ".#.", ".#."],
  ["#..", "##.", "#.#", "#..", "#.."],
  ["#.#", ".#.", "###", ".#.", ".#."],
  [".#.", "###", ".#.", "#.#", "#.#"],
];

/** Runed: two or three bright rune glyphs, each with a dark rim, along the flank. */
export function runeGlyphs(cv: MarkCanvas): number {
  const coat = new Set([cv.body]);
  const b = boxOf(cv, coat);
  if (!b) return 0;
  const w = b.x1 - b.x0;
  const seed = silhouetteSeed(cv);
  const count = w >= 18 ? 3 : 2;
  const cy = Math.round((b.y0 + b.y1) / 2) - 2;
  let n = 0;
  for (let k = 0; k < count; k++) {
    const glyph = RUNES[(seed >>> (k * 3)) % RUNES.length] as readonly string[];
    const cx = b.x0 + Math.round((w * (k + 1)) / (count + 1)) - 1;
    // On a slim or coiled trunk the middle row can miss the coat: slide the
    // glyph up or down to where most of it lands on the coat (ADR-0048).
    let best = cy + (k % 2);
    let bestHits = -1;
    for (const dy of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
      const oy = cy + (k % 2) + dy;
      let hits = 0;
      glyph.forEach((row, gy) => {
        [...row].forEach((ch, gx) => {
          if (ch !== "." && coatAt(cv, cx + gx, oy + gy, coat)) hits++;
        });
      });
      if (hits > bestHits) {
        bestHits = hits;
        best = oy;
      }
    }
    n += paintGlyph(cv, glyph, cx, best, cv.fx(7), cv.fx(0), coat);
  }
  return n;
}

/** Blighted: dark corruption patches with bright purple veins branching out of them. */
export function blightVeins(cv: MarkCanvas): number {
  const coat = new Set([cv.body, cv.tail, cv.head]);
  const b = boxOf(cv, new Set([cv.body]));
  if (!b) return 0;
  const N = cv.size;
  let seed = silhouetteSeed(cv) | 1;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  let n = 0;
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  for (const fx of [0.3, 0.68]) {
    const px = b.x0 + Math.round(w * fx);
    const py = b.y0 + Math.round(h * (0.35 + rand() * 0.3));
    // Patch: a dark blot of radius 2-3.
    const r = 2 + (rand() < 0.5 ? 0.6 : 0);
    for (let y = -3; y <= 3; y++) {
      for (let x = -3; x <= 3; x++) {
        if (x * x + y * y > r * r) continue;
        if (!coatAt(cv, px + x, py + y, coat)) continue;
        cv.codes[(py + y) * N + px + x] = x * x + y * y <= 1 ? cv.fx(0) : cv.fx(1);
        n++;
      }
    }
    // Veins: three bright branching lines walking out of the patch.
    for (let v = 0; v < 3; v++) {
      const a = rand() * Math.PI * 2;
      let x = px + Math.round(Math.cos(a) * r);
      let y = py + Math.round(Math.sin(a) * r);
      for (let step = 0; step < 6; step++) {
        x += Math.round(Math.cos(a) + (rand() - 0.5));
        y += Math.round(Math.sin(a) + (rand() - 0.5));
        if (!coatAt(cv, x, y, coat)) break;
        cv.codes[y * N + x] = cv.fx(step < 3 ? 6 : 5);
        n++;
      }
    }
  }
  return n;
}

/** Crown points, widest first: `#` gold, `.` gap. The band row is drawn below them. */
const CROWNS: readonly (readonly string[])[] = [
  ["#.#.#", "#####"],
  ["#.#", "###"],
];

/**
 * Titanborn (ADR-0050, ADR-0051): a gold rim that follows the creature's own
 * shading, and a crown seated on the head (ADR-0048). No plates: along the
 * upper contour of the body, head, tail and crest, the coat rows right under
 * the outline are recoloured to the gold ramp, keeping the coat's light and
 * dark, so the gold reads as polish on the animal, not armour stamped over it.
 * Legs, wings, bellies and faces below the top rows keep their coat. Pixels
 * keep their slot (nothing is added), so nothing can float.
 *
 * The brightest gold (fx 7) belongs to the crown alone, so there is only ever
 * one crown to read: the rim's lit row is at most fx 6, and the tips of
 * spikes along the contour (a tortoise's scutes, a seahorse's crest, a fin's
 * rays) take the deep gold for one row, so a jagged back never reads as a
 * second row of crown points. A pale coat takes a single row of softer gold.
 */
export function titanPlating(cv: MarkCanvas): number {
  const N = cv.size;
  const rim = new Set([cv.body, cv.head, cv.tail, cv.crest]);
  const shade = cv.shade ?? (() => 4);
  const tops: number[] = [];
  for (let x = 0; x < N; x++) {
    const t = topAnySlot(cv, x);
    tops.push(t < 0 || !rim.has(cv.slots[t * N + x] as number) ? -1 : t);
  }
  const light = cv.lightness ?? ((c: number) => (shade(c) >= 7 ? 0.9 : 0.5));
  let n = 0;
  for (let x = 0; x < N; x++) {
    // The column's topmost pixel must be this creature's outline over a rim
    // part (not an ear, horn, wing or leg); then gold the coat right under it.
    const top = tops[x] as number;
    if (top < 0) continue;
    // A spike tip on the back, tail or crest keeps its coat: gold there would
    // read as a crown point. The head keeps its gold (the crown sits there).
    const onHead = cv.slots[top * N + x] === cv.head;
    if (!onHead && spikeTip(tops, x)) continue;
    const spike = !onHead && (spikeTip(tops, x - 1) || spikeTip(tops, x + 1));
    // A pale coat (a white hare, a cream ram, a frost deer) takes one row of
    // the palest gold, a soft sheen rather than a glaring yellow band.
    const first = firstCoat(cv, x, top, rim);
    const pale = first >= 0 && light(cv.codes[first * N + x] as number) >= PALE_L;
    const depth = spike || pale ? 1 : 2;
    let d = 0;
    for (let y = top; y < N && d < depth; y++) {
      const i = y * N + x;
      if (cv.codes[i] === cv.outline) {
        if (d > 0) break;
        continue;
      }
      if (!coatAt(cv, x, y, rim)) break;
      const lit = shade(cv.codes[i] as number) >= 4;
      cv.codes[i] = cv.fx(rimShade(d, lit, spike, pale));
      n++;
      d++;
    }
  }
  n += seatCrown(cv);
  return n;
}

/** OKLab lightness at or above which a coat pixel is pale (ADR-0051). */
export const PALE_L = 0.75;

/**
 * The fx shade of a rim pixel: row d under the outline, on a lit or shaded
 * coat pixel, on a spike tip or along the contour, on a pale or other coat.
 * Four tones with hard breaks. Along a coloured coat fx 7 is left to the
 * crown; a pale coat takes the palest gold (fx 7, low chroma) as a soft sheen.
 */
function rimShade(d: number, lit: boolean, spike: boolean, pale: boolean): number {
  if (spike) return lit ? 5 : 4;
  if (pale) return lit ? 7 : 6;
  if (d === 0) return lit ? 6 : 5;
  return lit ? 5 : 4;
}

/**
 * Whether column x is on the tip of a spike on the upper contour: a run of at
 * most two columns at the same height with the contour lower on both sides
 * (a scute, a crest ray, a fin point, an ear-like flare), so gold there would
 * stand up like a crown point.
 */
export function spikeTip(tops: readonly number[], x: number): boolean {
  const t = tops[x] as number;
  if (t < 0) return false;
  let l = x;
  while (l - 1 >= 0 && tops[l - 1] === t) l--;
  let r = x;
  while (r + 1 < tops.length && tops[r + 1] === t) r++;
  if (r - l + 1 > 2) return false;
  const lower = (v: number | undefined) => v === undefined || v < 0 || v > t;
  return lower(tops[l - 1]) && lower(tops[r + 1]);
}

/** Row of the first rim coat pixel under the outline at the top of column x, or -1. */
function firstCoat(cv: MarkCanvas, x: number, top: number, rim: ReadonlySet<number>): number {
  for (let y = top; y < cv.size; y++) {
    if (cv.codes[y * cv.size + x] === cv.outline) continue;
    return coatAt(cv, x, y, rim) ? y : -1;
  }
  return -1;
}

/** Topmost non-empty pixel of any slot in column x, or -1. */
function topAnySlot(cv: MarkCanvas, x: number): number {
  for (let y = 0; y < cv.size; y++) if (cv.codes[y * cv.size + x] !== cv.empty) return y;
  return -1;
}

/**
 * A crown seated on the head (ADR-0048). It is placed only where the head's
 * own top contour is the creature's top (no ear, horn or crest above it) and
 * nearly flat (within one row across the crown's width). Its band replaces
 * the head's top outline row and the row under it, so the whole width rests
 * on the head; the points rise two rows above with an outline rim. No such
 * place on the head: no crown (it never floats).
 */
export function seatCrown(cv: MarkCanvas): number {
  const N = cv.size;
  const headSet = new Set([cv.head]);
  const head = boxOf(cv, headSet);
  if (!head) return 0;
  const cx = (head.x0 + head.x1) / 2;
  for (const points of CROWNS) {
    const w = (points[0] as string).length;
    const candidates: Array<{ x0: number; band: number; cost: number }> = [];
    for (let x0 = head.x0; x0 + w - 1 <= head.x1; x0++) {
      let lo = N;
      let hi = -1;
      let ok = true;
      for (let x = x0; x < x0 + w && ok; x++) {
        const t = topAnySlot(cv, x);
        if (t < 0 || cv.slots[t * N + x] !== cv.head) ok = false;
        else {
          lo = Math.min(lo, t);
          hi = Math.max(hi, t);
        }
      }
      if (!ok || hi - lo > 1) continue;
      // The band sits on the lower top row, in the head's upper part (never
      // on a snout that juts out below a mane); both band rows must be head.
      const band = hi;
      if (band > head.y0 + (head.y1 - head.y0) * 0.4) ok = false;
      for (let x = x0; x < x0 + w && ok; x++) {
        for (const y of [band, band + 1]) {
          if (cv.slots[y * N + x] !== cv.head || cv.codes[y * N + x] === cv.empty) ok = false;
        }
      }
      // Room for the points and their rim, inside the frame and the fit box.
      const top = band - points.length - 1;
      if (top < cv.margin || x0 - 1 < cv.margin || x0 + w > Math.min(N - 1 - cv.margin, cv.maxX))
        ok = false;
      if (!ok) continue;
      candidates.push({ x0, band, cost: Math.abs(x0 + (w - 1) / 2 - cx) });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, c) => a.cost - c.cost);
    const { x0, band } = candidates[0] as { x0: number; band: number };
    let n = 0;
    const set = (x: number, y: number, c: number) => {
      cv.codes[y * N + x] = c;
      cv.slots[y * N + x] = cv.markIndex;
      n++;
    };
    // Band: two rows over the head's top, bright then shaded.
    for (let x = x0; x < x0 + w; x++) {
      set(x, band, cv.fx(6));
      set(x, band + 1, cv.fx(3));
    }
    // Points above the band, then an outline rim on their empty sides.
    const added: number[] = [];
    points.forEach((row, r) => {
      const y = band - points.length + r;
      [...row].forEach((ch, k) => {
        const x = x0 + k;
        if (ch !== "#") return;
        set(x, y, r === points.length - 1 ? cv.fx(5) : cv.fx(7));
        added.push(y * N + x);
      });
    });
    for (const i of added) {
      const x = i % N;
      const y = Math.floor(i / N);
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
      ] as const) {
        if (!inside(cv, nx, ny) || cv.codes[ny * N + nx] !== cv.empty) continue;
        if (nx > cv.maxX) continue;
        set(nx, ny, cv.outline);
      }
    }
    // The band's ends get an outline where they meet empty space.
    for (const x of [x0 - 1, x0 + w]) {
      for (const y of [band, band + 1]) {
        if (inside(cv, x, y) && cv.codes[y * N + x] === cv.empty && x <= cv.maxX)
          set(x, y, cv.outline);
      }
    }
    return n;
  }
  return 0;
}

/** The tail's far end and the tops of ears, horns and crests: where tips get frost or soot. */
function tipPixels(cv: MarkCanvas): number[] {
  const N = cv.size;
  const out: number[] = [];
  const body = boxOf(cv, new Set([cv.body]));
  const tail = boxOf(cv, new Set([cv.tail]));
  if (body && tail) {
    const cx = (body.x0 + body.x1) / 2;
    const cy = (body.y0 + body.y1) / 2;
    const px: Array<[number, number]> = [];
    for (let i = 0; i < N * N; i++) {
      if (cv.slots[i] !== cv.tail || !cv.isCoat(cv.codes[i] as number)) continue;
      const x = i % N;
      const y = Math.floor(i / N);
      px.push([i, Math.hypot(x - cx, y - cy)]);
    }
    px.sort((a, b) => b[1] - a[1]);
    out.push(...px.slice(0, 5).map(([i]) => i));
  }
  const tops = new Set([cv.crest, ...cv.tops]);
  const crest = boxOf(cv, tops);
  if (crest) {
    for (let x = crest.x0; x <= crest.x1; x++) {
      for (let y = crest.y0; y <= crest.y0 + 2 && y <= crest.y1; y++) {
        const i = y * N + x;
        if (tops.has(cv.slots[i] as number) && cv.isCoat(cv.codes[i] as number)) out.push(i);
      }
    }
  }
  return out;
}

const FROST_SHARD: readonly string[] = [".#.", ".#.", "#+#", ".#."];

/** Frost: frosted (white) tips and two small ice crystals standing on the back. */
export function frostCrystals(cv: MarkCanvas): number {
  let n = 0;
  for (const i of tipPixels(cv)) {
    cv.codes[i] = cv.fx(7);
    n++;
  }
  const back = new Set([cv.body]);
  const b = boxOf(cv, back);
  if (!b) return n;
  // Two shards; where one cannot rest on the back (ADR-0048), try further along.
  let placed = 0;
  for (const f of [0.35, 0.68, 0.52, 0.22, 0.82]) {
    if (placed >= 2) break;
    const x = b.x0 + Math.round((b.x1 - b.x0) * f);
    const t = topAny(cv, x, back);
    if (t < 0) continue;
    const added = addShape(cv, FROST_SHARD, x - 1, t - FROST_SHARD.length, cv.fx(7), cv.fx(5));
    if (added > 0) placed++;
    n += added;
  }
  return n;
}

/** Ember: glowing embers on the coat and smoke-dark tips. */
export function emberMarks(cv: MarkCanvas): number {
  const N = cv.size;
  let n = 0;
  for (const i of tipPixels(cv)) {
    cv.codes[i] = cv.outline;
    n++;
  }
  const coat = new Set([cv.body, cv.tail]);
  const b = boxOf(cv, new Set([cv.body]));
  if (!b) return n;
  let seed = silhouetteSeed(cv) | 1;
  const rand = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507) >>> 0;
    seed = (seed ^ (seed >>> 13)) >>> 0;
    return seed / 4294967296;
  };
  // Five embers: a bright 1-2 px core with an orange glow pixel below it.
  for (let k = 0; k < 5; k++) {
    const x = b.x0 + 1 + Math.floor(rand() * Math.max(1, b.x1 - b.x0 - 1));
    const top = topCoat(cv, x, coat);
    if (top < 0) continue;
    const y = top + 1 + Math.floor(rand() * 3);
    if (!coatAt(cv, x, y, coat)) continue;
    cv.codes[y * N + x] = cv.fx(7);
    if (coatAt(cv, x, y + 1, coat)) cv.codes[(y + 1) * N + x] = cv.fx(4);
    if (coatAt(cv, x + 1, y, coat) && k % 2 === 0) cv.codes[y * N + x + 1] = cv.fx(6);
    n++;
  }
  return n;
}

/** Abyssal: a bioluminescent lateral line of glowing spots and a glowing edge along the back and tail. */
export function abyssalLights(cv: MarkCanvas): number {
  const N = cv.size;
  const coat = new Set([cv.body, cv.tail]);
  const b = boxOf(cv, new Set([cv.body]));
  if (!b) return 0;
  let n = 0;
  // Fin edge: the first coat pixel under the outline along the top.
  const all = boxOf(cv, coat);
  if (all) {
    for (let x = all.x0; x <= all.x1; x++) {
      const t = topCoat(cv, x, coat);
      if (t < 0) continue;
      cv.codes[t * N + x] = cv.fx(5);
      n++;
    }
  }
  // Lateral line: a spot every 4 columns at 60% of the body's height.
  const y = b.y0 + Math.round((b.y1 - b.y0) * 0.6);
  for (let x = b.x0 + 2; x <= b.x1 - 2; x += 4) {
    if (!coatAt(cv, x, y, coat)) continue;
    cv.codes[y * N + x] = cv.fx(7);
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
    ] as const) {
      if (coatAt(cv, x + dx, y + dy, coat)) cv.codes[(y + dy) * N + x + dx] = cv.fx(4);
    }
    n++;
  }
  return n;
}

const SPROUTS: readonly (readonly string[])[] = [
  ["##.+", ".#+.", "..+."],
  ["#+.##", ".#+#.", "..+.."],
];

/** Verdant: two or three leaf sprouts growing out of the back (and head). */
export function verdantSprouts(cv: MarkCanvas): number {
  const back = new Set([cv.body]);
  const b = boxOf(cv, back);
  if (!b) return 0;
  let n = 0;
  const fracs = b.x1 - b.x0 >= 18 ? [0.25, 0.55, 0.82] : [0.35, 0.72];
  fracs.forEach((f, k) => {
    const x = b.x0 + Math.round((b.x1 - b.x0) * f);
    const t = topAny(cv, x, back);
    if (t < 0) return;
    const glyph = SPROUTS[k % SPROUTS.length] as readonly string[];
    const w = (glyph[0] as string).length;
    n += addShape(cv, glyph, x - Math.floor(w / 2), t - glyph.length, cv.fx(5), cv.fx(3));
  });
  return n;
}

/**
 * Dark creatures on the navy panel (ADR-0045): a light rim along the top and
 * left edges, one pixel inside the outline, so the silhouette separates from
 * a #0b1329-ish background. `lift` maps a coat code to a lighter one.
 */
export function rimLight(cv: MarkCanvas, lift: (code: number) => number): number {
  const N = cv.size;
  const writes: number[] = [];
  for (let i = 0; i < N * N; i++) {
    const c = cv.codes[i] as number;
    if (!cv.isCoat(c)) continue;
    const x = i % N;
    const y = Math.floor(i / N);
    const up = y > 0 ? (cv.codes[i - N] as number) : cv.empty;
    const left = x > 0 ? (cv.codes[i - 1] as number) : cv.empty;
    if (up === cv.outline || left === cv.outline) writes.push(i);
  }
  for (const i of writes) cv.codes[i] = lift(cv.codes[i] as number);
  return writes.length;
}
