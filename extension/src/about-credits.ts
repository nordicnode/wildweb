// About-panel credits (plain text, source and licence links) and the
// privacy-policy line. Pure DOM so the wording and links are unit-testable
// without the panel shell. The five sources Mikey asked to credit:
// Cloudflare Radar, UT1 blacklists, Wikidata, IMO meteor data and NOAA
// SWPC. Each source name links to the source itself (the addresses the
// repo already credits in its data notes), and each licence name links to
// the canonical Creative Commons page beside the source it belongs to.
// IMO links to imo.net and NOAA SWPC to its public planetary K-index page
// (the data the game reads, fetched server-side only).

export interface CreditLink {
  text: string;
  href: string;
  /** Stable hook for tests: data-credit-link="<slug>". */
  slug: string;
}

type CreditPart = string | CreditLink;

export interface CreditLine {
  /** Existing About hook, kept so older checks keep finding the paragraph. */
  hook: "trafficCredits" | "eventCredits" | "siteCredits";
  parts: readonly CreditPart[];
}

const cc = (slug: string, text: string): CreditLink => ({
  text,
  href:
    slug === "cc0"
      ? "https://creativecommons.org/publicdomain/zero/1.0/"
      : `https://creativecommons.org/licenses/${slug}/4.0/`,
  slug,
});
const CC_BY_NC = cc("by-nc", "CC BY-NC 4.0");
const CC_BY_SA = cc("by-sa", "CC BY-SA 4.0");
const CC0 = cc("cc0", "CC0");

const RADAR: CreditLink = {
  text: "Cloudflare Radar",
  href: "https://radar.cloudflare.com/about",
  slug: "radar",
};
const UT1: CreditLink = {
  text: "UT1 blacklists",
  href: "https://dsi.ut-capitole.fr/blacklists/",
  slug: "ut1",
};
const WIKIDATA: CreditLink = {
  text: "Wikidata",
  href: "https://www.wikidata.org/",
  slug: "wikidata",
};

export const ABOUT_CREDIT_LINES: readonly CreditLine[] = [
  {
    hook: "trafficCredits",
    parts: [
      "Region bustle uses public traffic data: Tranco (",
      CC_BY_SA,
      "), Wikimedia pageviews (",
      CC0,
      "), and optionally ",
      RADAR,
      " (",
      CC_BY_NC,
      "). Your own browsing is never part of it.",
    ],
  },
  {
    hook: "eventCredits",
    parts: [
      "World events use the sky calendar and listed festival dates, meteor shower peaks credited to Source: IMO – ",
      { text: "imo.net", href: "https://www.imo.net/", slug: "imo" },
      ", and NOAA SWPC planetary K-index data (public domain; not endorsed by NOAA) from ",
      {
        text: "NOAA SWPC",
        href: "https://www.swpc.noaa.gov/products/planetary-k-index",
        slug: "noaa",
      },
      ".",
    ],
  },
  {
    hook: "siteCredits",
    parts: [
      "Site categories: ",
      RADAR,
      " (",
      CC_BY_NC,
      "), ",
      UT1,
      " by Université Toulouse Capitole (",
      CC_BY_SA,
      "), ",
      WIKIDATA,
      " (",
      CC0,
      "), ranks from the Tranco list (",
      CC_BY_SA,
      "). Each source keeps its own licence — the Radar parts are non-commercial only.",
    ],
  },
];

function creditParagraph(line: CreditLine): HTMLElement {
  const p = document.createElement("p");
  p.dataset[line.hook] = "";
  for (const part of line.parts) {
    if (typeof part === "string") {
      p.append(document.createTextNode(part));
    } else {
      const link = document.createElement("a");
      link.href = part.href;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = part.text;
      link.dataset.creditLink = part.slug;
      p.append(link);
    }
  }
  return p;
}

/** The credits block for the About panel: a heading and one paragraph per source group. */
export function renderAboutCredits(): HTMLElement {
  const block = document.createElement("div");
  block.dataset.credits = "";
  const heading = document.createElement("h3");
  heading.textContent = "Credits";
  block.append(heading);
  for (const line of ABOUT_CREDIT_LINES) {
    block.append(creditParagraph(line));
  }
  return block;
}

/**
 * Support address (ADR-0602, task #69). Mikey decided on 2027-01-01 not to
 * publish a personal address, so this stays empty until a dedicated support
 * address exists; the listing/policy drafts carry the placeholder wording
 * below instead of an invented or personal address.
 */
export const SUPPORT_EMAIL = "";
export const SUPPORT_CONTACT_PLACEHOLDER = "a support address Mikey reads";

/**
 * The About contact line: plain words, one mailto link showing the address.
 * While no address is published (SUPPORT_EMAIL empty) the line is hidden, so
 * players never see placeholder wording.
 */
export function renderSupportContact(): HTMLElement {
  const p = document.createElement("p");
  p.dataset.supportContact = "";
  if (!SUPPORT_EMAIL) {
    p.hidden = true;
    return p;
  }
  p.append(document.createTextNode("Contact / report a problem: "));
  const link = document.createElement("a");
  link.href = `mailto:${SUPPORT_EMAIL}`;
  link.textContent = SUPPORT_EMAIL;
  p.append(link);
  p.append(document.createTextNode("."));
  return p;
}

/**
 * The privacy-policy line: a link only once a policy URL is set, otherwise
 * the plain "published before the public launch" note (no dead link).
 */
export function renderPrivacyPolicy(url: string): HTMLElement {
  if (!url) {
    const note = document.createElement("p");
    note.textContent = "Privacy policy: published before the public launch.";
    note.dataset.privacyLink = "pending";
    return note;
  }
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Privacy policy";
  link.dataset.privacyLink = "";
  return link;
}
