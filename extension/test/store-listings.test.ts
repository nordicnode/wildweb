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
