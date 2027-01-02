// Gifting (ADR-0575): one material gift a day to a clanmate, small enough
// to be a kindness and not an alt-farming channel. Both accounts must be
// established (clans.md phase 2: 1/day, 3-day account age).

export const GIFT = {
  /** Gifts a sender may send per UTC day. */
  dailyCap: 1,
  /** Most units of one material in a single gift. */
  maxCount: 5,
  /** Sender and recipient accounts must both be at least this old. */
  minAccountAgeDays: 3,
  /** Most units of one material a bag holds; gifts past it are refused. */
  materialCap: 1000,
} as const;
