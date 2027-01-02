import { materialName, QUEST, speciesName } from "@wildweb/shared";
import type { QuestClaimResult, QuestStreakView, QuestsResponse, QuestView } from "./api";

// Quest view model for the side panel (ADR-0101). Pure and DOM-free so the
// rendering decisions (what text to show, which buttons appear) are unit-tested.

export interface QuestRewardLike {
  shells: number;
  energy: number;
  xp: number;
  /** Training points for the partner (weekly quests, ADR-0141). */
  tp?: number;
  egg?: boolean;
  eggSpecies?: string | null;
  /** Material paid on claim (ADR-0255). */
  material?: { id: string; count: number } | null;
  /**
   * Scroll reward (ADR-0705): "type"/"any" on the quest listing, the paid
   * scroll id on a claim, null when none.
   */
  scroll?: string | null;
  /** 20 when every candidate scroll was already owned (ADR-0705). */
  scrollShells?: number;
}

/** "+20 Shells, +1 energy, +40 XP" (plus TP and the egg on quests that give one). */
export function questRewardLine(reward: QuestRewardLike): string {
  const parts = [`+${reward.shells} Shells`];
  if (reward.energy > 0) {
    parts.push(`+${reward.energy} energy`);
  }
  parts.push(`+${reward.xp} XP`);
  if ((reward.tp ?? 0) > 0) {
    parts.push(`+${reward.tp} training point${reward.tp === 1 ? "" : "s"}`);
  }
  if (reward.egg === true || reward.eggSpecies != null) {
    parts.push(reward.eggSpecies ? `+1 ${speciesName(reward.eggSpecies)} egg` : "+1 egg");
  }
  if (reward.material && reward.material.count > 0) {
    parts.push(`+${reward.material.count} ${materialName(reward.material.id)}`);
  }
  if (reward.scroll === "type") {
    parts.push("+1 technique scroll for your partner's types");
  } else if (reward.scroll) {
    parts.push("+1 technique scroll");
  } else if ((reward.scrollShells ?? 0) > 0) {
    parts.push(`+${reward.scrollShells} Shells instead of a scroll`);
  }
  return parts.join(", ");
}

/** "n / goal". */
export function questProgressText(quest: Pick<QuestView, "progress" | "goal">): string {
  return `${quest.progress} / ${quest.goal}`;
}

export function canClaimQuest(quest: Pick<QuestView, "complete" | "claimed">): boolean {
  return quest.complete && !quest.claimed;
}

/** A Reroll button on unclaimed daily slots while today's reroll is unused. */
export function canRerollQuest(
  quest: Pick<QuestView, "period" | "claimed">,
  listing: Pick<QuestsResponse, "rerollAvailable">,
): boolean {
  return quest.period === "daily" && !quest.claimed && listing.rerollAvailable;
}

/** Plain-text streak line: "Streak: 3 days · best 5 · today done". */
export function questStreakLine(streak: QuestStreakView): string {
  const days = `${streak.current} day${streak.current === 1 ? "" : "s"}`;
  const parts = [`Streak: ${days}`];
  if (streak.best > streak.current) {
    parts.push(`best ${streak.best}`);
  }
  parts.push(streak.doneToday ? "today done" : `bonus in ${streak.toBonus} days`);
  return parts.join(" · ");
}

export interface QuestRow {
  id: string;
  period: "daily" | "weekly";
  slot: number;
  title: string;
  progress: number;
  goal: number;
  progressText: string;
  rewardText: string;
  /** "Claimed" or "Complete" when there is something to say, else null. */
  statusText: string | null;
  canClaim: boolean;
  canReroll: boolean;
  rerolled: boolean;
  claimed: boolean;
  complete: boolean;
}

export interface QuestSectionModel {
  shellsText: string;
  streakText: string;
  daily: QuestRow[];
  weekly: QuestRow[];
}

export function questRow(
  quest: QuestView,
  listing: Pick<QuestsResponse, "rerollAvailable">,
): QuestRow {
  return {
    id: quest.id,
    period: quest.period,
    slot: quest.slot,
    title: quest.title,
    progress: quest.progress,
    goal: quest.goal,
    progressText: questProgressText(quest),
    rewardText: questRewardLine(quest.reward),
    statusText: quest.claimed ? "Claimed" : quest.complete ? "Ready to claim" : null,
    canClaim: canClaimQuest(quest),
    canReroll: canRerollQuest(quest, listing),
    rerolled: quest.rerolled,
    claimed: quest.claimed,
    complete: quest.complete,
  };
}

export function questSectionModel(listing: QuestsResponse): QuestSectionModel {
  return {
    shellsText: `Shells: ${listing.shells}`,
    streakText: questStreakLine(listing.streak),
    daily: listing.daily.map((quest) => questRow(quest, listing)),
    weekly: listing.weekly.map((quest) => questRow(quest, listing)),
  };
}

/** Notice after a claim: the reward, and the streak bonus when one was paid. */
export function questClaimNotice(result: QuestClaimResult): string {
  if (result.alreadyClaimed) {
    return "That quest was already claimed.";
  }
  const parts = [`You claimed ${questRewardLine(result.reward)}.`];
  if (result.bonus) {
    const bonus = [`+${result.bonus.shells} Shells`, `+${QUEST.streakBonus.xp} XP`];
    if (result.bonus.eggSpecies) {
      bonus.push(`+1 ${speciesName(result.bonus.eggSpecies)} egg`);
    }
    parts.push(`${result.bonus.days}-day streak! ${bonus.join(", ")}.`);
  }
  return parts.join(" ");
}
