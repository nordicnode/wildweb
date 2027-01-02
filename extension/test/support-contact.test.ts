import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  renderSupportContact,
  SUPPORT_CONTACT_PLACEHOLDER,
  SUPPORT_EMAIL,
} from "../src/about-credits";

// ADR-0602 (board task #69): Mikey decided on 2027-01-01 not to publish a
// personal address. Until a dedicated support address exists, the Chrome,
// Edge and AMO listing drafts and the privacy policy carry the placeholder
// "a support address Mikey reads" and no email address at all, and the
// Settings > About contact line stays hidden so players never see
// placeholder wording.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;

interface FakeNode {
  tag: string;
  textContent: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  href: string;
  hidden: boolean;
  append(...nodes: (FakeNode | string)[]): void;
}
function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    textContent: "",
    dataset: {},
    children: [],
    href: "",
    hidden: false,
    append(...nodes) {
      for (const child of nodes) {
        node.children.push(
          typeof child === "string" ? { ...fakeNode("#text"), textContent: child } : child,
        );
      }
    },
  };
  return node;
}
const originalDocument = globalThis.document;
afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
});
function textOf(node: FakeNode): string {
  return node.textContent + node.children.map(textOf).join("");
}

describe("support contact (ADR-0602, task #69)", () => {
  it("publishes no address yet: SUPPORT_EMAIL is empty, placeholder pinned", () => {
    expect(SUPPORT_EMAIL).toBe("");
    expect(SUPPORT_CONTACT_PLACEHOLDER).toBe("a support address Mikey reads");
  });

  it("puts the placeholder, and no email address, in every listing and the policy", () => {
    for (const rel of [
      "docs/store/chrome-listing.md",
      "docs/store/edge-listing.md",
      "docs/store/amo-listing.md",
      "docs/privacy-policy-draft.md",
    ]) {
      const text = read(rel);
      expect(text, rel).toContain(SUPPORT_CONTACT_PLACEHOLDER);
      expect(text, rel).not.toMatch(EMAIL);
    }
  });

  it("hides the About contact line while the placeholder stands", () => {
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => fakeNode(tag),
      createTextNode: (text: string) => ({ ...fakeNode("#text"), textContent: text }),
    };
    const block = renderSupportContact() as unknown as FakeNode;
    expect(block.dataset.supportContact).toBe("");
    expect(block.hidden).toBe(true);
    expect(textOf(block)).toBe("");
    expect(block.children.find((n) => n.tag === "a")).toBeUndefined();
  });

  it("wires the contact line into Settings > About", () => {
    expect(read("extension/src/panel/settings.ts")).toContain("renderSupportContact()");
  });
});
