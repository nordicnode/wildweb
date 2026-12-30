// Pan and zoom maths for the Hub map (ADR-0028). Pure, so it is unit tested
// without a renderer. The camera maps world pixels to screen pixels:
// screen = world * scale + offset.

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
}

export const MAX_SCALE = 8;
/** Screen pixels per tile at which the map switches from the world view to the close view. */
export const CLOSE_VIEW_TILE_PX = 16;
/** Screen pixels per tile from which landmark names are shown. */
export const LABEL_TILE_PX = 7;

export type MapDetail = "world" | "close";

/** Smallest scale: the whole world fits in the viewport. */
export function minScale(view: Viewport, world: WorldSize): number {
  return Math.min(view.width / world.width, view.height / world.height);
}

export function clampScale(scale: number, view: Viewport, world: WorldSize): number {
  return Math.min(MAX_SCALE, Math.max(minScale(view, world), scale));
}

/** Keeps the world on screen: centred when smaller than the view, edges pinned when larger. */
export function clampCamera(camera: Camera, view: Viewport, world: WorldSize): Camera {
  const scale = clampScale(camera.scale, view, world);
  const w = world.width * scale;
  const h = world.height * scale;
  const offsetX =
    w <= view.width ? (view.width - w) / 2 : Math.min(0, Math.max(view.width - w, camera.offsetX));
  const offsetY =
    h <= view.height
      ? (view.height - h) / 2
      : Math.min(0, Math.max(view.height - h, camera.offsetY));
  return { scale, offsetX, offsetY };
}

export function fitCamera(view: Viewport, world: WorldSize): Camera {
  return clampCamera({ scale: minScale(view, world), offsetX: 0, offsetY: 0 }, view, world);
}

/** Zooms by a factor keeping the world point under (screenX, screenY) fixed. */
export function zoomAt(
  camera: Camera,
  factor: number,
  screenX: number,
  screenY: number,
  view: Viewport,
  world: WorldSize,
): Camera {
  const scale = clampScale(camera.scale * factor, view, world);
  const worldX = (screenX - camera.offsetX) / camera.scale;
  const worldY = (screenY - camera.offsetY) / camera.scale;
  return clampCamera(
    { scale, offsetX: screenX - worldX * scale, offsetY: screenY - worldY * scale },
    view,
    world,
  );
}

export function panBy(
  camera: Camera,
  dx: number,
  dy: number,
  view: Viewport,
  world: WorldSize,
): Camera {
  return clampCamera(
    { scale: camera.scale, offsetX: camera.offsetX + dx, offsetY: camera.offsetY + dy },
    view,
    world,
  );
}

/** Centres the camera on a world point at a given scale. */
export function centreOn(
  worldX: number,
  worldY: number,
  scale: number,
  view: Viewport,
  world: WorldSize,
): Camera {
  const clamped = clampScale(scale, view, world);
  return clampCamera(
    {
      scale: clamped,
      offsetX: view.width / 2 - worldX * clamped,
      offsetY: view.height / 2 - worldY * clamped,
    },
    view,
    world,
  );
}

export function screenToWorld(camera: Camera, x: number, y: number): { x: number; y: number } {
  return { x: (x - camera.offsetX) / camera.scale, y: (y - camera.offsetY) / camera.scale };
}

/** Level of detail for a scale, given the world-pixel size of one tile. */
export function detailFor(scale: number, tilePx: number): MapDetail {
  return scale * tilePx >= CLOSE_VIEW_TILE_PX ? "close" : "world";
}
