import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catchErrorMessage, encounterView } from "../src/encounter";
import { GAME_ERROR_COPY } from "../src/error-copy";
import {
  noSpawnText,
  pulseWaitingText,
  quietWildsText,
  settlingText,
  WHILE_THEY_REST,
} from "../src/panel-state";

// ADR-0240: player copy speaks in plain words (the onboarding-v2 glossary). These
// are the internal names a player should never read. If a later change trips the
// source scan, rewrite the player's words in the glossary's term (wild creature,
// the wilds, Map, practice fight, resting, the hour) rather than loosening the rule;
// a literal that is not player copy (a key, a seed, a class list) is already skipped.
const JARGON: readonly [RegExp, string][] = [
  [/\bworld pulse\b/i, "World Pulse"],
  [/\butc\b/i, "UTC"],
  [/\bspawn(s|ed|ing)?\b/i, "spawn"],
  [/\bslot(s)?\b/i, "slot"],
  [/\bdeep wilds\b/i, "deep wilds"],
  [/\bspar(ring)?\b/i, "spar"],
  [/\bjson\b/i, "JSON"],
  [/\bhub\b/i, "Hub"],
  [/\bthe pulse\b/i, "the pulse"],
  [/\(free, local\)/i, "free, local"],
];

function jargonIn(text: string): string[] {
  return JARGON.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);
}

const NOW = Date.UTC(2027, 0, 1, 12, 10);

describe("plain-words copy (ADR-0240)", () => {
  it("never leaks an internal name in the error copy table", () => {
    for (const [code, text] of Object.entries(GAME_ERROR_COPY)) {
      expect(jargonIn(text), `${code}: ${text}`).toEqual([]);
      expect(text, code).not.toContain(code);
      expect(text, code).not.toMatch(/[a-z]+_[a-z]+/);
    }
  });

  it("says the hourly wait, the quiet wilds and the empty states in plain words", () => {
    const copy = [
      noSpawnText(NOW),
      pulseWaitingText(),
      quietWildsText(NOW),
      settlingText(),
      ...WHILE_THEY_REST.map((item) => item.text),
    ];
    for (const text of copy) {
      expect(jargonIn(text), text).toEqual([]);
      expect(text, text).not.toMatch(/null|undefined|\[object/);
    }
  });

  it("talks about the wild creature and the catch without internal terms", () => {
    const spawn = { speciesId: "bognewt", rarity: "common", slot: 1 } as const;
    const view = encounterView({ spawn, energy: 5, outcome: null, busy: false });
    const copy = [
      view.title,
      view.oddsHint,
      view.catchLabel,
      String(view.note ?? ""),
      catchErrorMessage("no_spawn") ?? "",
      catchErrorMessage("already_attempted") ?? "",
      catchErrorMessage("catch_cap") ?? "",
      catchErrorMessage("roster_full") ?? "",
    ];
    for (const text of copy) {
      expect(jargonIn(text), text).toEqual([]);
    }
  });
});

// Hark's UI branches (feat/panel-tabs, feat/hub-tabs) own the side panel and the Hub
// pages, so the copy pass hands these exact replacement strings to Hark in
// docs/HANDOFF.md ("Needs UI") instead of editing them here.
const PENDING_UI: ReadonlySet<string> = new Set([
  "Hub is missing ${selector}",
  "The Blight's reach arrives with the World Pulse.",
  "Hub sections",
  "Orders JSON",
  "${site.domain} · Deep wilds (${biome.name})",
  "Spar scouted den (free, local)",
  "Open the Hub",
]);

const sourceRoot = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      return sourceFiles(full);
    }
    return /\.(ts|html)$/.test(entry) ? [full] : [];
  });
}

/** Quoted text on one line that reads as a sentence or a label, not as a key or a class list. */
function textLiterals(line: string): string[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return [];
  }
  const found: string[] = [];
  for (const match of line.matchAll(/(["'`])((?:\\.|(?!\1).)*?)\1/g)) {
    const raw = match[2] ?? "";
    if (PENDING_UI.has(raw)) {
      continue;
    }
    // Storage and cache keys ("spar:v2:...", "world:hour") are never read by a player.
    if (/^[a-z][a-z0-9-]*:/.test(raw)) {
      continue;
    }
    // Drop template expressions: they are code, not words the player reads.
    const body = raw.replace(/\$\{[^}]*\}/g, " ").trim();
    // "label: text" is a real sentence; scan the words after the label, not the label.
    const text = body.replace(/^[^:]{0,40}:\s*/, "").trim();
    if (!text.includes(" ")) {
      continue;
    }
    // "hub-panel placeholder" and "encounter-card is-empty" are class lists.
    const tokens = text.split(/\s+/);
    if (tokens.every((token) => /^[a-z][a-z0-9-]*$/.test(token))) {
      continue;
    }
    found.push(raw);
  }
  return found;
}

describe("plain-words copy in the extension source (ADR-0240)", () => {
  it("keeps internal names out of every player-facing string literal", () => {
    const leaks: string[] = [];
    for (const file of sourceFiles(sourceRoot)) {
      const rel = path.relative(sourceRoot, file);
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          for (const text of textLiterals(line)) {
            const hits = jargonIn(text);
            if (hits.length > 0) {
              leaks.push(`${rel}:${index + 1} [${hits.join(", ")}] ${text}`);
            }
          }
        });
    }
    expect(leaks).toEqual([]);
  });
});
