import { decodeSiteTable, lookupSite, siteTableHash } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { serverSiteTable } from "../src/site-table";
import { SITE_TABLE_BASE64 } from "../src/site-table-data";

// SHA-256 of data/site-table.bin (212,908 bytes); a server test has no node:fs
// types, so the decoded base64 is pinned by length and digest instead.
const TABLE_SHA256 = "8ee2dd71635f0894fc0032e6eb48e5bc2bee9a3712ac71ada60b85e9d4489b76";

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("embedded Worker site table (ADR-0130, ADR-0135)", () => {
  it("decodes to exactly the checked-in data/site-table.bin bytes", async () => {
    const embedded = Uint8Array.from(atob(SITE_TABLE_BASE64), (c) => c.charCodeAt(0));
    expect(embedded.length).toBe(212_908);
    expect(hex(await crypto.subtle.digest("SHA-256", embedded))).toBe(TABLE_SHA256);
    const table = serverSiteTable();
    expect(table?.count).toBe(78_926);
    expect(table?.buildDate).toBe(20261231);
    expect(table?.format).toBe(1);
    expect(table?.sources).toBeGreaterThan(0);
  });

  it("answers lookups consistently with the shared hash and decoder", () => {
    const embedded = serverSiteTable();
    const decoded = decodeSiteTable(
      Uint8Array.from(atob(SITE_TABLE_BASE64), (c) => c.charCodeAt(0)),
    );
    for (const domain of [
      "github.com",
      "youtube.com",
      "quiet-heron-birding-forum.org",
      "nytimes.com",
      "wikipedia.org",
    ]) {
      expect(lookupSite(domain, embedded), domain).toEqual(lookupSite(domain, decoded));
      expect(Number.isInteger(siteTableHash(domain))).toBe(true);
    }
    expect(serverSiteTable()).toBe(embedded);
  });
});
