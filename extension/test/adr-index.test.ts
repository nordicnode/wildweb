import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type AdrClaim,
  adrIndexProblems,
  adrNumbersIn,
  duplicateClaims,
  formatAdrIndex,
  parseAdrIndex,
} from "../../scripts/adr-index.ts";

// Backlog B-38 (ADR-0485): every ADR section in docs/DECISIONS.md has an index
// line, every index line has a section, no number is listed twice, and a
// heading never loses its `## `.

const DECISIONS = readFileSync(new URL("../../docs/DECISIONS.md", import.meta.url), "utf8");

describe("ADR index completeness (B-38, ADR-0485)", () => {
  it("keeps docs/DECISIONS.md's index and sections in step", () => {
    const report = parseAdrIndex(DECISIONS);
    expect(adrIndexProblems(report)).toEqual([]);
    expect(report.sectionNumbers.length).toBeGreaterThan(100);
    expect(report.indexNumbers.length).toBe(report.sectionNumbers.length);
  });

  it("reports an index line with no section, and a section with no index line", () => {
    const report = parseAdrIndex(
      ["- ADR-0001 — one", "- ADR-0002 — two", "", "## ADR-0001 — one", "## ADR-0003 — three"].join(
        "\n",
      ),
    );
    expect(report.indexOnly).toEqual([2]);
    expect(report.sectionOnly).toEqual([3]);
    expect(adrIndexProblems(report)).toEqual([
      "index lines with no section: ADR-0002",
      "sections with no index line: ADR-0003",
    ]);
  });

  it("reports a number listed twice in the index or given two sections", () => {
    const report = parseAdrIndex(
      [
        "- ADR-0001 — one",
        "- ADR-0001 — one again",
        "## ADR-0001 — one",
        "## ADR-0001 — one again",
      ].join("\n"),
    );
    expect(report.duplicateIndex).toEqual([1]);
    expect(report.duplicateSections).toEqual([1]);
    expect(formatAdrIndex(report)).toContain("ADRs listed twice in the index: ADR-0001");
  });

  it("reports a heading that lost its `## `, as parallel appends have done", () => {
    const report = parseAdrIndex(["- ADR-0180 — one", " ADR-0180 — one", ""].join("\n"));
    expect(report.malformedHeadings).toHaveLength(1);
    expect(report.malformedHeadings[0]?.line).toBe(2);
    expect(adrIndexProblems(report).join(" | ")).toContain('not a "## ADR-NNNN" heading');
  });

  it("accepts a clean log", () => {
    const report = parseAdrIndex("- ADR-0001 — one\n\n## ADR-0001 — one\n\nBody.\n");
    expect(adrIndexProblems(report)).toEqual([]);
    expect(formatAdrIndex(report)).toBe("ADR index: 1 index line(s), 1 section(s) — complete");
  });

  it("finds the ADR numbers a pull request claims and the clashes between them", () => {
    expect(adrNumbersIn("feat(x): thing (ADR-0362, living villages C2)")).toEqual([362]);
    expect(adrNumbersIn("no adr here")).toEqual([]);
    const claims: AdrClaim[] = [
      { pr: "o/r#1", title: "a", adrs: [362, 363] },
      { pr: "o/r#2", title: "b", adrs: [362] },
      { pr: "o/r#3", title: "c", adrs: [400] },
    ];
    expect(duplicateClaims(claims)).toEqual([{ adr: 362, prs: ["o/r#1", "o/r#2"] }]);
  });
});
