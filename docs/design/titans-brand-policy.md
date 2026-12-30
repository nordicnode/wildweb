# Wildweb "Titans": brand, store and terms risks for world bosses on big sites

*Research note, 30 Dec 2026. This is not legal advice. Before launch, have a trademark lawyer (US + UK/EU) look at the final names, art and store listing.*

## Safe rules checklist

1. **Use the domain name as plain text, never as a brand.** For example, write "amazon.com" in the normal UI font. No logos, favicons, brand colours, typefaces, mascots or look-alike icons.
2. **Bosses and bases get fictional names and original art.** For example, "The Hoard-Wyrm of amazon.com", not "Amazon Boss". Mention the real site only as the location label.
3. **Keep every real brand out of the extension's name, icon, store title, promo tiles and Hub branding.** Real domains can appear in listing text and screenshots only to describe what the extension does.
4. **Add a standing disclaimer** in the store listing, the Hub and the panel footer: "Wildweb is not affiliated with, endorsed or sponsored by any website shown. Site names identify locations only."
5. **Don't portray any site badly.** Bosses represent the place, not the company. No "evil Amazon", no disparaging lore, no fake claims about the business, and nothing that resembles a security warning, browser warning or the site's own UI.
6. **Don't reward activity on the site.** Count presence or time on a domain, with daily caps. Never count clicks, page loads, searches, video views or posts. Never prompt the player to act on the site.
7. **Keep tab data minimal and disclosed.** Map the tab URL to a domain on the device and throw the rest away. Send only the domain or zone ID, and only when the player takes part in a live boss or base. Never send full URLs, titles or history. Say all of this clearly in the listing, the in-app UI and the privacy policy, and get explicit opt-in on Firefox.
8. **Never touch the pages.** No content scripts, no host permissions, no scraping, no use of the sites' APIs. If that ever changes, the store-policy and terms analysis changes with it.
9. **Respond fast to complaints.** Publish a contact address. Be able to rename or remove any site's boss, server-side, within 24 hours.
10. **No parody marks and no merch.** Don't put altered logos on sellable items (cosmetics, skins, NFTs, physical goods). Parody does not protect you when the mark is used as your own brand.

## 1. Trademark

**US: nominative fair use.** Under *New Kids on the Block* (9th Cir. 1992), you may use someone else's mark to refer to *them* if three things hold. (1) The thing can't be readily identified without the mark. (2) You use only as much of the mark as you need. (3) Nothing suggests sponsorship or endorsement. The current Ninth Circuit jury instruction spells out the second point. If the mark is a word, the use is reasonable when it carries no "distinctive color, logo, abbreviation, or graphic" of the owner's. It also says a profit motive doesn't by itself make the use unfair. Writing "youtube.com" in plain text as a zone label fits this closely. Adding the YouTube play-button logo or brand red does not.

**Expressive works (games).** In *E.S.S. v. Rock Star* (9th Cir. 2008), GTA: San Andreas won with its "Pig Pen" strip club, which was modelled on the real Play Pen. The court applied *Rogers v. Grimaldi*: a mark used inside an artistic work is protected unless it has zero artistic relevance or *explicitly misleads* about source. GTA also renamed real places and brands and carried a disclaimer that its locations are fictional. *AM General v. Activision* (S.D.N.Y. 2020) protected realistic Humvees in Call of Duty on the same reasoning. The limit is *Jack Daniel's v. VIP* (US Supreme Court, 2023). *Rogers* does not apply when you use a mark "as a trademark", meaning as the source identifier for your own product. Three justices also openly questioned *Rogers* itself. Takeaway: brand names inside the game world are defensible. Brand names in Wildweb's own name, icon or merch are not.

**Dilution.** Famous marks (all ten sites qualify) can sue for blurring or *tarnishment* even when nobody is confused (15 U.S.C. §1125(c)). The statute excludes nominative fair use and commentary, but only "other than as a designation of source for the person's own goods". So a hostile or seedy portrayal is the main extra risk.

**UK/EU.** The UK Trade Marks Act 1994 s.11(2)(c) and EU Regulation 2017/1001 Art. 14(1)(c) allow use of a mark "for the purpose of identifying or referring to goods or services as those of the proprietor". That use must follow "honest practices in industrial or commercial matters". The CJEU read this strictly in *Audi* (C-334/22, 2024). Reproducing a logo shape was not "necessary" and suggested authorisation. *Inditex/ZARA* (C-361/22) also turned on necessity and honest practice. The EU/UK has no broad *Rogers*-style shield for games, so plain-text domains and fictional naming matter even more there.

**What the brands say themselves.** Google's Brand Resource Center allows "Google in plain text" in an informational context. It forbids implying endorsement, putting its name in your product name, imitating its logo or visual identity, and using brand elements on merchandise. Its logo needs a partnership. Expect similar rules from the others.

## 2. Store policies

- **Chrome Web Store:** "Don't pretend to be someone else, and don't represent that your product is authorized by, endorsed by, or produced by another company". It also bans mimicking browser or OS warnings and infringing trademarks, and says visibility "may be impacted" on suspected infringement. Under Limited Use, browsing activity may be used only "to the extent required for a user-facing feature described prominently" in the listing *and* the UI. Data use must be limited to the disclosed single purpose, with no sale and no ad use.
- **Edge Add-ons:** 1.1.2 says you "must not claim to represent a company... if you don't have permission". 2.2 requires content to be original or licensed, and says a disclaimer should be added if it isn't. 1.5.1 allows browsing activity "only if required by and only for use in a prominently disclosed, user-facing feature". The quality section bans extensions that manipulate a platform's features or "artificially inflat[e] engagement metrics". That's another reason to reward presence, not clicks.
- **Firefox AMO:** "No Surprises" means the listing must say what the add-on does and what it transmits. Browsing activity may be transmitted "only as part of the add-on's primary function". Personal data (which includes browsing activity) needs explicit opt-in, through Firefox's built-in consent or an unmissable consent page. Content must comply with US law. Mozilla reviewers don't rule on third-party trademarks; those go to Mozilla legal as complaints.

None of the three stores has a rule against "gamifying" other sites. The risks are impersonation and implied endorsement in the *listing*, misleading or unexpected behaviour, and browsing-data handling. A side panel that never alters pages avoids the "changes how sites look" concerns entirely.

## 3. The sites' own terms

The terms we checked target *access to and collection from the service*. Meta ToS 3.2.3 says: "You may not access or collect data from our Products using automated means (without our prior permission)". Reddit's User Agreement §7 bans collecting data "by any means (automated or otherwise)... scraping the Services without Reddit's prior written consent is prohibited". Google's ToS forbids removing or altering *its* branding on its content.

Reading the tab URL through the browser's `tabs` permission makes no request to the site, reads none of its content and changes nothing on its pages. Chrome's docs confirm the permission only exposes `url`, `pendingUrl`, `title` and `favIconUrl`. So I could find no terms clause that this design would breach. That's my analysis, not a ruling, and terms bind users rather than third-party apps.

**Watch items:**
- Don't show the site's favicon. It's their logo, and the `tabs` permission makes it easy to grab.
- Never fetch the site's pages or APIs, for example for boss flavour text.
- Avoid incentives that could look like orchestrated traffic to the site.

## 4. Precedents

- **PMOG / The Nethernet** (GameLayers, 2007–2009): a Firefox toolbar and sidebar game. It awarded points per top-level domain visited and let players leave mines, crates and missions on any URL, including real brands' homepages. Jonathan Zittrain warned it would trigger "outrage from webmasters, who want to know that the site you see is the site they intend for you to see". PMOG overlaid pages; Wildweb doesn't, which removes that objection. I found no record of brand litigation against PMOG.
- **Wplace** (2025): a pixel canvas over a world map with millions of users. Players filled it with logos and fan art. It drew coverage of possible rights issues but runs on user-generated content, which is a different risk profile from operator-placed bosses.
- **GTA's** renamed parody cities and businesses, plus its disclaimer, are the clearest model for "recognisable but fictional".
- I found no sourced case of a store removing an extension just for naming real sites inside its own UI.

**Gaps:** I didn't verify Amazon's, Apple's, Netflix's or Walmart's terms (the fetch was blocked or not attempted). I didn't check Webkinz or Google easter eggs; they don't involve third-party brands, so they add little.

## Sources
- New Kids on the Block v. News America, 971 F.2d 302: https://law.justia.com/cases/federal/appellate-courts/F2/971/302/72076
- 9th Cir. jury instruction 15.26: https://cdn.ca9.uscourts.gov/datastore/jury-instructions/civil/15-26-defenses-nominative-fair-use.pdf
- E.S.S. v. Rock Star, 547 F.3d 1095: https://www.courtlistener.com/opinion/1226414/ess-entertainment-2000-inc-v-rock-star-videos-inc/
- Jack Daniel's v. VIP (summary): https://www.wsgr.com/en/insights/dog-toys-whiskey-and-the-first-amendment-the-us-supreme-court-decides-jack-daniels-v-vip-products.html
- 15 U.S.C. §1125: https://www.law.cornell.edu/uscode/text/15/1125
- UK TMA 1994 s.11: https://www.legislation.gov.uk/ukpga/1994/26/section/11
- EU IP Helpdesk on ZARA/Audi: https://intellectual-property-helpdesk.ec.europa.eu/news-events/news/cjeu-rules-trade-mark-referential-use-exception-zara-and-audi-cases-2024-02-09_en
- Google brand guidance: https://about.google/brand-resource-center/guidance/
- CWS Impersonation & IP: https://developer.chrome.com/docs/webstore/program-policies/impersonation-and-intellectual-property
- CWS Limited Use: https://developer.chrome.com/docs/webstore/program-policies/limited-use
- Chrome tabs API: https://developer.chrome.com/docs/extensions/reference/api/tabs
- Edge developer policies: https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies
- Firefox Add-on Policies: https://extensionworkshop.com/documentation/publish/add-on-policies/
- Meta automated data collection: https://developers.facebook.com/documentation/development/terms-and-policies/automated-data-collection
- Reddit User Agreement: https://redditinc.com/policies/user-agreement
- PMOG (MIT Technology Review, 2008): https://www.technologyreview.com/2008/04/22/220909/all-the-internets-a-game
- Wplace (The Verge, 2025): https://www.theverge.com/news/757364/wplace-pixel-art-website-r-place-inspired
