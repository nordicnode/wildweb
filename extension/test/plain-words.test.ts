import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catchErrorMessage, encounterView } from "../src/encounter";
import { GAME_ERROR_COPY } from "../src/error-copy";
import { denFlipEvents, recoveryEvents } from "../src/notify";
import {
  awayNotice,
  blightTraitText,
  noSpawnText,
  pulseWaitingText,
  quietWildsText,
  settlingText,
  WHILE_THEY_REST,
} from "../src/panel-state";
import { questClaimNotice, questRow } from "../src/quests";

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
  [/knocked out|knockout/i, "knocked out"],
  [/\broster\b/i, "roster"],
  [/\bcurated\b/i, "curated"],
  [/\bclutch\b/i, "clutch"],
  [/reroll(ed)?/i, "reroll"],
  [/reload the extension/i, "reload the extension"],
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
  it("gives the next hour in the player's own clock, in at most two sentences", () => {
    const next = new Date(NOW + 50 * 60_000);
    const hour = next.getHours() % 12 === 0 ? 12 : next.getHours() % 12;
    const label = `${hour} ${next.getHours() < 12 ? "am" : "pm"}`;
    expect(noSpawnText(NOW)).toContain(`at ${label}`);
    expect(noSpawnText(NOW)).not.toContain("top of the hour");
    for (const text of [
      noSpawnText(NOW),
      quietWildsText(NOW),
      settlingText(),
      pulseWaitingText(),
    ]) {
      expect(text.split(". ").length, text).toBeLessThanOrEqual(2);
    }
  });

  it("says resting, team and tended instead of knockout, roster and care", () => {
    expect(awayNotice(["Bognewt"])).not.toMatch(/knocked out/i);
    expect(awayNotice(["Bognewt"])).toContain("resting");
    expect(blightTraitText({ blighted: true, cleansed: false, blightCareDays: 3 })).toBe(
      "(Blighted, 3 of 7 days tended)",
    );
    expect(WHILE_THEY_REST.map((i) => i.text).join(" ")).not.toContain("each tend");
    expect(catchErrorMessage("roster_full")).toContain("team is full");
  });

  it("keeps quest and notification copy in plain words", () => {
    const listing = { rerollAvailable: false };
    const quest = {
      id: "q1",
      period: "daily",
      slot: 0,
      title: "Catch one",
      progress: 1,
      goal: 1,
      reward: { shells: 15, energy: 1, xp: 30 },
      complete: true,
      claimed: false,
      rerolled: false,
    } as const;
    expect(questRow(quest as never, listing).statusText).toBe("Ready to claim");
    expect(
      questClaimNotice({ alreadyClaimed: false, reward: quest.reward, bonus: null } as never),
    ).toMatch(/^You claimed /);
    const recovered = recoveryEvents([{ id: "c1", name: "Bognewt", koUntil: NOW }], NOW);
    expect(recovered.events[0]?.message).toContain("is rested");
    expect(recovered.events[0]?.message).not.toContain("recovered");
    const flipped = denFlipEvents(
      [{ key: "k", label: "example.com", tribe: "emberclaw", since: NOW }],
      { k: "tidewalkers" } as never,
      NOW,
    );
    for (const text of [flipped.events[0]?.title ?? "", flipped.events[0]?.message ?? ""]) {
      expect(jargonIn(text), text).toEqual([]);
    }
  });
});

// No pending UI strings: O12 rewrote the last Hub/JSON labels, so the scan
// covers every player-facing literal with no exemptions.
// Battle-log lines may say "knocked out" (glossary: resting everywhere else).
const BATTLE_LOG: ReadonlySet<string> = new Set([
  // biome-ignore lint/suspicious/noTemplateCurlyInString: exact source literal being exempted
  "Turn ${turn}: ${label(event[2] as number)} is knocked out.",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: exact source literal being exempted
  "${l(beat.actor)} is knocked out.",
]);
const PENDING_UI: ReadonlySet<string> = BATTLE_LOG;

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
    if (/^[a-z][a-z0-9-]*:/.test(raw) || raw.startsWith("/")) {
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
            const hits = jargonIn(text.replace(/\$\{[^}]*\}/g, " "));
            if (hits.length > 0) {
              leaks.push(`${rel}:${index + 1} [${hits.join(", ")}] ${text}`);
            }
          }
        });
    }
    expect(leaks).toEqual([]);
  });
});
