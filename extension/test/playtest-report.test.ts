import { describe, expect, it } from "vitest";
import {
  flagged,
  frameStats,
  type PlaytestResult,
  percentile,
  renderHtml,
  renderMarkdown,
  type StepRecord,
} from "../playtest/report.ts";

const step = (over: Partial<StepRecord> = {}): StepRecord => ({
  profile: "fresh",
  id: "s",
  label: "a step",
  shot: "fresh-001-s.png",
  consoleErrors: [],
  consoleWarnings: [],
  pageErrors: [],
  failedRequests: [],
  state: { lod: "world", zoom: 6 },
  ms: 10,
  ...over,
});

describe("playtest report", () => {
  it("takes nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 95)).toBe(100);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 100], 90)).toBe(9);
  });

  it("measures frames from rAF timestamp deltas and counts hitches", () => {
    const ts = [0, 16.7, 33.4, 50.1, 120, 136.7];
    const s = frameStats(ts);
    expect(s.frames).toBe(5);
    expect(s.p50).toBe(16.7);
    expect(s.max).toBe(69.9);
    expect(s.over50).toBe(1);
    expect(frameStats([5]).frames).toBe(0);
  });

  it("flags steps with errors, failed requests or failed checks only", () => {
    const steps = [
      step(),
      step({ id: "e", pageErrors: ["boom"] }),
      step({ id: "p", problem: "timed out" }),
      step({ id: "f", failedRequests: ["404 x"] }),
    ];
    expect(flagged(steps).map((s) => s.id)).toEqual(["e", "p", "f"]);
  });

  it("renders Markdown tables and escaped HTML with thumbnails", () => {
    const r: PlaytestResult = {
      startedAt: "2026-12-31T00:00:00Z",
      quick: true,
      steps: [step({ label: "a <b> | c", consoleErrors: ["<script>"] })],
      perf: [
        {
          profile: "fresh",
          level: "world",
          kind: "pan",
          frames: frameStats([0, 16, 32]),
          longTasks: 0,
          longTaskMs: 0,
          scriptMs: 3,
          taskMs: 5,
          layoutMs: 1,
          mapFrames: 2,
          renderAvgMs: 4.5,
        },
      ],
      settle: [
        {
          profile: "fresh",
          level: "close",
          zoom: 80,
          settleMs: 1200,
          timedOut: false,
          chunksPainted: 20,
          cacheHits: 0,
          paintAvgMs: 30,
          paintMaxMs: 90,
        },
      ],
      heap: [{ profile: "fresh", beforeMb: 40, afterMb: 42.5, cycles: 3 }],
      notes: [],
    };
    const md = renderMarkdown(r);
    expect(md).toContain("(quick)");
    expect(md).toContain("| fresh | world | pan | 2 | 16 |");
    expect(md).toContain("| 3 | 2 | 4.5 |");
    expect(md).toContain("| fresh | close | 80 | 1200 | no |");
    expect(md).toContain("40 MB -> 42.5 MB");
    expect(md).toContain("a <b> \\| c");
    const html = renderHtml(r);
    expect(html).toContain('<img loading="lazy" src="fresh-001-s.png"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('class="bad"');
  });
});
