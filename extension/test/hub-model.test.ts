import { CONTINENTS, WORLD_BIOMES, WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { emptyFog, revealAround } from "../src/fog";
import {
  type Camera,
  type ContentEllipse,
  clampCamera,
  fitCamera,
  minScale,
  panBy,
  type ScreenBox,
  screenToWorld,
  zoomAt,
} from "../src/hub/camera";
import { exploredPercent } from "../src/hub/model";

describe("exploration", () => {
  it("reports the revealed share of the map", () => {
    const fog = emptyFog();
    expect(exploredPercent(fog)).toBe(0);
    revealAround(fog, 200, 100, 3);
    expect(exploredPercent(fog)).toBeGreaterThan(0);
  });
});

describe("camera", () => {
  const view = { width: 800, height: 600 };
  const size = { width: WORLD_WIDTH, height: WORLD_HEIGHT, maxScale: 160 };

  it("fits the whole world at the minimum scale, centred", () => {
    const camera = fitCamera(view, size);
    expect(camera.scale).toBeCloseTo(minScale(view, size));
    expect(camera.offsetX).toBeCloseTo(0);
    expect(camera.offsetY).toBeCloseTo((view.height - size.height * camera.scale) / 2);
  });

  it("zooms around the cursor and clamps the zoom range", () => {
    const camera = fitCamera(view, size);
    const before = screenToWorld(camera, 400, 300);
    const zoomed = zoomAt(camera, 4, 400, 300, view, size);
    expect(zoomed.scale).toBeCloseTo(camera.scale * 4);
    const after = screenToWorld(zoomed, 400, 300);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomAt(camera, 1e6, 0, 0, view, size).scale).toBe(160);
    expect(zoomAt(camera, 0.001, 0, 0, view, size).scale).toBeCloseTo(minScale(view, size));
  });

  it("never pans the world off screen", () => {
    const zoomed = zoomAt(fitCamera(view, size), 4, 400, 300, view, size);
    const farLeft = panBy(zoomed, 1e6, 0, view, size);
    expect(farLeft.offsetX).toBe(0);
    const farRight = panBy(zoomed, -1e6, -1e6, view, size);
    expect(farRight.offsetX).toBeCloseTo(view.width - size.width * zoomed.scale);
    expect(farRight.offsetY).toBeCloseTo(view.height - size.height * zoomed.scale);
    expect(clampCamera(farRight, view, size)).toEqual(farRight);
  });
});

describe("inset-aware fit (issue #246, ADR-0557)", () => {
  const size = { width: WORLD_WIDTH, height: WORLD_HEIGHT, maxScale: 160 };
  // The six islands as the atlas passes them: continent ellipses at 0.92 radii.
  const islands: ContentEllipse[] = WORLD_BIOMES.map((b) => {
    const c = CONTINENTS[b];
    return { cx: c.cx, cy: c.cy, rx: c.rx * 0.92, ry: c.ry * 0.92 };
  });
  const covers = (cam: Camera, island: ContentEllipse, box: ScreenBox): boolean => {
    const cx = cam.offsetX + island.cx * cam.scale;
    const cy = cam.offsetY + island.cy * cam.scale;
    const px = Math.min(box[0] + box[2], Math.max(box[0], cx));
    const py = Math.min(box[1] + box[3], Math.max(box[1], cy));
    return (
      ((px - cx) / (island.rx * cam.scale)) ** 2 + ((py - cy) / (island.ry * cam.scale)) ** 2 < 1
    );
  };
  const expectClear = (
    cam: Camera,
    view: { width: number; height: number },
    avoid: ScreenBox[],
  ) => {
    for (const island of islands) {
      expect(cam.offsetX + (island.cx - island.rx) * cam.scale).toBeGreaterThanOrEqual(0);
      expect(cam.offsetY + (island.cy - island.ry) * cam.scale).toBeGreaterThanOrEqual(0);
      expect(cam.offsetX + (island.cx + island.rx) * cam.scale).toBeLessThanOrEqual(view.width);
      expect(cam.offsetY + (island.cy + island.ry) * cam.scale).toBeLessThanOrEqual(view.height);
      for (const box of avoid) expect(covers(cam, island, box)).toBe(false);
    }
  };

  it("keeps every island clear of the overlays at an 800x600 window", () => {
    // Map panel under the Hub header, overlays at their real rects (padded
    // the way main.ts pads them): search, crumbs, layer chips, zoom controls,
    // the collapsed legend toggle and the shrunk minimap.
    const view = { width: 800, height: 552 };
    const avoid: ScreenBox[] = [
      [12, 10, 432, 58],
      [12, 66, 85, 40],
      [299, 66, 407, 43],
      [712, 10, 76, 294],
      [12, 492, 156, 48],
      [644, 445, 138, 95],
    ];
    const plain = fitCamera(view, size);
    // The plain fit really does put islands under the overlays (the bug).
    expect(islands.some((i) => avoid.some((b) => covers(plain, i, b)))).toBe(true);
    const fit = fitCamera(view, size, { avoid, content: islands });
    expect(fit.scale).toBeLessThan(plain.scale);
    expect(fit.scale).toBeGreaterThan(2.2); // shrunk to fit, not collapsed
    expectClear(fit, view, avoid);
  });

  it("keeps every island clear at 1366x768 and 1920x1080 too", () => {
    const cases: [{ width: number; height: number }, ScreenBox[]][] = [
      [
        { width: 1366, height: 720 },
        [
          [12, 10, 432, 58],
          [12, 66, 85, 40],
          [454, 16, 407, 43],
          [1278, 10, 76, 294],
          [12, 409, 262, 299],
          [1126, 538, 228, 170],
        ],
      ],
      [
        { width: 1920, height: 1032 },
        [
          [12, 10, 432, 58],
          [12, 66, 85, 40],
          [454, 16, 407, 43],
          [1832, 10, 76, 294],
          [12, 721, 262, 299],
          [1680, 850, 228, 170],
        ],
      ],
    ];
    for (const [view, avoid] of cases) {
      const fit = fitCamera(view, size, { avoid, content: islands });
      expect(fit.scale).toBeLessThanOrEqual(fitCamera(view, size).scale);
      expect(fit.scale).toBeGreaterThan(fitCamera(view, size).scale * 0.8);
      expectClear(fit, view, avoid);
    }
  });

  it("returns the plain fit unchanged when overlays only cover open sea", () => {
    const view = { width: 1920, height: 1032 };
    const avoid: ScreenBox[] = [
      [0, 0, 120, 60],
      [1800, 960, 120, 60],
    ];
    expect(fitCamera(view, size, { avoid, content: islands })).toEqual(fitCamera(view, size));
    expect(fitCamera(view, size, { avoid: [], content: islands })).toEqual(fitCamera(view, size));
  });

  it("uses the height at 360px wide instead of shrinking under the zoom rail", () => {
    // 360x700 window: map panel under the 48px header. Overlays at their
    // real rects (padded 6px like main.ts): search, crumbs, the wrapped
    // two-row layer chips ending before the zoom rail, the zoom controls,
    // and the collapsed legend toggle. Minimap is hidden at this width.
    const view = { width: 360, height: 652 };
    const avoid: ScreenBox[] = [
      [12, 10, 232, 58],
      [12, 66, 97, 41],
      [12, 106, 254, 76],
      [272, 10, 76, 306],
      [12, 592, 122, 48],
    ];
    const plain = fitCamera(view, size);
    // The plain fit puts the right-hand islands under the zoom rail, and
    // shrinking to clear it wastes the tall panel's height (the follow-up).
    expect(islands.some((i) => avoid.some((b) => covers(plain, i, b)))).toBe(true);
    const fit = fitCamera(view, size, { avoid, content: islands });
    expect(fit.scale).toBeGreaterThan(plain.scale * 1.05);
    expectClear(fit, view, avoid);
    // The cropped-sea fit survives clamping and zooming back out.
    expect(clampCamera(fit, view, size, fit)).toEqual(fit);
    const backOut = zoomAt(
      zoomAt(fit, 4, 180, 400, view, size, fit),
      0.0001,
      180,
      400,
      view,
      size,
      fit,
    );
    expect(backOut.scale).toBeCloseTo(fit.scale);
    expectClear(backOut, view, avoid);
  });

  it("clamping and zooming out respect the fit instead of recentring under a panel", () => {
    const view = { width: 800, height: 552 };
    const avoid: ScreenBox[] = [
      [299, 66, 407, 43],
      [712, 10, 76, 294],
      [12, 492, 156, 48],
      [644, 445, 138, 95],
    ];
    const fit = fitCamera(view, size, { avoid, content: islands });
    expect(clampCamera(fit, view, size, fit)).toEqual(fit);
    const zoomedIn = zoomAt(fit, 4, 400, 270, view, size, fit);
    const backOut = zoomAt(zoomedIn, 0.0001, 400, 270, view, size, fit);
    expect(backOut.scale).toBeCloseTo(fit.scale);
    expectClear(backOut, view, avoid);
  });
});
