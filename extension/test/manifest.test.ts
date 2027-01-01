import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ALLOWED_PERMISSIONS = [
  "activeTab",
  "tabs",
  "identity",
  "storage",
  "sidePanel",
  "alarms",
  "notifications",
];

const manifest = JSON.parse(
  readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"),
);

describe("manifest.json", () => {
  it("is MV3 and requests only the allowed permissions", () => {
    expect(manifest.manifest_version).toBe(3);
    expect([...manifest.permissions].sort()).toEqual([...ALLOWED_PERMISSIONS].sort());
  });

  it("never runs in incognito", () => {
    expect(manifest.incognito).toBe("not_allowed");
  });

  it("requests no host permissions and injects no content scripts", () => {
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
  });

  it("keeps Sharper sorting optional: scripting and all-sites access only on request (ADR-0131, ADR-0135)", () => {
    expect(manifest.optional_permissions).toEqual(["scripting"]);
    expect(manifest.optional_host_permissions).toEqual(["<all_urls>"]);
    expect(manifest.permissions).not.toContain("scripting");
  });

  it("opens a side panel from a service worker", () => {
    expect(manifest.side_panel?.default_path).toBe("sidepanel.html");
    expect(manifest.background?.service_worker).toBe("background.js");
  });

  it("declares bundled toolbar and store icons at every manifest size (ADR-0026, ADR-0081)", () => {
    for (const size of [16, 32, 48, 128]) {
      const file = `icon-${size}.png`;
      expect(manifest.icons?.[String(size)]).toBe(file);
      const url = new URL(`../public/${file}`, import.meta.url);
      expect(existsSync(url)).toBe(true);
      const png = readFileSync(url);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([size, size]);
    }
    expect(manifest.action?.default_icon).toEqual({ "16": "icon-16.png", "32": "icon-32.png" });
  });
});
