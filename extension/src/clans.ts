import {
  CLAN_SIZE_BRACKETS,
  type ClanGoalView,
  type ClanRank,
  type ClanWarbandGoalView,
  clanNameChoices,
  clanRankLabel,
  formatKoRemaining,
  materialName,
  speciesName,
} from "@wildweb/shared";
import type {
  BlightClanCredit,
  ClanGoalClaimResponse,
  ClanListEntry,
  ClanRosterMember,
  ClanSummaryForMe,
  ClanSummaryResponse,
  ClanTopContributor,
  ClanWarbandClaimResponse,
} from "./api";

// Text-only clan helpers (ADR-0119), DOM-free for tests. No clan view ever
// names a site or browsing data: only curated names, display names, ranks,
// warbands and aggregate scores.

export function clanNameOptions(seed: string, count = 8): string[] {
  return clanNameChoices(seed, count);
}

export function bracketLabel(bracket: string): string {
  return CLAN_SIZE_BRACKETS.find((b) => b.id === bracket)?.label ?? bracket;
}

export function clanRoleLine(
  clan: Pick<ClanSummaryForMe, "rank" | "warband" | "memberCount" | "activeMembers">,
): string {
  const members = `${clan.memberCount} member${clan.memberCount === 1 ? "" : "s"}`;
  const active = `${clan.activeMembers} active`;
  return `${clanRankLabel(clan.rank)} · Warband ${clan.warband} · ${members} (${active})`;
}

export function clanGoalLine(goal: ClanGoalView): string {
  return `Weekly goal: ${goal.title} · ${goal.progress} / ${goal.target}`;
}

export interface ClanTierRow {
  tier: number;
  text: string;
  claimed: boolean;
  claimable: boolean;
}

function rewardText(shells: number, eggSpecies: string | null, material = ""): string {
  const egg = eggSpecies ? ` + ${speciesName(eggSpecies)} egg` : "";
  return `${shells} Shells${material}${egg}`;
}

function materialText(count: number, materialId: string | null | undefined): string {
  if (!materialId || count <= 0) {
    return "";
  }
  return ` + ${count} ${materialName(materialId)}`;
}

export function clanTierRows(goal: ClanGoalView): ClanTierRow[] {
  return goal.tiers.map((tier) => ({
    tier: tier.tier,
    text: `Tier ${tier.tier}: ${Math.min(goal.progress, tier.threshold)} / ${tier.threshold} · ${rewardText(tier.shells, tier.eggSpecies, materialText(tier.material, tier.materialId))}`,
    claimed: tier.claimed,
    claimable: tier.claimable,
  }));
}

/** The warband goal line (ADR-0180): a small weekly target for your squad. */
export function warbandGoalLine(goal: ClanWarbandGoalView): string {
  return `Warband ${goal.warband} goal: ${goal.title} · ${Math.min(goal.progress, goal.target)} / ${goal.target}`;
}

/** The reward line for the warband goal. */
export function warbandRewardLine(goal: ClanWarbandGoalView): string {
  return `Reward for each member: ${rewardText(goal.shells, null, materialText(goal.material, goal.materialId))}`;
}

export function warbandClaimNotice(result: ClanWarbandClaimResponse): string {
  const prefix = result.outcome === "already_claimed" ? "Already claimed" : "Warband reward";
  const material = materialText(result.reward.materialCount, result.reward.material);
  return `${prefix}: +${result.reward.shells} Shells${material}. Shells: ${result.shells}.`;
}

export function clanSummaryLine(clan: ClanSummaryResponse): string {
  const rank = `#${clan.clan.rankInBracket} in ${bracketLabel(clan.clan.bracket)}`;
  return `${clan.clan.name} · ${clan.clan.memberCount} members (${clan.clan.activeMembers} active) · ${rank} · ${(clan.clan.rateBp / 10000).toFixed(1)} per active`;
}

export function contributorLines(contributors: readonly ClanTopContributor[]): string[] {
  if (contributors.length === 0) {
    return ["No contributions yet this week."];
  }
  return contributors.map(
    (c, i) =>
      `${i + 1}. ${c.displayName}${c.isMe ? " (you)" : ""} · ${clanRankLabel(c.rank)} · Warband ${c.warband} · ${c.weekPoints} pts`,
  );
}

export function regionLines(
  regions: readonly { name: string; week: number }[],
  clanName: string,
): string[] {
  if (regions.length === 0) {
    return ["No regions named yet."];
  }
  return regions.map((r) => `${r.name} · named by ${clanName} · week ${r.week}`);
}

export function rosterLines(members: readonly ClanRosterMember[]): string[] {
  if (members.length === 0) {
    return ["No members match that search."];
  }
  return members.map(
    (m) =>
      `${m.displayName} · ${clanRankLabel(m.rank)} · Warband ${m.warband} · ${m.weekPoints} pts · ${m.active ? "active" : "away"}`,
  );
}

export function clanListLines(clans: readonly ClanListEntry[]): string[] {
  if (clans.length === 0) {
    return ["No clans in your tribe match that search yet."];
  }
  return clans.map(
    (c) =>
      `${c.name} · ${c.memberCount} members (${c.activeMembers} active) · ${bracketLabel(c.bracket)} #${c.rank} · goal ${c.goal.progress}/${c.goal.target}`,
  );
}

export function clanCooldownText(until: string | null | undefined, nowMs: number): string | null {
  if (!until) {
    return null;
  }
  const ms = Date.parse(until) - nowMs;
  if (!Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  return `You can join another clan in ${formatKoRemaining(ms)}.`;
}

export function clanGoalClaimNotice(result: ClanGoalClaimResponse): string {
  const egg = result.reward.eggSpecies ? ` and a ${speciesName(result.reward.eggSpecies)} egg` : "";
  const material = materialText(result.reward.materialCount, result.reward.material);
  const prefix = result.outcome === "already_claimed" ? "Already claimed" : "Clan reward";
  return `${prefix}: +${result.reward.shells} Shells${material}${egg}. Shells: ${result.shells}.`;
}

export function clanLeaveNotice(disbanded: boolean): string {
  return disbanded
    ? "You left the clan. It had no other members, so it disbanded."
    : "You left the clan. You can join another in 24 hours.";
}

export function blightClanCreditLines(credit: readonly BlightClanCredit[]): string[] {
  return credit.map(
    (c) =>
      `#${c.rank} ${c.clanName} · ${c.damage} damage · ${c.contributors} striker${c.contributors === 1 ? "" : "s"} · ${bracketLabel(c.bracket)} #${c.bracketRank}`,
  );
}

export function namedRegionLine(
  region: { name: string; clanName: string } | null | undefined,
): string | null {
  if (!region) {
    return null;
  }
  return `Named ${region.name} by ${region.clanName}.`;
}

export function rankOptions(): Array<{ value: ClanRank; label: string }> {
  return (["officer", "captain", "member"] as ClanRank[]).map((rank) => ({
    value: rank,
    label: clanRankLabel(rank),
  }));
}
