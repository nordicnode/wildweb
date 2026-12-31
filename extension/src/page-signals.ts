import type { PageSignals } from "@wildweb/shared";

// Page-signal extractor for site sorting v2 (ADR-0131). Not wired up yet (S3).
//
// `readPageSignals` is written to run as an injected content-script function
// (`chrome.scripting.executeScript({ func: readPageSignals })`) after the player
// opts in to the optional host permission. So it is fully self-contained: no
// imports, no closures, no helpers outside its body. It only reads the DOM: it
// never sends, stores or posts anything, and a test checks its source for any
// network or messaging API. DOM work is capped: at most 5 JSON-LD blocks of 20 KB,
// marker counts stop at 50, texts are trimmed. The result goes back to the
// background as the return value of executeScript, is scored on the device and
// then discarded.
//
// Without the permission, `titleOnlySignals(tab.title)` uses the title the
// existing `tabs` permission already gives (visits.ts reads it today).

/** The slice of `Document` the extractor uses (so tests can pass a fake). */
export type SignalDoc = {
  title: string;
  documentElement: { getAttribute(name: string): string | null } | null;
  querySelectorAll(selector: string): ArrayLike<{
    getAttribute(name: string): string | null;
    textContent: string | null;
  }>;
};

export function readPageSignals(doc: SignalDoc = document): PageSignals {
  const CAP = 50;
  const txt = (s: string | null | undefined, max: number) =>
    (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const all = (sel: string) => doc.querySelectorAll(sel);
  const n = (sel: string) => Math.min(all(sel).length, CAP);
  const meta: Record<string, string> = {};
  const metas = all("meta");
  for (let i = 0; i < metas.length && i < 200; i++) {
    const el = metas[i];
    if (!el) continue;
    const key = (el.getAttribute("property") ?? el.getAttribute("name") ?? "").toLowerCase();
    const content = el.getAttribute("content");
    if (key && content !== null && !(key in meta)) meta[key] = content;
  }
  const types: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || types.length >= 30 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const x of node.slice(0, 30)) walk(x, depth + 1);
      return;
    }
    const rec = node as Record<string, unknown>;
    const t = rec["@type"];
    for (const x of Array.isArray(t) ? t : [t]) if (typeof x === "string") types.push(x);
    for (const k in rec) if (k !== "@context") walk(rec[k], depth + 1);
  };
  const ld = all('script[type="application/ld+json"]');
  for (let i = 0; i < ld.length && i < 5; i++) {
    try {
      walk(JSON.parse((ld[i]?.textContent ?? "").slice(0, 20000)), 0);
    } catch {
      // A broken JSON-LD block is skipped, as browsers do.
    }
  }
  return {
    title: txt(doc.title || meta["og:title"], 200),
    description: txt(meta.description ?? meta["og:description"], 300),
    ogType: txt(meta["og:type"], 40).toLowerCase(),
    ogSiteName: txt(meta["og:site_name"], 80),
    schemaTypes: [...new Set(types)].slice(0, 30),
    hasFeed: n('link[type="application/rss+xml"],link[type="application/atom+xml"]') > 0,
    videoCount: n("video"),
    codeCount: n("pre,code"),
    priceCount: n('[itemprop="price"],[class*="price"]'),
    cartCount: n('[class~="cart"],[id*="cart"],[class*="add-to-cart"]'),
    commentCount: n('[class*="comment"],[class*="reply"],[class*="upvote"]'),
    lang: txt(doc.documentElement?.getAttribute("lang"), 12).toLowerCase(),
  };
}

/** The title-only path: what the `tabs` permission already gives, nothing more. */
export function titleOnlySignals(title: string | undefined): PageSignals {
  return { title: (title ?? "").replace(/\s+/g, " ").trim().slice(0, 200) };
}

/**
 * Permissions the "Sharper sorting" opt-in will ask for at runtime (S3). They are
 * optional in the manifest, so installing or updating never prompts for them.
 */
export const SHARPER_SORTING_PERMISSIONS = {
  permissions: ["scripting"],
  origins: ["<all_urls>"],
} as const;
