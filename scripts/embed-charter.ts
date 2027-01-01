// Embeds data/charter.json into the Worker and bundles a copy in the extension
// (living villages C1, ADR-0521): the season-sealed Charter the `/charter`
// route serves and the copy every release carries as its offline fallback.
//
//   node scripts/embed-charter.ts
//
// Writes:
//   server/src/charter-data.ts    (the Charter text, base64 so no build rules change)
//   extension/public/charter.json (the bundled copy, like extension/public/bustle-sites.txt)
//
// The server test pins the embedded text back to data/charter.json, and the
// extension's loader test reads the bundled copy.

import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "data/charter.json");
const text = readFileSync(source, "utf8");
const literal = JSON.stringify(text);

const module = `// Generated from data/charter.json by scripts/embed-charter.ts; do not edit by hand.
// The Worker serves the same season seal the bundled extension copy carries.

/** The Charter text exactly as data/charter.json holds it. */
export const CHARTER_TEXT = ${literal};
`;
writeFileSync(path.join(root, "server/src/charter-data.ts"), module);
copyFileSync(source, path.join(root, "extension/public/charter.json"));

console.log(
  `embedded ${text.length} bytes into server/src/charter-data.ts and extension/public/charter.json`,
);
