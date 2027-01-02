// Pan and zoom maths for the Hub map (ADR-0028, ADR-0044). Pure, so it is unit
// tested without a renderer. The camera maps world units to screen pixels:
// screen = world * scale + offset. The atlas uses tiles as world units.
//
// The whole-world fit is inset-aware (ADR-0557, issue #246): given the screen
// boxes the Hub's overlays cover (`avoid`, from their real rects) and the
// world boxes that must stay visible (the six islands, `content`), fitCamera
// finds the largest scale at or below the plain fit whose placement keeps
// every island inside the viewport and clear of every overlay. When the
// plain fit already clears the overlays (a big window, where they sit over
// open sea) it is returned unchanged.

export interface Camera {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface WorldSize {
  width: number;
  height: number;
  /** Largest scale allowed (defaults to MAX_SCALE). */
  maxScale?: number;
}

/** A box as [x, y, width, height] in screen px. */
export type ScreenBox = readonly [number, number, number, number];

/** An island as an ellipse in world units (centre and radii, tiles). */
export interface ContentEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface FitOptions {
  /** Screen areas covered by UI overlays; content must not sit under them. */
  avoid?: readonly ScreenBox[];
  /** Islands that must stay visible and uncovered. Ellipses, not boxes, so
   * the sea at an island's corners may still sit under a corner panel. */
  content?: readonly ContentEllipse[];
}

export const MAX_SCALE = 8;
/** Smallest scale: the whole world fits in the viewport. */
export function minScale(view: Viewport, world: WorldSize): number {
  return Math.min(view.width / world.width, view.height / world.height);
}

export function clampScale(scale: number, view: Viewport, world: WorldSize, fit?: Camera): number {
  return Math.min(
    world.maxScale ?? MAX_SCALE,
    Math.max(fit?.scale ?? minScale(view, world), scale),
  );
}

/**
 * Keeps the world on screen: centred when smaller than the view, edges pinned
 * when larger. With an inset-aware `fit`, the floor scale is the fit's (which
 * can be below the plain whole-world scale) and, while the world is smaller
 * than the view, the offset may sit anywhere between centred and the fit's
 * offset — so clamping never recentres the fitted world back under an overlay.
 */
export function clampCamera(
  camera: Camera,
  view: Viewport,
  world: WorldSize,
  fit?: Camera,
): Camera {
  const scale = clampScale(camera.scale, view, world, fit);
  const w = world.width * scale;
  const h = world.height * scale;
  const axis = (offset: number, size: number, span: number, fitOffset?: number): number => {
    if (size > span) {
      // The fit may crop open sea (offset outside the edge-pinned range) to
      // use a tall narrow viewport's height; clamping must keep that offset
      // reachable instead of snapping the islands back under an overlay.
      const lo = Math.min(span - size, fitOffset ?? 0);
      const hi = Math.max(0, fitOffset ?? 0);
      return Math.min(hi, Math.max(lo, offset));
    }
    const centred = (span - size) / 2;
    if (fitOffset === undefined) return centred;
    return Math.min(Math.max(offset, Math.min(centred, fitOffset)), Math.max(centred, fitOffset));
  };
  return {
    scale,
    offsetX: axis(camera.offsetX, w, view.width, fit?.offsetX),
    offsetY: axis(camera.offsetY, h, view.height, fit?.offsetY),
  };
}

/** Does a screen box cover any of an island ellipse placed by `camera`? */
function covers(camera: Camera, island: ContentEllipse, box: ScreenBox): boolean {
  const cx = camera.offsetX + island.cx * camera.scale;
  const cy = camera.offsetY + island.cy * camera.scale;
  const rx = island.rx * camera.scale;
  const ry = island.ry * camera.scale;
  // Closest point of the box to the ellipse centre, in ellipse radii.
  const px = Math.min(box[0] + box[2], Math.max(box[0], cx));
  const py = Math.min(box[1] + box[3], Math.max(box[1], cy));
  return ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 < 1;
}

/** Is the whole island ellipse inside the viewport under `camera`? */
function inView(camera: Camera, island: ContentEllipse, view: Viewport): boolean {
  return (
    camera.offsetX + (island.cx - island.rx) * camera.scale >= 0 &&
    camera.offsetY + (island.cy - island.ry) * camera.scale >= 0 &&
    camera.offsetX + (island.cx + island.rx) * camera.scale <= view.width &&
    camera.offsetY + (island.cy + island.ry) * camera.scale <= view.height
  );
}

/** The plain whole-world fit: largest scale that fits, centred. */
function plainFit(view: Viewport, world: WorldSize): Camera {
  const scale = minScale(view, world);
  return {
    scale,
    offsetX: (view.width - world.width * scale) / 2,
    offsetY: (view.height - world.height * scale) / 2,
  };
}

/**
 * At `scale`, the offset nearest `near` that keeps every island on screen
 * and clear of every avoid box, or null when no such offset exists. The
 * world itself may crop at the edges (open sea) when that is what lets the
 * islands use a tall narrow viewport's height; the islands never crop.
 * Candidate offsets come from the constraint edges (content-in-view bounds,
 * content flush against an overlay), which is where a feasible placement
 * can always be slid to.
 */
function placementAt(
  scale: number,
  view: Viewport,
  world: WorldSize,
  avoid: readonly ScreenBox[],
  content: readonly ContentEllipse[],
  near: Camera,
): Camera | null {
  void world;
  const minOx = Math.max(...content.map((c) => -(c.cx - c.rx) * scale));
  const maxOx = Math.min(...content.map((c) => view.width - (c.cx + c.rx) * scale));
  const minOy = Math.max(...content.map((c) => -(c.cy - c.ry) * scale));
  const maxOy = Math.min(...content.map((c) => view.height - (c.cy + c.ry) * scale));
  if (minOx > maxOx || minOy > maxOy) return null;
  const xs = new Set<number>([minOx, maxOx, near.offsetX]);
  const ys = new Set<number>([minOy, maxOy, near.offsetY]);
  for (const c of content) {
    xs.add(-(c.cx - c.rx) * scale);
    xs.add(view.width - (c.cx + c.rx) * scale);
    ys.add(-(c.cy - c.ry) * scale);
    ys.add(view.height - (c.cy + c.ry) * scale);
    for (const a of avoid) {
      xs.add(a[0] - (c.cx + c.rx) * scale); // island right flush with overlay left
      xs.add(a[0] + a[2] - (c.cx - c.rx) * scale); // island left flush with overlay right
      ys.add(a[1] - (c.cy + c.ry) * scale);
      ys.add(a[1] + a[3] - (c.cy - c.ry) * scale);
    }
  }
  const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  // Edge candidates alone can miss a feasible interior placement when the
  // flush position is exactly tangent to an overlay (the ellipse test is
  // strict), so also try the midpoint between consecutive candidates.
  const withMidpoints = (values: number[], lo: number, hi: number): number[] => {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    const out = [...sorted];
    for (let i = 0; i + 1 < sorted.length; i++) out.push((sorted[i]! + sorted[i + 1]!) / 2);
    for (const v of sorted) out.push(clampTo(v - 1, lo, hi), clampTo(v + 1, lo, hi));
    return out;
  };
  const candX = withMidpoints(
    [...xs].map((v) => clampTo(v, minOx, maxOx)),
    minOx,
    maxOx,
  );
  const candY = withMidpoints(
    [...ys].map((v) => clampTo(v, minOy, maxOy)),
    minOy,
    maxOy,
  );
  let best: Camera | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const offsetX of candX) {
    for (const offsetY of candY) {
      const dist = (offsetX - near.offsetX) ** 2 + (offsetY - near.offsetY) ** 2;
      if (dist >= bestDist) continue;
      const placed: Camera = { scale, offsetX, offsetY };
      const ok = content.every(
        (c) => inView(placed, c, view) && !avoid.some((a) => covers(placed, c, a)),
      );
      if (ok) {
        best = { scale, offsetX, offsetY };
        bestDist = dist;
      }
    }
  }
  return best;
}

export function fitCamera(view: Viewport, world: WorldSize, options: FitOptions = {}): Camera {
  const plain = plainFit(view, world);
  const avoid = (options.avoid ?? []).filter((b) => b[2] > 0 && b[3] > 0);
  const content = options.content ?? [];
  if (avoid.length === 0 || content.length === 0) return plain;
  // The plain fit already clears every overlay: keep it exactly (big windows
  // must not shrink just because overlays exist over open sea).
  const plainOk = content.every(
    (c) => inView(plain, c, view) && !avoid.some((a) => covers(plain, c, a)),
  );
  if (plainOk) return plain;
  // A tall narrow viewport (360px wide) is width-bound by the plain fit and
  // wastes most of its height under the map, while the side overlays force
  // the fit to shrink further. There the islands may grow past the plain
  // scale by cropping open sea at the edges, up to the scale at which the
  // island extent itself fills the view. Elsewhere the plain scale caps it.
  const contentW =
    Math.max(...content.map((c) => c.cx + c.rx)) - Math.min(...content.map((c) => c.cx - c.rx));
  const contentH =
    Math.max(...content.map((c) => c.cy + c.ry)) - Math.min(...content.map((c) => c.cy - c.ry));
  const wastesHeight =
    plain.scale === view.width / world.width && view.height > world.height * plain.scale * 1.25;
  const cap = wastesHeight ? Math.min(view.width / contentW, view.height / contentH) : plain.scale;
  // Shrink until a placement exists, then binary-search the largest scale
  // that still has one. `lo` always holds a feasible camera.
  let lo: Camera | null = null;
  let scale = Math.min(plain.scale, cap);
  for (let i = 0; i < 40 && !lo; i++) {
    scale *= 0.92;
    lo = placementAt(scale, view, world, avoid, content, plain);
  }
  if (!lo) return plain; // overlays cover everything; best effort is the plain fit
  let hi = cap;
  for (let i = 0; i < 24; i++) {
    const mid = (lo.scale + hi) / 2;
    const placed = placementAt(mid, view, world, avoid, content, plain);
    if (placed) lo = placed;
    else hi = mid;
  }
  return lo;
}

/** Zooms by a factor keeping the world point under (screenX, screenY) fixed. */
export function zoomAt(
  camera: Camera,
  factor: number,
  screenX: number,
  screenY: number,
  view: Viewport,
  world: WorldSize,
  fit?: Camera,
): Camera {
  const scale = clampScale(camera.scale * factor, view, world, fit);
  // Zooming out to the fit floor is the whole-world view: land exactly on
  // the fit, whose placement clears the overlays, not on a clamped offset
  // that may slide an island back under a panel.
  if (fit && scale <= fit.scale) return { ...fit };
  const worldX = (screenX - camera.offsetX) / camera.scale;
  const worldY = (screenY - camera.offsetY) / camera.scale;
  return clampCamera(
    { scale, offsetX: screenX - worldX * scale, offsetY: screenY - worldY * scale },
    view,
    world,
    fit,
  );
}

export function panBy(
  camera: Camera,
  dx: number,
  dy: number,
  view: Viewport,
  world: WorldSize,
  fit?: Camera,
): Camera {
  return clampCamera(
    { scale: camera.scale, offsetX: camera.offsetX + dx, offsetY: camera.offsetY + dy },
    view,
    world,
    fit,
  );
}

/** Centres the camera on a world point at a given scale. */
export function centreOn(
  worldX: number,
  worldY: number,
  scale: number,
  view: Viewport,
  world: WorldSize,
  fit?: Camera,
): Camera {
  const clamped = clampScale(scale, view, world, fit);
  return clampCamera(
    {
      scale: clamped,
      offsetX: view.width / 2 - worldX * clamped,
      offsetY: view.height / 2 - worldY * clamped,
    },
    view,
    world,
    fit,
  );
}

export function screenToWorld(camera: Camera, x: number, y: number): { x: number; y: number } {
  return { x: (x - camera.offsetX) / camera.scale, y: (y - camera.offsetY) / camera.scale };
}
