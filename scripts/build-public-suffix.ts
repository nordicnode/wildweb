// Writes data/public-suffix.json (ADR-0043): a compact copy of the ICANN section of
// the Public Suffix List (https://publicsuffix.org/list/public_suffix_list.dat,
// MPL-2.0), used by shared/src/public-suffix.ts to find a hostname's registrable
// domain on the device and in the Worker.
//
//   node scripts/build-public-suffix.ts [path/to/public_suffix_list.dat]
//
// Without a path it downloads the list. What is kept, and why:
// - Every ICANN rule with two labels (co.uk, com.au, ...), and every wildcard
//   (*.ck) and exception (!www.ck) rule.
// - ICANN rules with three or more labels, except Japan's ~1,700 city rules
//   (aisai.aichi.jp): leaving a suffix out only ever MERGES sites into one den
//   (foo.aisai.aichi.jp counts as aisai.aichi.jp), never splits them, so it can
//   not be used to farm. It just keeps the bundle small.
// - One-label rules (TLDs) are not needed: the list's default rule already
//   treats any unlisted last label as a public suffix.
// - The PRIVATE section (github.io, blogspot.com, vercel.app, ...) is left out on
//   purpose. Many of those hosts answer DNS for any subdomain, so splitting them
//   into one den per subdomain would let anyone invent endless "real" sites.
//   They stay one den per platform.
// Unicode rules are stored in punycode, as URL hostnames are.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { domainToASCII, fileURLToPath } from "node:url";

const SOURCE = "https://publicsuffix.org/list/public_suffix_list.dat";

async function loadList(file: string | undefined): Promise<string> {
  if (file) {
    return readFileSync(file, "utf8");
  }
  const response = await fetch(SOURCE);
  if (!response.ok) {
    throw new Error(`download failed: ${response.status}`);
  }
  return response.text();
}

export function compactRules(list: string): Record<string, string> {
  const byTld = new Map<string, string[]>();
  for (const raw of list.split("\n")) {
    if (raw.includes("===END ICANN DOMAINS===")) {
      break;
    }
    const line = raw.trim().split(/\s/)[0] ?? "";
    if (line.length === 0 || line.startsWith("//")) {
      continue;
    }
    const exception = line.startsWith("!");
    const body = exception ? line.slice(1) : line;
    const labels = body.split(".").map((label) => (label === "*" ? "*" : domainToASCII(label)));
    if (labels.some((label) => label.length === 0)) {
      continue;
    }
    const special = exception || labels.includes("*");
    if (labels.length < 2) {
      continue;
    }
    const tld = labels[labels.length - 1] as string;
    if (!special && labels.length >= 3 && tld === "jp") {
      continue;
    }
    const prefix = `${exception ? "!" : ""}${labels.slice(0, -1).join(".")}`;
    const list = byTld.get(tld) ?? [];
    list.push(prefix);
    byTld.set(tld, list);
  }
  const out: Record<string, string> = {};
  for (const tld of [...byTld.keys()].sort()) {
    out[tld] = [...new Set(byTld.get(tld))].sort().join(",");
  }
  return out;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const list = await loadList(process.argv[2]);
  const rules = compactRules(list);
  const target = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../data/public-suffix.json",
  );
  const json = {
    source: SOURCE,
    license: "MPL-2.0",
    note: "ICANN section, compacted by scripts/build-public-suffix.ts (ADR-0043). Keys are TLDs; values are comma-separated rule prefixes ('co' means co.<tld>, '*' a wildcard, '!x' an exception).",
    rules,
  };
  writeFileSync(target, `${JSON.stringify(json, null, 1)}\n`);
  const count = Object.values(rules).reduce((sum, value) => sum + value.split(",").length, 0);
  console.log(`wrote ${target}: ${count} rules under ${Object.keys(rules).length} TLDs`);
}
