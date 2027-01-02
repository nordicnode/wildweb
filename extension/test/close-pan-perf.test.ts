import { describe, expect, it } from "vitest";
import { chunkDenMemo } from "../src/hub/atlas/den-layout";

// Task #144: updateChunks() runs every rAF while panning and used to call
// closeDens() per chunk per layer (terrain AND roads), each re-running the
// full den layout. The memo must lay a chunk out once per data version and
// serve every later frame/layer from cache.
describe("chunkDenMemo (#144 close pan relayout)", () => {
  it("computes a chunk once per version across layers and frames", () => {
    const memo = chunkDenMemo<string[]>();
    const source = { version: 1 };
    let calls = 0;
    const compute = () => {
      calls++;
      return ["den"];
    };
    // terrain, roads, then 60 pan frames over the same chunk
    for (let frame = 0; frame < 62; frame++) {
      expect(memo(source, 3, 4, compute)).toEqual(["den"]);
    }
    expect(calls).toBe(1);
  });

  it("computes distinct chunks separately", () => {
    const memo = chunkDenMemo<number>();
    const source = { version: 1 };
    let calls = 0;
    const at = (cx: number, cy: number) =>
      memo(source, cx, cy, () => {
        calls++;
        return cx * 100 + cy;
      });
    expect(at(1, 2)).toBe(102);
    expect(at(1, 3)).toBe(103);
    expect(at(2, 2)).toBe(202);
    expect(at(1, 2)).toBe(102);
    expect(calls).toBe(3);
  });

  it("recomputes when the source version bumps or the source swaps", () => {
    const memo = chunkDenMemo<number>();
    let calls = 0;
    const compute = () => ++calls;
    expect(memo({ version: 1 }, 0, 0, compute)).toBe(1);
    const same = { version: 1 };
    expect(memo(same, 0, 0, compute)).toBe(2); // new source object
    expect(memo(same, 0, 0, compute)).toBe(2); // cached
    same.version = 2;
    expect(memo(same, 0, 0, compute)).toBe(3); // version bump
    expect(memo(null, 0, 0, compute)).toBe(4); // source cleared
  });

  it("evicts oldest chunks past the cap instead of growing forever", () => {
    const memo = chunkDenMemo<number>(4);
    const source = { version: 1 };
    let calls = 0;
    const at = (cx: number) =>
      memo(source, cx, 0, () => {
        calls++;
        return cx;
      });
    for (let cx = 0; cx < 6; cx++) at(cx);
    expect(calls).toBe(6);
    at(5); // newest still cached
    expect(calls).toBe(6);
    at(0); // oldest evicted, recomputes
    expect(calls).toBe(7);
  });
});
