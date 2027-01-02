import { GIFT } from "@wildweb/shared";

// Gifting copy (ADR-0575), DOM-free for tests. Plain words, glossary terms.

export function giftCount(value: number, held: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(GIFT.maxCount, held, Math.floor(value)));
}

export function giftNotice(name: string, materialName: string, count: number): string {
  return `Gift sent: ${count} ${materialName} to ${name}. You can gift again tomorrow.`;
}

export const GIFT_HINT = `Send materials to a clanmate: one gift a day, up to ${GIFT.maxCount} at once.`;
