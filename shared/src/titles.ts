import { TRADER_TITLES } from "./trader";
import { EVENT_PACKAGES } from "./world/packages";

// Titles and milestones (ADR-0260): one ledger of things a trainer has done
// across the whole game — creature levels, taking dens, picking a tribe, bond
// and finished seasons — that pays a free cosmetic title. The Trader's titles
// (ADR-0151) stay the paid ones; both live in `profile.title`, so an earned
// title costs nothing and a bought one still works. Bond and season facts read
// 0 until those systems land (their titles stay unearned and show their hint).

export type TitleCategory = "levels" | "den" | "tribe" | "bond" | "season";

/** Everything a title can be earned from, as plain numbers (booleans read 0 or 1). */
export interface TitleFacts {
  /** Highest level any of the trainer's creatures reached. */
  topLevel: number;
  /** Dens the trainer has taken from another tribe. */
  densTaken: number;
  /** 1 once the trainer has picked a tribe, else 0. */
  tribePicked: number;
  /** Highest bond level with any creature (0 until the bond system lands). */
  topBond: number;
  /** Seasons the trainer finished (0 until seasons land). */
  seasonsFinished: number;
}

export const EMPTY_TITLE_FACTS: Readonly<TitleFacts> = {
  topLevel: 0,
  densTaken: 0,
  tribePicked: 0,
  topBond: 0,
  seasonsFinished: 0,
};

export interface TitleDef {
  /** Stable slug, stored in the ledger and equipped as `profile.title`. */
  id: string;
  /** Plain-words name shown after the trainer name. */
  name: string;
  category: TitleCategory;
  /** Which fact earns it. */
  fact: keyof TitleFacts;
  /** How much of that fact earns it. */
  goal: number;
  /** One short line on how to earn it. */
  hint: string;
}

export const TITLES: readonly TitleDef[] = [
  {
    id: "first-steps",
    name: "First Steps",
    category: "levels",
    fact: "topLevel",
    goal: 5,
    hint: "Raise a creature to level 5.",
  },
  {
    id: "rising-star",
    name: "Rising Star",
    category: "levels",
    fact: "topLevel",
    goal: 10,
    hint: "Raise a creature to level 10.",
  },
  {
    id: "champion",
    name: "Champion",
    category: "levels",
    fact: "topLevel",
    goal: 20,
    hint: "Raise a creature to level 20.",
  },
  {
    id: "den-claimer",
    name: "Den Claimer",
    category: "den",
    fact: "densTaken",
    goal: 1,
    hint: "Take your first den.",
  },
  {
    id: "den-holder",
    name: "Den Holder",
    category: "den",
    fact: "densTaken",
    goal: 5,
    hint: "Take five dens.",
  },
  {
    id: "tribe-member",
    name: "Tribe Member",
    category: "tribe",
    fact: "tribePicked",
    goal: 1,
    hint: "Choose a tribe.",
  },
  {
    id: "bonded",
    name: "Bonded",
    category: "bond",
    fact: "topBond",
    goal: 3,
    hint: "Grow a bond with a creature to level 3.",
  },
  {
    id: "season-regular",
    name: "Season Regular",
    category: "season",
    fact: "seasonsFinished",
    goal: 1,
    hint: "Finish a season.",
  },
];

export interface TitleView {
  id: string;
  name: string;
  category: TitleCategory;
  hint: string;
  /** How far along the trainer is, capped at the goal. */
  progress: number;
  goal: number;
  earned: boolean;
  /** When the ledger recorded it, or null. */
  earnedAt: string | null;
}

/**
 * The whole ledger as views. A title is earned when the facts say so or the
 * stored ledger already has it (so a recorded title never goes away).
 */
export function titleViews(
  facts: TitleFacts,
  earnedAt: Readonly<Record<string, string>> = {},
): TitleView[] {
  return TITLES.map((def) => {
    const have = Math.max(0, Math.floor(facts[def.fact] ?? 0));
    const progress = Math.min(have, def.goal);
    const recorded = earnedAt[def.id] ?? null;
    return {
      id: def.id,
      name: def.name,
      category: def.category,
      hint: def.hint,
      progress,
      goal: def.goal,
      earned: recorded !== null || progress >= def.goal,
      earnedAt: recorded,
    };
  });
}

/** The unearned title closest to done (ties keep the list order). */
export function nextTitle(views: readonly TitleView[]): TitleView | null {
  let best: TitleView | null = null;
  let bestShare = -1;
  for (const view of views) {
    if (view.earned || view.goal <= 0) {
      continue;
    }
    const share = view.progress / view.goal;
    if (share > bestShare) {
      best = view;
      bestShare = share;
    }
  }
  return best;
}

/** Plain-words summary of the ledger: "2 of 8 titles earned · Next: Rising Star (7 of 10)." */
export function titleLedgerLine(views: readonly TitleView[]): string {
  const earned = views.filter((v) => v.earned).length;
  if (views.length === 0) {
    return "No titles yet.";
  }
  if (earned === views.length) {
    return `All ${views.length} titles earned.`;
  }
  const next = nextTitle(views);
  const base = `${earned} of ${views.length} titles earned.`;
  return next
    ? `${base} Next: ${next.name} — ${next.hint} (${next.progress} of ${next.goal})`
    : base;
}

/** Titles already earned, as ids. */
export function earnedTitleIds(views: readonly TitleView[]): string[] {
  return views.filter((v) => v.earned).map((v) => v.id);
}

/** Ids the facts say are earned but the ledger has not recorded yet. */
export function newlyEarnedTitleIds(
  views: readonly TitleView[],
  recorded: readonly string[],
): string[] {
  const have = new Set(recorded);
  return views.filter((v) => v.earned && v.earnedAt === null && !have.has(v.id)).map((v) => v.id);
}

/** Event titles (ADR-0190) are priced at the Trader like the other paid titles. */
const EVENT_TITLES: readonly { slug: string; name: string }[] = EVENT_PACKAGES.flatMap((pkg) =>
  pkg.cosmetic ? [{ slug: pkg.cosmetic.id, name: pkg.cosmetic.title }] : [],
);

/** The Trader's paid title slugs (ADR-0151, ADR-0190), for the equip list. */
export const PAID_TITLE_SLUGS: readonly string[] = [
  ...TRADER_TITLES.map((t) => t.slug),
  ...EVENT_TITLES.map((t) => t.slug),
];

/**
 * Whether a title slug may be equipped: null clears the title, an earned
 * ledger id is free, and a Trader slug needs the purchase (`owned`).
 */
export function canEquipTitle(
  slug: string | null,
  earnedIds: readonly string[],
  ownedSlugs: readonly string[],
): boolean {
  if (slug === null) {
    return true;
  }
  if (earnedIds.includes(slug)) {
    return true;
  }
  return PAID_TITLE_SLUGS.includes(slug) && ownedSlugs.includes(slug);
}

/** Plain-words label for an equipped slug ("Rising Star"), or null when none. */
export function titleNameFor(slug: string | null | undefined): string | null {
  if (!slug) {
    return null;
  }
  const earned = TITLES.find((t) => t.id === slug);
  if (earned) {
    return earned.name;
  }
  const paid = TRADER_TITLES.find((t) => t.slug === slug);
  if (paid) {
    return paid.name;
  }
  const event = EVENT_TITLES.find((t) => t.slug === slug);
  return event ? event.name : null;
}
