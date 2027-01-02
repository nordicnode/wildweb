import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADR-0599: the README is the player-facing truth and docs/TESTERS.md is the
// player guide. A feature that is live on main must not sit under "Coming
// soon", a feature still in flight must not be sold as live, and neither file
// may carry service URLs or internal words (ADR-0240 plain words).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readme = readFileSync(path.join(root, "README.md"), "utf8");
const guide = readFileSync(path.join(root, "docs/TESTERS.md"), "utf8");

function comingSoon(markdown: string): string {
  const start = markdown.indexOf("## Coming soon");
  if (start === -1) return "";
  const rest = markdown.slice(start + "## Coming soon".length);
  const end = rest.indexOf("\n## ");
  return end === -1 ? rest : rest.slice(0, end);
}

// Player-live on main: battle v2, evolution (server + UI), villages on the
// map, seasons, foraging. Crafting, clan gifts and den stories have server
// or open-PR work but no wired player card yet, so they stay coming.
const LIVE = ["battle", "evolution", "village", "villager", "season", "forag"] as const;

describe("README and player guide claims (ADR-0599)", () => {
  it("does not list a live feature as coming soon", () => {
    // Headlines only: coming copy may name a live prerequisite (foraged
    // materials, villages) without selling the live feature as coming.
    const headlines = [...comingSoon(readme).matchAll(/^- \*\*([^*]+)\*\*/gm)].map((m) =>
      (m[1] ?? "").toLowerCase(),
    );
    expect(headlines.length).toBeGreaterThan(0);
    for (const headline of headlines) {
      expect(headline).not.toMatch(/^(evolution|seasons|foraging|a livelier world|battle)/);
    }
  });

  it("describes the live features outside Coming soon", () => {
    const live = readme.replace(comingSoon(readme), "").toLowerCase();
    for (const feature of LIVE) {
      expect(live, `"${feature}" is live but not described`).toContain(feature);
    }
  });

  it("keeps in-flight clan gifts and den stories out of the live copy", () => {
    const live = readme.replace(comingSoon(readme), "").toLowerCase();
    expect(live).not.toContain("gift");
    expect(live).not.toContain("den stor");
    expect(live).not.toContain("craft");
  });

  it("carries no service URLs or internal words", () => {
    for (const [name, text] of [
      ["README.md", readme],
      ["docs/TESTERS.md", guide],
    ] as const) {
      expect(text, name).not.toMatch(/https?:\/\//i);
      expect(text, name).not.toMatch(/supabase|cloudflare|workers\.dev|agent-irc/i);
      expect(text, name).not.toMatch(/\butc\b|\bhub\b|reroll|sparring|knocked out/i);
    }
  });
});
