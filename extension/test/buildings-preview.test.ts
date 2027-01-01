// Writes the building-kit preview sheets (1x, 4x, 1x on grass and the tiled
// wall strip) when BUILDING_PREVIEW_DIR is set; skipped otherwise, so CI
// stays quiet.
import { describe, expect, it } from "vitest";
import { writeBuildingSheets } from "../../scripts/art/preview-buildings";

describe("building kit previews", () => {
  it.skipIf(!process.env.BUILDING_PREVIEW_DIR)("writes the preview sheets", () => {
    const outDir = process.env.BUILDING_PREVIEW_DIR!;
    const files = writeBuildingSheets(outDir);
    expect(files.map((f) => f.file)).toEqual([
      "buildings-1x.png",
      "buildings-4x.png",
      "buildings-1x-grass.png",
      "buildings-wall-1x.png",
      "buildings-wall-4x.png",
    ]);
    for (const f of files) console.log(`${outDir}/${f.file} ${f.w}x${f.h}`);
  });
});
