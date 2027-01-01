// The three plain-words "why you won or lost" lines (ADR-0172) as both
// battle surfaces render them (ADR-0560): under the result, above the replay
// or text log. A null/empty summary (v1 battle, older server) renders
// nothing, so the existing text log stays the fallback.

/** Up to three non-empty summary lines from a server payload, or []. */
export function battleSummaryLines(summary: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(summary)) return [];
  return summary
    .filter((line): line is string => typeof line === "string" && line.trim().length > 0)
    .slice(0, 3);
}

/** The summary block, or null when there is no summary to show. */
export function renderBattleSummary(
  summary: readonly string[] | null | undefined,
  lineClassName = "",
): HTMLElement | null {
  const lines = battleSummaryLines(summary);
  if (lines.length === 0) return null;
  const box = document.createElement("div");
  box.className = "battle-summary";
  box.dataset.battleSummary = String(lines.length);
  for (const line of lines) {
    const p = document.createElement("p");
    if (lineClassName) p.className = lineClassName;
    p.textContent = line;
    box.append(p);
  }
  return box;
}
