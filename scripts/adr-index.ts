// ADR index check (backlog B-38, ADR-0485): docs/DECISIONS.md keeps an index
// line (`- ADR-0012 — ...`) and a section (`## ADR-0012 — ...`) for every
// decision. This reports the gaps that slip in through parallel appends:
// an index line with no section, a section with no index line, a number
// listed twice, and a heading that lost its `## `.
//
// Usage:
//   node scripts/adr-index.ts            report on docs/DECISIONS.md
//   node scripts/adr-index.ts --prs      also list ADR numbers claimed by
//                                        more than one open pull request (needs `gh`)
//
// Read-only: no network unless --prs is passed, no writes, no dependencies.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DECISIONS_FILE = path.join(REPO_ROOT, "docs", "DECISIONS.md");

export interface AdrIndexReport {
  /** Numbers with an index line (`- ADR-NNNN — ...`), in file order. */
  indexNumbers: number[];
  /** Numbers with a section (`## ADR-NNNN ...`), in file order. */
  sectionNumbers: number[];
  /** Numbers whose index line appears more than once. */
  duplicateIndex: number[];
  /** Numbers whose section appears more than once. */
  duplicateSections: number[];
  /** Index lines with no matching section. */
  indexOnly: number[];
  /** Sections with no matching index line. */
  sectionOnly: number[];
  /** Lines that look like a section heading but are not `## ADR-NNNN`. */
  malformedHeadings: Array<{ line: number; text: string }>;
}

const INDEX_LINE = /^- ADR-(\d{4}) — /;
const SECTION_LINE = /^## ADR-(\d{4})\b/;
/** A line that mentions an ADR heading but is not the canonical `## ` shape. */
const LOOSE_SECTION = /^\s{0,3}(?:#\s+)?ADR-(\d{4})\s+—/;

export function parseAdrIndex(markdown: string): AdrIndexReport {
  const indexNumbers: number[] = [];
  const sectionNumbers: number[] = [];
  const malformedHeadings: Array<{ line: number; text: string }> = [];
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const idx = INDEX_LINE.exec(line);
    if (idx) {
      indexNumbers.push(Number(idx[1]));
      continue;
    }
    if (SECTION_LINE.test(line)) {
      const number = /^## ADR-(\d{4})\b/.exec(line)?.[1];
      if (number) {
        sectionNumbers.push(Number(number));
      }
      continue;
    }
    if (LOOSE_SECTION.test(line)) {
      malformedHeadings.push({ line: i + 1, text: line.trim().slice(0, 90) });
    }
  }
  const count = (numbers: number[]): Map<number, number> => {
    const map = new Map<number, number>();
    for (const n of numbers) {
      map.set(n, (map.get(n) ?? 0) + 1);
    }
    return map;
  };
  const indexCounts = count(indexNumbers);
  const sectionCounts = count(sectionNumbers);
  const indexSet = new Set(indexNumbers);
  const sectionSet = new Set(sectionNumbers);
  const dups = (counts: Map<number, number>): number[] =>
    [...counts.entries()]
      .filter(([, n]) => n > 1)
      .map(([n]) => n)
      .sort((a, b) => a - b);
  return {
    indexNumbers,
    sectionNumbers,
    duplicateIndex: dups(indexCounts),
    duplicateSections: dups(sectionCounts),
    indexOnly: [...indexSet].filter((n) => !sectionSet.has(n)).sort((a, b) => a - b),
    sectionOnly: [...sectionSet].filter((n) => !indexSet.has(n)).sort((a, b) => a - b),
    malformedHeadings,
  };
}

/** The problems as plain lines; an empty list means the index is complete. */
export function adrIndexProblems(report: AdrIndexReport): string[] {
  const problems: string[] = [];
  const pad = (numbers: number[]): string =>
    numbers.map((n) => `ADR-${String(n).padStart(4, "0")}`).join(", ");
  if (report.indexOnly.length > 0) {
    problems.push(`index lines with no section: ${pad(report.indexOnly)}`);
  }
  if (report.sectionOnly.length > 0) {
    problems.push(`sections with no index line: ${pad(report.sectionOnly)}`);
  }
  if (report.duplicateIndex.length > 0) {
    problems.push(`ADRs listed twice in the index: ${pad(report.duplicateIndex)}`);
  }
  if (report.duplicateSections.length > 0) {
    problems.push(`ADRs with two sections: ${pad(report.duplicateSections)}`);
  }
  for (const bad of report.malformedHeadings) {
    problems.push(`line ${bad.line} is not a "## ADR-NNNN" heading: ${bad.text}`);
  }
  return problems;
}

export function formatAdrIndex(report: AdrIndexReport): string {
  const problems = adrIndexProblems(report);
  const header = `ADR index: ${report.indexNumbers.length} index line(s), ${report.sectionNumbers.length} section(s)`;
  return problems.length === 0
    ? `${header} — complete`
    : `${header}\n${problems.map((p) => `- ${p}`).join("\n")}`;
}

export interface AdrClaim {
  /** `owner/repo#number`. */
  pr: string;
  title: string;
  adrs: number[];
}

/** ADR numbers a pull request claims, from its title and body. */
export function adrNumbersIn(text: string): number[] {
  const found = new Set<number>();
  for (const match of text.matchAll(/\bADR-(\d{4})\b/g)) {
    const number = Number(match[1]);
    if (Number.isFinite(number)) {
      found.add(number);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** ADR numbers claimed by more than one open pull request (a numbering clash).
 * A claim is read from the PR title, where this repo puts the ADR it owns; the
 * body usually cites other ADRs it merely builds on. */
export function duplicateClaims(
  claims: readonly AdrClaim[],
): Array<{ adr: number; prs: string[] }> {
  const byAdr = new Map<number, string[]>();
  for (const claim of claims) {
    for (const adr of claim.adrs) {
      const list = byAdr.get(adr) ?? [];
      list.push(claim.pr);
      byAdr.set(adr, list);
    }
  }
  return [...byAdr.entries()]
    .filter(([, prs]) => prs.length > 1)
    .map(([adr, prs]) => ({ adr, prs: [...prs].sort() }))
    .sort((a, b) => a.adr - b.adr);
}

function openPrClaims(): AdrClaim[] | null {
  try {
    const raw = execGh([
      "pr",
      "list",
      "--repo",
      "nordicnode/wildweb",
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,title,body",
    ]);
    const parsed = JSON.parse(raw) as Array<{ number: number; title: string; body: string }>;
    return parsed.map((pr) => ({
      pr: `nordicnode/wildweb#${pr.number}`,
      title: pr.title,
      adrs: adrNumbersIn(pr.title),
    }));
  } catch {
    return null;
  }
}

function execGh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8" });
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const report = parseAdrIndex(readFileSync(DECISIONS_FILE, "utf8"));
  console.log(formatAdrIndex(report));
  let failed = adrIndexProblems(report).length > 0;
  if (argv.includes("--prs")) {
    const claims = openPrClaims();
    if (claims === null) {
      console.log("open PR claims: skipped (gh not available)");
    } else {
      const clashes = duplicateClaims(claims);
      console.log(
        clashes.length === 0
          ? `open PR claims: no ADR number claimed by two open pull requests (${claims.length} PRs checked)`
          : `open PR claims:\n${clashes
              .map((c) => `- ADR-${String(c.adr).padStart(4, "0")} claimed by ${c.prs.join(", ")}`)
              .join("\n")}`,
      );
      failed = failed || clashes.length > 0;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
