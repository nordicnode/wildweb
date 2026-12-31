import { WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { emptyFog, revealAround } from "../src/fog";
import { clampCamera, fitCamera, minScale, panBy, screenToWorld, zoomAt } from "../src/hub/camera";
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
