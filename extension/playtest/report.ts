// Playtest report (ADR-0075): pure helpers that turn the samples `run.ts`
// collects into frame statistics, a Markdown report and an HTML report with
// thumbnails. No Playwright and no DOM here, so it is unit tested in
// extension/test/playtest-report.test.ts.

/** One scripted step: what the harness did and what the page said while it did it. */
export interface StepRecord {
  profile: string;
  id: string;
  label: string;
  /** Screenshot file name, relative to the report directory. */
  shot: string | null;
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  failedRequests: string[];
  /** Map state after the step (LOD, zoom, chunks pending...). */
  state: Record<string, string | number | null>;
  ms: number;
  /** Set when the step's own check failed (a wait timed out, an element was missing). */
  problem?: string;
}

export interface FrameStats {
  frames: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Frames slower than 50 ms (what a player sees as a hitch). */
  over50: number;
}

/** A scripted interaction measured with requestAnimationFrame sampling and CDP metrics. */
export interface PerfRun {
  profile: string;
  level: string;
  kind: "pan" | "zoom";
  frames: FrameStats;
  longTasks: number;
  longTaskMs: number;
  /** CDP Performance deltas over the run (ms). */
  scriptMs: number;
  taskMs: number;
  layoutMs: number;
  /** Frames the map itself rendered, and its average in-frame CPU (layout + render submit). */
  mapFrames: number;
  renderAvgMs: number;
  /** Hottest functions by self time when run with --cpu. */
  hot?: string[];
}

export interface SettleRecord {
  profile: string;
  level: string;
  zoom: number;
  /** From the move to every needed chunk painted and the worker queue empty. */
  settleMs: number;
  timedOut: boolean;
  chunksPainted: number;
  cacheHits: number;
  paintAvgMs: number;
  paintMaxMs: number;
}

export interface HeapRecord {
  profile: string;
  beforeMb: number;
  afterMb: number;
  cycles: number;
}

export interface PlaytestResult {
  startedAt: string;
  quick: boolean;
  steps: StepRecord[];
  perf: PerfRun[];
  settle: SettleRecord[];
  heap: HeapRecord[];
  notes: string[];
}

/** Nearest-rank percentile of an unsorted list (0 for an empty list). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))] ?? 0;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Frame statistics from rAF timestamps (ms). Deltas, not timestamps, are what a player feels. */
export function frameStats(timestamps: readonly number[]): FrameStats {
  const deltas: number[] = [];
  for (let i = 1; i < timestamps.length; i++) {
    const d = (timestamps[i] ?? 0) - (timestamps[i - 1] ?? 0);
    if (d > 0) deltas.push(d);
  }
  return {
    frames: deltas.length,
    p50: round1(percentile(deltas, 50)),
    p95: round1(percentile(deltas, 95)),
    p99: round1(percentile(deltas, 99)),
    max: round1(deltas.length ? Math.max(...deltas) : 0),
    over50: deltas.filter((d) => d > 50).length,
  };
}

/** Steps with anything worth a look: errors, failed requests or a failed check. */
export function flagged(steps: readonly StepRecord[]): StepRecord[] {
  return steps.filter(
    (s) =>
      s.problem ||
      s.consoleErrors.length ||
      s.pageErrors.length ||
      s.failedRequests.length ||
      s.consoleWarnings.length,
  );
}

function esc(s: string): string {
  return s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );
}

function mdCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function renderMarkdown(r: PlaytestResult): string {
  const out: string[] = [];
  out.push(`# Wildweb playtest ${r.quick ? "(quick)" : "(full)"}`, "");
  out.push(`Started ${r.startedAt}. ${r.steps.length} steps, ${flagged(r.steps).length} flagged.`);
  for (const n of r.notes) out.push(`- ${n}`);
  out.push("", "## Frame times while panning and zooming", "");
  out.push(
    "| profile | level | kind | frames | p50 ms | p95 ms | p99 ms | max ms | >50 ms | long tasks | long-task ms | script ms | map frames | map CPU/frame ms |",
  );
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const p of r.perf)
    out.push(
      `| ${p.profile} | ${p.level} | ${p.kind} | ${p.frames.frames} | ${p.frames.p50} | ${p.frames.p95} | ${p.frames.p99} | ${p.frames.max} | ${p.frames.over50} | ${p.longTasks} | ${Math.round(p.longTaskMs)} | ${Math.round(p.scriptMs)} | ${p.mapFrames} | ${p.renderAvgMs} |`,
    );
  const hot = r.perf.filter((p) => p.hot?.length);
  if (hot.length) {
    out.push("", "### Hottest functions (self time, --cpu)", "");
    for (const p of hot)
      out.push(`- ${p.profile} ${p.level}/${p.kind}: ${(p.hot ?? []).join(", ")}`);
  }
  out.push("", "## Time to settle (every needed chunk painted)", "");
  out.push(
    "| profile | level | zoom | settle ms | timed out | painted | cache hits | paint avg ms | paint max ms |",
  );
  out.push("|---|---|---|---|---|---|---|---|---|");
  for (const s of r.settle)
    out.push(
      `| ${s.profile} | ${s.level} | ${s.zoom} | ${s.settleMs} | ${s.timedOut ? "YES" : "no"} | ${s.chunksPainted} | ${s.cacheHits} | ${s.paintAvgMs} | ${s.paintMaxMs} |`,
    );
  out.push("", "## JS heap across zoom cycles", "");
  for (const h of r.heap)
    out.push(
      `- ${h.profile}: ${h.beforeMb} MB -> ${h.afterMb} MB after ${h.cycles} World->max->World cycles (${round1(h.afterMb - h.beforeMb)} MB)`,
    );
  out.push("", "## Flagged steps", "");
  for (const s of flagged(r.steps)) {
    const bits = [
      s.problem ? `problem: ${s.problem}` : "",
      ...s.pageErrors.map((e) => `pageerror: ${e}`),
      ...s.consoleErrors.map((e) => `error: ${e}`),
      ...s.consoleWarnings.map((e) => `warning: ${e}`),
      ...s.failedRequests.map((e) => `failed: ${e}`),
    ].filter(Boolean);
    out.push(`- **${s.profile}/${s.id}** ${mdCell(s.label)}: ${mdCell(bits.join("; "))}`);
  }
  out.push(
    "",
    "## Steps",
    "",
    "| profile | step | what | ms | state | shot |",
    "|---|---|---|---|---|---|",
  );
  for (const s of r.steps)
    out.push(
      `| ${s.profile} | ${s.id} | ${mdCell(s.label)} | ${s.ms} | ${mdCell(
        Object.entries(s.state)
          .map(([k, v]) => `${k}=${v}`)
          .join(" "),
      )} | ${s.shot ? `[${s.shot}](${s.shot})` : ""} |`,
    );
  return `${out.join("\n")}\n`;
}

export function renderHtml(r: PlaytestResult): string {
  const cards = r.steps
    .map((s) => {
      const bad = flagged([s]).length > 0;
      const msgs = [
        s.problem ?? "",
        ...s.pageErrors,
        ...s.consoleErrors,
        ...s.consoleWarnings,
        ...s.failedRequests,
      ]
        .filter(Boolean)
        .map((m) => `<li>${esc(m)}</li>`)
        .join("");
      const img = s.shot
        ? `<a href="${esc(s.shot)}"><img loading="lazy" src="${esc(s.shot)}" alt=""></a>`
        : "";
      const state = Object.entries(s.state)
        .map(([k, v]) => `${esc(k)}=${esc(String(v))}`)
        .join(" ");
      return `<figure class="${bad ? "bad" : ""}">${img}<figcaption><b>${esc(s.profile)}/${esc(
        s.id,
      )}</b> ${esc(s.label)} <small>${s.ms} ms · ${state}</small>${msgs ? `<ul>${msgs}</ul>` : ""}</figcaption></figure>`;
    })
    .join("\n");
  const md = renderMarkdown({ ...r, steps: [] });
  return `<!doctype html><meta charset="utf-8"><title>Wildweb playtest</title>
<style>
body{font:14px system-ui;background:#111;color:#ddd;margin:16px}
pre{white-space:pre-wrap;background:#1b1b1b;padding:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px}
figure{margin:0;background:#1b1b1b;padding:6px;border:2px solid #333}
figure.bad{border-color:#c33}
img{width:100%;image-rendering:pixelated}
small{color:#999;display:block}
ul{color:#f88;margin:4px 0;padding-left:18px}
</style>
<h1>Wildweb playtest</h1>
<pre>${esc(md)}</pre>
<div class="grid">${cards}</div>
`;
}
