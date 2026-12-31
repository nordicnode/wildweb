import suffixJson from "../../data/public-suffix.json";

// Registrable domains from a compact copy of the Public Suffix List (ADR-0043).
// `data/public-suffix.json` holds the ICANN section (see
// scripts/build-public-suffix.ts for what is kept and why). The same code runs on
// the device (classifier, den identity) and in the Worker (validating the domain
// a player action sends), so both always agree on what one "site" is.

const RAW_RULES: Readonly<Record<string, string>> = (
  suffixJson as { rules: Record<string, string> }
).rules;

let ruleSet: Set<string> | null = null;

/** Full rules ("co.uk", "*.ck", "!www.ck"), built once on first use. */
function rules(): Set<string> {
  if (ruleSet) {
    return ruleSet;
  }
  const set = new Set<string>();
  for (const [tld, prefixes] of Object.entries(RAW_RULES)) {
    for (const prefix of prefixes.split(",")) {
      if (prefix.length === 0) {
        continue;
      }
      set.add(prefix.startsWith("!") ? `!${prefix.slice(1)}.${tld}` : `${prefix}.${tld}`);
    }
  }
  ruleSet = set;
  return set;
}

/**
 * The public suffix of a lowercase hostname, by the PSL algorithm: the longest
 * matching rule wins, exceptions beat wildcards, and an unlisted TLD is a suffix
 * on its own (the default `*` rule).
 */
export function publicSuffix(hostname: string): string {
  const labels = hostname.split(".");
  const set = rules();
  for (let i = 0; i < labels.length; i++) {
    const candidate = labels.slice(i).join(".");
    if (set.has(`!${candidate}`)) {
      return labels.slice(i + 1).join(".");
    }
    if (set.has(candidate)) {
      return candidate;
    }
    const parent = labels.slice(i + 1).join(".");
    if (parent.length > 0 && i + 1 < labels.length && set.has(`*.${parent}`)) {
      return candidate;
    }
  }
  return labels[labels.length - 1] ?? hostname;
}

/**
 * The registrable domain ("eTLD+1") of a lowercase hostname, or null when the
 * hostname is itself a public suffix (co.uk) or has a single label.
 */
export function registrableDomainOf(hostname: string): string | null {
  const labels = hostname.split(".");
  if (labels.length < 2) {
    return null;
  }
  const suffix = publicSuffix(hostname);
  const suffixLabels = suffix.split(".").length;
  if (labels.length <= suffixLabels) {
    return null;
  }
  return labels.slice(labels.length - suffixLabels - 1).join(".");
}

const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * True when `domain` is, character for character, a syntactically valid
 * registrable domain: lowercase LDH labels of 1-63 chars, at most 253 chars, an
 * alphabetic (or punycode) TLD, and exactly its own eTLD+1 (no subdomain, not a
 * bare public suffix). This is what the Worker accepts in a wild-site action.
 */
export function isRegistrableDomain(domain: unknown): domain is string {
  if (typeof domain !== "string" || domain.length < 3 || domain.length > 253) {
    return false;
  }
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL_RE.test(label))) {
    return false;
  }
  if (!TLD_RE.test(labels[labels.length - 1] as string)) {
    return false;
  }
  return registrableDomainOf(domain) === domain;
}
