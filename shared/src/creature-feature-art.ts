import type { Feature, FeatureKind, FeatureSlot } from "./creature-features";

// Drawing of creature features (ADR-0045). Each feature is a small vector
// shape (thick tapered strokes, polygons, ellipses) built around its anchor
// on the composed creature, rasterised to a pixel mask, then outlined and
// shaded the way the base sprites are: a dark outline (the creature's own
// outline colour), and a 4-tone ramp lit from the top left (shadow, mid,
// light, highlight), whose shadows drift to violet in every ramp. Shapes are
// drawn behind the creature (they only fill empty pixels), except a side fin,
// which lies over the flank with its own outline. Every shape starts inside
// its parent, so it is always attached; nothing goes below the ground line.

/** Channels a feature paints with (the composer's palette channels). */
export const FEATURE_CHANNEL = { primary: 1, secondary: 2, accent: 3, horn: 6 } as const;
type Channel = (typeof FEATURE_CHANNEL)[keyof typeof FEATURE_CHANNEL];

/** Ramp shades for the four tones (shadow, mid, light, highlight). */
const TONES: Readonly<Record<number, readonly [number, number, number, number]>> = {
  1: [2, 3, 4, 6],
  2: [2, 3, 5, 6],
  3: [2, 4, 5, 7],
  6: [3, 5, 6, 7],
};

export type FeatureCanvas = {
  width: number;
  codes: Int16Array;
  slots: Int8Array;
  empty: number;
  outline: number;
  shades: number;
  /** Lowest row a feature may use (the ground line). */
  ground: number;
  /** Slot index of each part on the canvas. */
  head: number;
  body: number;
  tail: number;
  crest: number;
  wings: number;
  frontLimbs: number;
  backLimbs: number;
  /** The slot index each feature anchor writes. */
  featureIndex: (slot: FeatureSlot) => number;
  eye: { x: number; y: number } | null;
};

type P = [number, number];
/** A shape pixel: channel and an optional fixed tone (-1 = shade by light). */
type Px = { ch: Channel; tone: number };
type Shape = Map<number, Px>;

const KEY = 4096;
const key = (x: number, y: number) => (y + KEY / 2) * KEY + (x + KEY / 2);
const unkey = (k: number): P => [(k % KEY) - KEY / 2, Math.floor(k / KEY) - KEY / 2];

function put(s: Shape, x: number, y: number, ch: Channel, tone = -1): void {
  s.set(key(Math.round(x), Math.round(y)), { ch, tone });
}

function disc(s: Shape, cx: number, cy: number, r: number, ch: Channel, tone = -1): void {
  const R = Math.ceil(r);
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      if (x * x + y * y <= r * r + 0.3) put(s, cx + x, cy + y, ch, tone);
    }
  }
}

function ellipse(
  s: Shape,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  ch: Channel,
  tone = -1,
  rot = 0,
): void {
  const R = Math.ceil(Math.max(rx, ry)) + 1;
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      const u = x * c + y * sn;
      const v = -x * sn + y * c;
      if ((u * u) / (rx * rx) + (v * v) / (ry * ry) <= 1.05) put(s, cx + x, cy + y, ch, tone);
    }
  }
}

/** A thick stroke along a polyline, its radius tapering from r0 to r1. */
function stroke(s: Shape, pts: P[], r0: number, r1: number, ch: Channel, tone = -1): void {
  const lens = pts
    .slice(1)
    .map((p, i) => Math.hypot(p[0] - (pts[i] as P)[0], p[1] - (pts[i] as P)[1]));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  let done = 0;
  for (let i = 0; i < lens.length; i++) {
    const a = pts[i] as P;
    const b = pts[i + 1] as P;
    const n = Math.max(1, Math.ceil((lens[i] as number) * 3));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const along = (done + t * (lens[i] as number)) / total;
      const r = r0 + (r1 - r0) * along;
      disc(s, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, r, ch, tone);
    }
    done += lens[i] as number;
  }
}

function polygon(s: Shape, pts: P[], ch: Channel, tone = -1): void {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
    for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i] as P;
        const [xj, yj] = pts[j] as P;
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi) {
          inside = !inside;
        }
      }
      if (inside) put(s, x, y, ch, tone);
    }
  }
}

const scaleP = (pts: P[], k: number): P[] => pts.map(([x, y]) => [x * k, y * k]);
const shift = (pts: P[], dx: number, dy: number): P[] => pts.map(([x, y]) => [x + dx, y + dy]);
/** Rotates points so that +x points along (dx, dy); `flip` mirrors across that axis. */
function orient(pts: P[], dx: number, dy: number, flip = false): P[] {
  const len = Math.hypot(dx, dy) || 1;
  const c = dx / len;
  const s = dy / len;
  return pts.map(([x, y0]) => {
    const y = flip ? -y0 : y0;
    return [x * c - y * s, x * s + y * c];
  });
}

// --- placing a shape on the canvas -------------------------------------------------------

type Mode = "behind" | "over" | "mouth";

/**
 * Writes a shape at (ox, oy): its outer ring becomes outline, the rest is
 * shaded lit from the top left. `behind` fills only empty pixels; `over`
 * also paints over body pixels (a side fin), never over the head or eyes.
 */
function place(
  cv: FeatureCanvas,
  shape: Shape,
  ox: number,
  oy: number,
  slot: FeatureSlot,
  mode: Mode,
  darker = 0,
  floor = cv.ground,
): number {
  const W = cv.width;
  const own = new Map<number, Px>();
  for (const [k, px] of shape) {
    const [sx, sy] = unkey(k);
    const x = ox + sx;
    const y = oy + sy;
    if (x < 0 || y < 0 || x >= W || y > floor || y >= W) continue;
    const i = y * W + x;
    const c = cv.codes[i] as number;
    if (c !== cv.empty) {
      const s = cv.slots[i] as number;
      if (mode === "behind") continue;
      if (mode === "over" && s !== cv.body) continue;
      if (mode === "mouth" && s !== cv.head) continue;
    }
    own.set(i, px);
  }
  const inShape = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < W && y < W && own.has(y * W + x);
  const filledOther = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < W && y < W && cv.codes[y * W + x] !== cv.empty && !own.has(y * W + x);
  const writes: Array<[number, number]> = [];
  for (const [i, px] of own) {
    const x = i % W;
    const y = Math.floor(i / W);
    const nb: P[] = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    // Ring: next to empty space (over mode: also next to the body it lies on).
    const ring = nb.some(
      ([nx, ny]) => !inShape(nx, ny) && (mode !== "behind" || !filledOther(nx, ny)),
    );
    if (ring || px.tone === -2) {
      writes.push([i, cv.outline]);
      continue;
    }
    const tones = (TONES[px.ch] ?? TONES[1]) as readonly [number, number, number, number];
    let tone: number;
    if (px.tone >= 0) tone = px.tone;
    else {
      const solid = (nx: number, ny: number) => inShape(nx, ny) || filledOther(nx, ny);
      const lit = !inShape(x - 1, y) || !inShape(x, y - 1);
      const litBoth = !inShape(x - 1, y) && !inShape(x, y - 1);
      const dark = !inShape(x + 1, y) || !inShape(x, y + 1) || !inShape(x + 1, y + 1);
      tone = litBoth ? 3 : lit ? 2 : dark ? 0 : 1;
      if (!solid(x + 1, y + 1) && !lit) tone = 0;
    }
    tone = Math.max(0, tone - darker);
    writes.push([i, px.ch * cv.shades + (tones[tone] as number)]);
  }
  const index = cv.featureIndex(slot);
  for (const [i, c] of writes) {
    cv.codes[i] = c;
    cv.slots[i] = index;
  }
  return writes.length;
}

// --- anchors ---------------------------------------------------------------------------

type Box = { x0: number; y0: number; x1: number; y1: number };

function box(cv: FeatureCanvas, wanted: ReadonlySet<number>): Box | null {
  let b: Box | null = null;
  const W = cv.width;
  for (let i = 0; i < W * W; i++) {
    if (!wanted.has(cv.slots[i] as number) || cv.codes[i] === cv.empty) continue;
    const x = i % W;
    const y = Math.floor(i / W);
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

function topIn(cv: FeatureCanvas, slot: number, x: number): number {
  for (let y = 0; y < cv.width; y++) if (cv.slots[y * cv.width + x] === slot) return y;
  return -1;
}

function bottomIn(cv: FeatureCanvas, slot: number, x: number): number {
  for (let y = cv.width - 1; y >= 0; y--) if (cv.slots[y * cv.width + x] === slot) return y;
  return -1;
}

function leftIn(cv: FeatureCanvas, slot: number, y: number): number {
  for (let x = 0; x < cv.width; x++) if (cv.slots[y * cv.width + x] === slot) return x;
  return -1;
}

function rightIn(cv: FeatureCanvas, slot: number, y: number): number {
  for (let x = cv.width - 1; x >= 0; x--) if (cv.slots[y * cv.width + x] === slot) return x;
  return -1;
}

const SIZE_K = [1.1, 1.3, 1.5];

// --- the features ----------------------------------------------------------------------

const H = FEATURE_CHANNEL.horn;
const PR = FEATURE_CHANNEL.primary;
const SE = FEATURE_CHANNEL.secondary;
const AC = FEATURE_CHANNEL.accent;

/** Head-top features: a pair (far one behind, darker) or a single horn. */
function drawTop(cv: FeatureCanvas, kind: FeatureKind, k: number): void {
  const head = box(cv, new Set([cv.head]));
  if (!head) return;
  const hw = head.x1 - head.x0;
  const eyeX = cv.eye ? cv.eye.x : head.x0 + Math.round(hw * 0.6);
  // Roots: just behind the eye (near) and a little in front of it (far).
  const rootAt = (x: number): P | null => {
    const cx = Math.max(head.x0 + 1, Math.min(head.x1 - 1, Math.round(x)));
    const ty = topIn(cv, cv.head, cx);
    return ty < 0 ? null : [cx, ty + 2];
  };
  const near = rootAt(eyeX - 3 * k);
  const far = rootAt(eyeX + 1 * k);
  const pair = (build: (s: Shape) => void, farDx = 0) => {
    for (const [root, darker] of [
      [near, 0],
      [far, 1],
    ] as const) {
      if (!root) continue;
      const s: Shape = new Map();
      build(s);
      place(cv, s, root[0] + (darker ? farDx : 0), root[1], "top", "behind", darker);
    }
  };
  switch (kind) {
    case "horns-ram":
      pair((s) => {
        const path = scaleP(
          [
            [0, 0],
            [-1, -4],
            [-4, -6.5],
            [-7.5, -5.5],
            [-8.5, -2],
            [-7, 1],
            [-4.5, 1.5],
          ],
          k,
        );
        stroke(s, path, 2.3 * k, 1.3 * k, H);
        // Growth ridges across the curl.
        for (const t of [2, 3, 4]) {
          const [x, y] = path[t] as P;
          put(s, x, y, H, 0);
        }
      });
      return;
    case "horns-spike":
      pair((s) =>
        stroke(
          s,
          scaleP(
            [
              [0, 0],
              [-1.5, -4],
              [-3, -8.5],
            ],
            k,
          ),
          2.1 * k,
          0.7,
          H,
        ),
      );
      return;
    case "horns-bull":
      pair((s) =>
        stroke(
          s,
          scaleP(
            [
              [0, 0],
              [-2.5, -2],
              [-3.5, -5],
              [-1.5, -7.5],
            ],
            k,
          ),
          2.1 * k,
          0.8,
          H,
        ),
      );
      return;
    case "horn-unicorn": {
      const root = rootAt(eyeX);
      if (!root) return;
      const s: Shape = new Map();
      const path = scaleP(
        [
          [0, 0],
          [2, -5],
          [3.6, -10],
        ],
        k,
      );
      stroke(s, path, 2.1 * k, 0.7, H);
      // A spiral groove.
      for (let t = 1; t < 5; t++) put(s, (t * 3.6 * k) / 5 - 0.5, (-t * 10 * k) / 5 + 1, H, 0);
      place(cv, s, root[0], root[1], "top", "behind");
      return;
    }
    case "ears-pointed":
      pair((s) => {
        polygon(
          s,
          scaleP(
            [
              [-3.5, 1],
              [-1.5, -8.5],
              [3, 1],
            ],
            k,
          ),
          PR,
        );
        polygon(
          s,
          scaleP(
            [
              [-1.6, 0],
              [-1.2, -5],
              [1.2, 0],
            ],
            k,
          ),
          AC,
          1,
        );
      }, 1);
      return;
    case "ears-round":
      pair((s) => {
        disc(s, 0, -3.2 * k, 3.6 * k, PR);
        disc(s, 0.3, -3 * k, 1.7 * k, AC, 1);
      }, 1);
      return;
    case "ears-long":
      pair((s) => {
        const path = scaleP(
          [
            [0, 1],
            [-2, -6],
            [-3.5, -11.5],
          ],
          k,
        );
        stroke(s, path, 2.4 * k, 2.1 * k, PR);
        stroke(s, shift(scaleP(path.slice(0, 3), 0.9), 0.4, -1), 0.8 * k, 0.6, AC, 1);
      }, 1);
      return;
    case "antlers-stag":
      pair((s) => {
        const beam = scaleP(
          [
            [0, 0],
            [-2, -4],
            [-3.5, -9],
            [-2.5, -13],
          ],
          k,
        );
        stroke(s, beam, 1.7 * k, 1.1, H);
        const t1 = beam[1] as P;
        const t2 = beam[2] as P;
        stroke(s, [t1, [t1[0] + 3.5 * k, t1[1] - 3 * k]], 1.3, 0.9, H);
        stroke(s, [t2, [t2[0] + 3 * k, t2[1] - 3 * k]], 1.3, 0.9, H);
        stroke(s, [t2, [t2[0] - 3.5 * k, t2[1] - 2.5 * k]], 1.2, 0.9, H);
      }, 1);
      return;
    case "antlers-moose":
      pair((s) => {
        stroke(
          s,
          scaleP(
            [
              [0, 0],
              [-2, -3],
            ],
            k,
          ),
          1.8 * k,
          1.6,
          H,
        );
        ellipse(s, -4.5 * k, -5.5 * k, 4.5 * k, 2.6 * k, H, -1, -0.35);
        for (const tx of [-8, -6, -4, -2]) {
          stroke(
            s,
            [
              [tx * k, -6.5 * k],
              [(tx - 0.5) * k, -9.5 * k],
            ],
            1.1,
            0.8,
            H,
          );
        }
      }, 1);
      return;
    default:
      return;
  }
}

/** Muzzle features drawn on the work canvas: tusks and fangs (whiskers come later, at 48 px). */
function drawFace(cv: FeatureCanvas, kind: FeatureKind, k: number): void {
  const head = box(cv, new Set([cv.head]));
  if (!head) return;
  const ey = cv.eye ? cv.eye.y : Math.round((head.y0 + head.y1) / 2);
  // The snout tip: the rightmost head pixel at or below the eye.
  let sx = -1;
  let sy = ey;
  for (let y = ey; y <= head.y1; y++) {
    const r = rightIn(cv, cv.head, y);
    if (r >= sx) {
      sx = r;
      sy = y;
    }
  }
  if (sx < 0) return;
  const rx = sx - Math.max(2, Math.round(3 * k));
  const jaw = bottomIn(cv, cv.head, rx);
  if (jaw < 0) return;
  const s: Shape = new Map();
  if (kind === "tusks-boar") {
    stroke(
      s,
      scaleP(
        [
          [0, 0],
          [3, 0.5],
          [5.5, -1.5],
          [6.5, -5],
        ],
        k,
      ),
      1.6 * k,
      0.9,
      H,
    );
    place(cv, s, rx, jaw - 1, "face", "mouth", 0, cv.ground - 2);
  } else if (kind === "tusks-sabre") {
    for (const dx of [0, -2.5 * k]) {
      stroke(
        s,
        [
          [dx, -1],
          [dx + 0.3, 3 * k],
          [dx - 0.8, 6.5 * k],
        ],
        1.5 * k,
        0.8,
        H,
      );
    }
    place(cv, s, rx, jaw - 1, "face", "mouth", 0, cv.ground - 2);
  }
  void sy;
}

/** Behind the head: a frill fan, feathery gills or a mane. */
function drawNeck(cv: FeatureCanvas, kind: FeatureKind, k: number): void {
  const head = box(cv, new Set([cv.head]));
  if (!head) return;
  const ey = cv.eye ? cv.eye.y : Math.round((head.y0 + head.y1) / 2);
  const back = leftIn(cv, cv.head, ey);
  if (back < 0) return;
  const cx = back + 2;
  const cy = ey;
  const s: Shape = new Map();
  if (kind === "frill-fan") {
    const r = 8.5 * k;
    for (let y = -Math.ceil(r); y <= Math.ceil(r); y++) {
      for (let x = -Math.ceil(r); x <= 2; x++) {
        const a = Math.atan2(y, x);
        const d = Math.hypot(x, y);
        // Scalloped edge between ribs.
        const rib = (a * 7) / Math.PI;
        const scallop = Math.abs(rib - Math.round(rib));
        if (d > r - scallop * 1.6) continue;
        const onRib = scallop < 0.12 && d > 2;
        put(s, x, y, onRib ? AC : SE, onRib ? 0 : -1);
      }
    }
  } else if (kind === "frill-gills") {
    for (const [ex, ey2] of [
      [-6, -5.5],
      [-7.5, -1],
      [-6, 3.5],
    ] as const) {
      const tip: P = [ex * k * 1.35, ey2 * k * 1.35];
      stroke(s, [[0, 0], tip], 1.6, 1.3, AC);
      // Feathery fringe along each stalk.
      for (let t = 0.4; t <= 1; t += 0.3) {
        const fx = tip[0] * t;
        const fy = tip[1] * t;
        disc(s, fx, fy - 1.4, 1, AC, 2);
        disc(s, fx, fy + 1.4, 1, AC, 1);
      }
    }
  } else if (kind === "frill-mane") {
    const rx = 6 * k;
    const ry = 8.5 * k;
    for (let y = -Math.ceil(ry); y <= Math.ceil(ry); y++) {
      for (let x = -Math.ceil(rx); x <= 3; x++) {
        const a = Math.atan2(y, x);
        const shag = (Math.round(((a + Math.PI) * 9) / Math.PI) % 2) * 1.2;
        if ((x * x) / (rx * rx) + (y * y) / (ry * ry) > 1 - shag / Math.max(rx, ry) / 2) continue;
        put(s, x, y, SE);
      }
    }
  }
  if (kind === "frill-mane") place(cv, s, back + 1, cy + Math.round(3 * k), "neck", "over");
  else place(cv, s, cx - 1, cy - 1, "neck", "behind");
}

/** Along the top of the back. */
function drawBack(cv: FeatureCanvas, kind: FeatureKind, k: number): void {
  const body = box(cv, new Set([cv.body]));
  if (!body) return;
  const w = body.x1 - body.x0;
  const x0 = body.x0 + Math.round(w * 0.18);
  const x1 = body.x0 + Math.round(w * 0.78);
  const top = (x: number) => topIn(cv, cv.body, x);
  const s: Shape = new Map();
  // Shapes are built in canvas coordinates relative to (0, 0).
  if (kind === "fin-sail") {
    const H0 = 7 * k;
    for (let x = x0; x <= x1; x++) {
      const ty = top(x);
      if (ty < 0) continue;
      const t = (x - x0) / Math.max(1, x1 - x0);
      const spine = (x - x0) % 3 === 0;
      const h = Math.round(H0 * Math.sin(Math.PI * t) ** 0.7 + (spine ? 1 : 0));
      for (let d = -1; d <= h; d++) {
        put(s, x, ty - d, spine && d > 0 ? AC : SE, spine && d > 0 ? 0 : -1);
      }
    }
  } else if (kind === "fin-dorsal") {
    const mid = x0 + Math.round((x1 - x0) * 0.45);
    const ty = top(mid);
    if (ty < 0) return;
    const h = 7.5 * k;
    polygon(
      s,
      [
        [mid - 5 * k, ty + 2],
        [mid - 2 * k, ty - h * 0.6],
        [mid - 4.5 * k, ty - h],
        [mid + 4 * k, ty + 2],
      ],
      SE,
    );
  } else if (kind === "plates") {
    const step = Math.max(5, Math.round(5.5 * k));
    let n = 0;
    for (let x = x0 + 1; x <= x1 - 1; x += step) {
      const ty = top(x);
      if (ty < 0) continue;
      const t = (x - x0) / Math.max(1, x1 - x0);
      const h = (4 + 4 * Math.sin(Math.PI * t)) * k;
      const plate: Shape = new Map();
      polygon(
        plate,
        [
          [x - 2.6 * k, ty + 2],
          [x - 2.8 * k, ty - h * 0.55],
          [x - 0.7 * k, ty - h],
          [x + 1.9 * k, ty - h * 0.5],
          [x + 2.4 * k, ty + 2],
        ],
        n % 2 === 0 ? AC : SE,
      );
      place(cv, plate, 0, 0, "back", "behind", n % 2);
      n++;
    }
    return;
  } else if (kind === "spines-row") {
    const step = Math.max(4, Math.round(4 * k));
    for (let x = x0; x <= x1; x += step) {
      const ty = top(x);
      if (ty < 0) continue;
      const h = 5 * k;
      polygon(
        s,
        [
          [x - 2.4, ty + 2],
          [x - 1.5 * k, ty - h],
          [x + 2.2, ty + 2],
        ],
        H,
      );
    }
  } else if (kind === "wings-stub") {
    const rx = body.x0 + Math.round(w * 0.55);
    const ty = top(rx);
    if (ty < 0) return;
    const arm: P[] = [
      [rx, ty + 1],
      [rx - 2 * k, ty - 4 * k],
      [rx - 6 * k, ty - 7 * k],
    ];
    polygon(
      s,
      [
        [rx, ty + 1],
        [rx - 6 * k, ty - 7 * k],
        [rx - 10 * k, ty - 2 * k],
        [rx - 7.5 * k, ty - 1.5 * k],
        [rx - 6 * k, ty + 0.5 * k],
        [rx - 3.5 * k, ty - 0.5 * k],
        [rx - 2 * k, ty + 2],
      ],
      SE,
    );
    stroke(s, arm, 1.3, 1, PR);
    // Finger struts.
    const tip = arm[2] as P;
    stroke(s, [tip, [rx - 9.5 * k, ty - 2 * k]], 0.6, 0.6, PR, 0);
    stroke(s, [tip, [rx - 6 * k, ty]], 0.6, 0.6, PR, 0);
  }
  place(cv, s, 0, 0, "back", "behind");
}

/** A pectoral fin over the flank, sweeping back. */
function drawSide(cv: FeatureCanvas, k: number): void {
  const body = box(cv, new Set([cv.body]));
  if (!body) return;
  const w = body.x1 - body.x0;
  const h = body.y1 - body.y0;
  const ax = body.x0 + Math.round(w * 0.62);
  const ay = body.y0 + Math.round(h * 0.55);
  const s: Shape = new Map();
  const pts: P[] = scaleP(
    [
      [1.5, -2],
      [-3, -2.5],
      [-9, 1],
      [-8.5, 4.5],
      [-4, 4],
      [1.5, 2],
    ],
    k * 1.2,
  );
  polygon(s, pts, SE);
  // Rays.
  for (const [ex, ey] of [
    [-7, 1.5],
    [-5.5, 3],
  ] as const) {
    stroke(
      s,
      [
        [0, 0],
        [ex * k, ey * k],
      ],
      0.5,
      0.5,
      AC,
      1,
    );
  }
  place(cv, s, ax, ay, "side", "over", 0, cv.ground - 1);
}

/** The tail's far end and the direction it points. */
function tailTip(cv: FeatureCanvas): { x: number; y: number; dx: number; dy: number } | null {
  const tail = box(cv, new Set([cv.tail]));
  const body = box(cv, new Set([cv.body]));
  if (!tail || !body) return null;
  const cx = (body.x0 + body.x1) / 2;
  const cy = (body.y0 + body.y1) / 2;
  let best = -1;
  let bx = 0;
  let by = 0;
  const W = cv.width;
  for (let y = tail.y0; y <= tail.y1; y++) {
    for (let x = tail.x0; x <= tail.x1; x++) {
      if (cv.slots[y * W + x] !== cv.tail) continue;
      const d = Math.hypot(x - cx, (y - cy) * 1.2);
      if (d > best) {
        best = d;
        bx = x;
        by = y;
      }
    }
  }
  // Direction: from the tail pixels a few steps back towards the tip.
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = by - 4; y <= by + 4; y++) {
    for (let x = bx - 4; x <= bx + 4; x++) {
      if (x < 0 || y < 0 || x >= W || y >= W || cv.slots[y * W + x] !== cv.tail) continue;
      sx += x;
      sy += y;
      n++;
    }
  }
  const dx = bx - sx / Math.max(1, n);
  const dy = by - sy / Math.max(1, n);
  if (Math.hypot(dx, dy) < 0.3) return { x: bx, y: by, dx: bx < cx ? -1 : 1, dy: 0 };
  return { x: bx, y: by, dx, dy };
}

function drawTip(cv: FeatureCanvas, kind: FeatureKind, k0: number): void {
  const tip = tailTip(cv);
  if (!tip) return;
  const k = k0 * 1.3;
  const s: Shape = new Map();
  const o = (pts: P[], flip = false) => orient(pts, tip.dx, tip.dy, flip);
  // Curl hooks upwards whichever way the tail points.
  const upFlip = (orient([[0, 1]], tip.dx, tip.dy)[0] as P)[1] > 0;
  switch (kind) {
    case "tip-club": {
      const [c] = o([[2.5 * k, 0]]);
      ellipse(s, (c as P)[0], (c as P)[1], 3.6 * k, 3 * k, H, -1, Math.atan2(tip.dy, tip.dx));
      for (const p of o([
        [2.5 * k, -3.2 * k],
        [5.8 * k, 0],
        [2.5 * k, 3.2 * k],
      ]))
        disc(s, p[0], p[1], 1, H);
      break;
    }
    case "tip-spade":
      polygon(
        s,
        o([
          [-1, 0],
          [1.5 * k, -3.4 * k],
          [6.5 * k, 0],
          [1.5 * k, 3.4 * k],
        ]),
        AC,
      );
      break;
    case "tip-tuft": {
      const [c] = o([[2.5 * k, 0]]);
      for (let y = -5; y <= 5; y++) {
        for (let x = -5; x <= 5; x++) {
          const a = Math.atan2(y, x);
          const r = 3.6 * k * (1 - 0.18 * (Math.round(((a + Math.PI) * 5) / Math.PI) % 2));
          if (x * x + y * y <= r * r) put(s, (c as P)[0] + x, (c as P)[1] + y, SE);
        }
      }
      break;
    }
    case "tip-stinger":
      stroke(
        s,
        o(
          [
            [-1, 0],
            [3 * k, -0.5 * k],
            [5.5 * k, -2.5 * k],
            [6 * k, -5.5 * k],
            [4.5 * k, -7 * k],
          ],
          upFlip,
        ),
        1.9 * k,
        0.6,
        H,
      );
      break;
    default:
      return;
  }
  place(cv, s, tip.x, tip.y, "tip", "behind");
}

/** A whole code-drawn tail from the back of the body, for a body with none. */
function drawTail(cv: FeatureCanvas, kind: FeatureKind, k: number): void {
  const body = box(cv, new Set([cv.body]));
  if (!body) return;
  const h = body.y1 - body.y0;
  const ry = body.y0 + Math.round(h * 0.35);
  const rx = leftIn(cv, cv.body, ry);
  if (rx < 0) return;
  const s: Shape = new Map();
  const root: P = [rx + 2, ry];
  if (kind === "tail-whip") {
    stroke(
      s,
      shift(
        scaleP(
          [
            [0, 0],
            [-4, -1],
            [-8, -3],
            [-11, -7],
            [-11.5, -10],
          ],
          k,
        ),
        root[0],
        root[1],
      ),
      2 * k,
      1.1,
      PR,
    );
  } else if (kind === "tail-bushy") {
    stroke(
      s,
      shift(
        scaleP(
          [
            [0, 0],
            [-4, -2],
            [-7, -6],
          ],
          k,
        ),
        root[0],
        root[1],
      ),
      2.2 * k,
      3.4 * k,
      PR,
    );
    disc(s, root[0] - 8 * k, root[1] - 8.5 * k, 2.6 * k, SE);
  } else if (kind === "tail-curl") {
    const pts: P[] = [];
    for (let t = 0; t <= 1; t += 0.08) {
      const a = Math.PI * (0.1 + 1.9 * t);
      const r = 5 * k * (1 - 0.55 * t);
      pts.push([-4 * k - r * Math.sin(a), -5 * k + r * Math.cos(a)]);
    }
    stroke(s, shift([[0, 0], ...pts], root[0], root[1]), 1.9 * k, 1.3, PR);
  }
  place(cv, s, 0, 0, "tail", "behind", 0, cv.ground - 2);
}

/** Draws every feature of a creature on the work canvas, back to front. */
export function drawFeatures(
  cv: FeatureCanvas,
  features: Partial<Record<FeatureSlot, Feature>>,
): void {
  for (const slot of ["tail", "back", "neck", "top", "side", "tip", "face"] as const) {
    const f = features[slot];
    if (!f) continue;
    const k = SIZE_K[f.size] ?? 1;
    if (slot === "top") drawTop(cv, f.kind, k);
    else if (slot === "face") drawFace(cv, f.kind, k);
    else if (slot === "neck") drawNeck(cv, f.kind, k);
    else if (slot === "back") drawBack(cv, f.kind, k);
    else if (slot === "side") drawSide(cv, k);
    else if (slot === "tip") drawTip(cv, f.kind, k);
    else drawTail(cv, f.kind, k);
  }
}

// --- whiskers, on the finished 48 px sprite ----------------------------------------------

export type SpriteCanvas = {
  codes: Int16Array;
  slots: Int8Array;
  size: number;
  empty: number;
  outline: number;
  shades: number;
  head: number;
  index: number;
  ground: number;
  /** Rightmost column whiskers may use (keeps the creature inside its fit box). */
  maxX: number;
};

/**
 * Whiskers are one pixel wide, so they are drawn on the 48 px sprite after
 * every outline pass (which would turn a thin line into outline): three
 * pale lines fanning forward from the cheek, or two drooping barbels with a
 * dark underside. They grow from the head's snout and stay in the frame.
 */
export function drawWhiskers(cv: SpriteCanvas, kind: FeatureKind): number {
  const N = cv.size;
  let sx = -1;
  let sy = -1;
  let y0 = N;
  let y1 = -1;
  for (let i = 0; i < N * N; i++) {
    if (cv.slots[i] !== cv.head) continue;
    const y = Math.floor(i / N);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (y1 < 0) return 0;
  // The snout: rightmost head pixel in the lower half of the head.
  for (let y = Math.round((y0 + y1) / 2); y <= y1; y++) {
    for (let x = N - 1; x >= 0; x--) {
      if (cv.slots[y * N + x] === cv.head) {
        if (x > sx) {
          sx = x;
          sy = y;
        }
        break;
      }
    }
  }
  if (sx < 0) return 0;
  const free = (x: number, y: number) =>
    x >= 1 &&
    x <= Math.min(N - 2, cv.maxX) &&
    y >= 1 &&
    y <= cv.ground - 1 &&
    cv.codes[y * N + x] === cv.empty;
  let n = 0;
  const set = (x: number, y: number, c: number) => {
    if (!free(x, y)) return;
    cv.codes[y * N + x] = c;
    cv.slots[y * N + x] = cv.index;
    n++;
  };
  const pale = FEATURE_CHANNEL.horn * cv.shades + 7;
  const mid = FEATURE_CHANNEL.horn * cv.shades + 5;
  if (kind === "whiskers-cat") {
    const root = sx - 1;
    for (const [dy, slope] of [
      [-1, -0.45],
      [1, 0.45],
    ] as const) {
      for (let t = 1; t <= 5; t++)
        set(root + 1 + t, sy + dy + Math.round(t * slope), t < 4 ? pale : mid);
    }
  } else {
    const accent = FEATURE_CHANNEL.accent * cv.shades + 5;
    for (const dx of [-2, 0]) {
      const bx = sx + dx;
      // Find the underside of the chin at bx.
      let by = sy;
      while (by + 1 < N && cv.slots[(by + 1) * N + bx] === cv.head) by++;
      // A short barbel curling forward under the chin.
      const path: P[] = [
        [bx + 1, by + 1],
        [bx + 2, by + 2],
        [bx + 3, by + 2],
      ];
      for (const [x, y] of path) {
        set(x, y, accent);
        set(x + 1, y, cv.outline);
      }
    }
  }
  return n;
}
