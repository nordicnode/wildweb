import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ADR-0601 (board task #73): the Chrome Web Store draft must stay consistent
// with the manifest and the privacy policy, like the Edge and AMO drafts.
// Every permission the manifest declares needs a justification in the
// listing, the data-usage answers and Limited Use certifications must be
// present, and the policy must carry the Limited Use affirmation sentence.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = JSON.parse(
  readFileSync(path.join(root, "extension/public/manifest.json"), "utf8"),
) as {
  permissions: string[];
  optional_permissions?: string[];
  optional_host_permissions?: string[];
};
const policy = readFileSync(path.join(root, "docs/privacy-policy-draft.md"), "utf8");
const chromePath = path.join(root, "docs/store/chrome-listing.md");

const LIMITED_USE_SENTENCE =
  "The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.";

describe("Chrome Web Store listing draft (ADR-0601)", () => {
  it("exists alongside the Edge and AMO drafts", () => {
    expect(existsSync(chromePath)).toBe(true);
  });

  it("justifies every manifest permission, required and optional", () => {
    const listing = readFileSync(chromePath, "utf8");
    const declared = [
      ...manifest.permissions,
      ...(manifest.optional_permissions ?? []),
      ...(manifest.optional_host_permissions ?? []),
    ];
    expect(declared.length).toBeGreaterThan(0);
    for (const permission of declared) {
      expect(listing, `no justification for ${permission}`).toContain(`\`${permission}\``);
    }
    expect(listing).not.toContain("`host_permissions` are required");
  });

  it("states the single purpose, remote-code answer and category", () => {
    const listing = readFileSync(chromePath, "utf8");
    expect(listing).toMatch(/single purpose/i);
    expect(listing).toMatch(/side panel/i);
    expect(listing).toMatch(/remote code/i);
    expect(listing).toMatch(/\*\*No, I am not using remote code\.\*\*/);
    expect(listing).toMatch(/category/i);
    expect(listing).toMatch(/entertainment|games/i);
  });

  it("answers every data-usage category and certifies Limited Use", () => {
    const listing = readFileSync(chromePath, "utf8");
    for (const category of [
      "Personally identifiable information",
      "Health information",
      "Financial and payment information",
      "Authentication information",
      "Personal communications",
      "Location",
      "Web history",
      "User activity",
      "Website content",
    ]) {
      expect(listing, `missing data category ${category}`).toContain(category);
    }
    expect(listing).toMatch(/do not sell or transfer/i);
    expect(listing).toMatch(/unrelated to (my|the) item's single purpose/i);
    expect(listing).toMatch(/creditworthiness or for lending/i);
    expect(listing).toContain(LIMITED_USE_SENTENCE);
  });

  it("puts the Limited Use affirmation in the privacy policy", () => {
    expect(policy).toContain(LIMITED_USE_SENTENCE);
  });

  it("flags the open submission questions instead of inventing answers", () => {
    const listing = readFileSync(chromePath, "utf8");
    // Pinned tester key (ADR-0026), the $5 fee / account, and the support
    // address are Mikey's calls, not drafting decisions. Mikey decided not
    // to publish a personal address (ADR-0602, board task #69), so the
    // placeholder stands and no email address may appear.
    expect(listing).toMatch(/ADR-0026/);
    expect(listing).toMatch(/tester key/i);
    expect(listing).toMatch(/\$5/);
    expect(listing).toMatch(/support (email|contact)/i);
    expect(listing).toContain("a support address Mikey reads");
    expect(listing).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });

  it("has reviewer notes a tester can follow", () => {
    const listing = readFileSync(chromePath, "utf8");
    expect(listing).toMatch(/notes for (the )?reviewer|reviewer notes/i);
    expect(listing).toMatch(/sign in/i);
    expect(listing).toMatch(/scout/i);
  });
});

// ADR-0603 (board task #74): store promo tiles at the exact sizes Chrome and
// Edge ask for, composed from the ADR-0081 banner parts by scripts/art/logo.ts,
// and the listing drafts point at the files. The five 1280x800 screenshots are
// pinned by name in docs/store/images/README.md until they can be captured
// from the built extension (Playwright Chromium); no padded or stale render
// stands in for them.
const imagesDir = path.join(root, "docs/store/images");

function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("store promo tiles (ADR-0603)", () => {
  it("small promo tile is exactly 440x280 and marquee exactly 1400x560", () => {
    expect(pngSize(path.join(imagesDir, "promo-small-440x280.png"))).toEqual({
      width: 440,
      height: 280,
    });
    expect(pngSize(path.join(imagesDir, "promo-marquee-1400x560.png"))).toEqual({
      width: 1400,
      height: 560,
    });
  });

  it("chrome and edge drafts reference the tile files", () => {
    for (const draft of ["chrome-listing.md", "edge-listing.md"]) {
      const text = readFileSync(path.join(root, "docs/store", draft), "utf8");
      expect(text, draft).toContain("images/promo-small-440x280.png");
      expect(text, draft).toContain("images/promo-marquee-1400x560.png");
      expect(text, draft).toContain("images/README.md");
    }
  });

  it("listing drafts name the same five screenshot scenes as the images README", () => {
    // ADR-0603 pins five scenes; the drafts used to swap the Hub map for
    // "the badge on a site" (and AMO listed six).
    for (const draft of ["chrome-listing.md", "edge-listing.md", "amo-listing.md"]) {
      const text = readFileSync(path.join(root, "docs/store", draft), "utf8");
      expect(text, draft).toMatch(
        /signed out, tribe pick, starter hatch, scouting a den, the Hub map/,
      );
      expect(text, draft).not.toMatch(/badge on a site/);
    }
  });

  it("images README pins the five 1280x800 screenshots by name", () => {
    const readme = readFileSync(path.join(imagesDir, "README.md"), "utf8");
    for (const name of [
      "screenshot-1-signed-out-panel-1280x800.png",
      "screenshot-2-tribe-pick-1280x800.png",
      "screenshot-3-starter-hatch-1280x800.png",
      "screenshot-4-scouting-a-den-1280x800.png",
      "screenshot-5-hub-map-1280x800.png",
    ]) {
      expect(readme).toContain(name);
    }
    expect(readme).toMatch(/1280×800|1280x800/);
  });
});
