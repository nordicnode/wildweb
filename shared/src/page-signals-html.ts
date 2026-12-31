import type { PageSignals } from "./page-classify";

// Reads PageSignals from raw HTML with regexes, for offline use only: the NB
// training crawl (scripts/train-page-nb.ts) and the eval script on saved fixtures
// (scripts/eval-page-classify.ts). On the device the content script reads the
// live DOM instead (extension/src/page-signals.ts); both follow the same caps so
// training and play see the same kind of input (ADR-0131).

const MARKER_CAP = 50;

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function clean(s: string, max: number): string {
  return decodeEntities(s).replace(/\s+/g, " ").trim().slice(0, max);
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function count(html: string, re: RegExp): number {
  let n = 0;
  for (const _ of html.matchAll(re)) if (++n >= MARKER_CAP) break;
  return n;
}

/** Collects schema.org @type values from JSON-LD text (nested @graph included). */
export function schemaTypesFromJsonLd(blocks: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (node: unknown, depth: number) => {
    if (depth > 6 || out.length >= 30 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node.slice(0, 30)) walk(x, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    const t = rec["@type"];
    for (const x of Array.isArray(t) ? t : [t]) if (typeof x === "string") out.push(x);
    for (const [k, val] of Object.entries(rec)) if (k !== "@context") walk(val, depth + 1);
  };
  for (const block of blocks.slice(0, 5)) {
    try {
      walk(JSON.parse(block.slice(0, 20000)), 0);
    } catch {
      for (const m of block.slice(0, 20000).matchAll(/"@type"\s*:\s*"([^"]+)"/g))
        out.push(m[1] ?? "");
    }
  }
  return [...new Set(out)].slice(0, 30);
}

export function signalsFromHtml(html: string): PageSignals {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metas = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], "property") ?? attr(m[0], "name") ?? "").toLowerCase();
    const content = attr(m[0], "content");
    if (key && content !== null && !metas.has(key)) metas.set(key, content);
  }
  const ld: string[] = [];
  for (const m of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    ld.push(m[1] ?? "");
    if (ld.length >= 5) break;
  }
  const htmlTag = html.match(/<html\b[^>]*>/i);
  return {
    title: clean(titleMatch?.[1] ?? metas.get("og:title") ?? "", 200),
    description: clean(metas.get("description") ?? metas.get("og:description") ?? "", 300),
    ogType: clean(metas.get("og:type") ?? "", 40).toLowerCase(),
    ogSiteName: clean(metas.get("og:site_name") ?? "", 80),
    schemaTypes: schemaTypesFromJsonLd(ld),
    hasFeed: /<link\b[^>]*type\s*=\s*["']?application\/(?:rss|atom)\+xml/i.test(html),
    videoCount: count(html, /<video[\s>]/gi),
    codeCount: count(html, /<(?:pre|code)[\s>]/gi),
    priceCount: count(html, /itemprop\s*=\s*["']?price\b|\sclass\s*=\s*["'][^"']*price/gi),
    cartCount: count(
      html,
      /add[\s_-]?to[\s_-]?(?:cart|basket|bag)|\s(?:class|id)\s*=\s*["'][^"']*\bcart\b/gi,
    ),
    commentCount: count(html, /\sclass\s*=\s*["'][^"']*(?:comment|reply|upvote)/gi),
    lang: (htmlTag ? (attr(htmlTag[0], "lang") ?? "") : "").toLowerCase().slice(0, 12),
  };
}
