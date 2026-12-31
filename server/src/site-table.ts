import { decodeSiteTable, type SiteTable } from "@wildweb/shared";
import { SITE_TABLE_BASE64 } from "./site-table-data";

// Embedded weekly site category table for the Worker (ADR-0130, ADR-0135).
// The base64 module is generated from data/site-table.bin so the Worker bundle
// needs no binary import rules or wrangler changes; a test checks the decoded
// bytes equal the checked-in table. Decoding validates the header only and
// lookups decode one block, so the table costs a few milliseconds once per
// isolate. A missing or corrupt table disables only the table lookup: the
// Worker falls back to the hint and the name rules, never failing actions.

let cached: SiteTable | null | undefined;

export function serverSiteTable(): SiteTable | null {
  if (cached !== undefined) {
    return cached;
  }
  try {
    const binary = atob(SITE_TABLE_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    cached = decodeSiteTable(bytes);
  } catch {
    cached = null;
  }
  return cached;
}
