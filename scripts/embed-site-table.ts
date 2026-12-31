// Embeds data/site-table.bin into server/src/site-table-data.ts as base64 so the
// Worker bundle needs no binary import rules or wrangler changes (ADR-0135).
// Run after the weekly site table snapshot changes:
//   node --import ./scripts/art/ts-hooks.mjs scripts/embed-site-table.ts
// The server test pins the decoded bytes to the checked-in table (length + SHA-256).

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bytes = readFileSync(path.join(root, "data/site-table.bin"));
const b64 = bytes.toString("base64");
const out = `// Generated from data/site-table.bin by scripts/embed-site-table.ts; do not edit by hand.\n// The Worker uses the same table version as the bundled extension snapshot (ADR-0130, ADR-0135).\n\nexport const SITE_TABLE_BASE64 =\n  "${b64}";\n`;
writeFileSync(path.join(root, "server/src/site-table-data.ts"), out);
console.log(
  `embedded ${bytes.length} bytes (${b64.length} base64 chars) into server/src/site-table-data.ts`,
);
