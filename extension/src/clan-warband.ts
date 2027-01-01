// The warband goal block on the clan card (ADR-0180): plain text with the
// existing rest-list classes, no CSS or art. Pure DOM like activity-card.ts.
import type { ClanWarbandGoalView } from "@wildweb/shared";
import { warbandGoalLine, warbandRewardLine } from "./clans";

export interface WarbandGoalDeps {
  goal: ClanWarbandGoalView | null | undefined;
  onClaim: () => void;
}

export function warbandGoalBlock(deps: WarbandGoalDeps): HTMLElement | null {
  const goal = deps.goal;
  if (!goal) {
    return null;
  }
  const box = document.createElement("div");
  box.dataset.clanWarband = "";
  const line = document.createElement("p");
  line.textContent = warbandGoalLine(goal);
  line.dataset.clanWarbandLine = "";
  box.append(line);
  const reward = document.createElement("p");
  reward.textContent = warbandRewardLine(goal);
  reward.dataset.clanWarbandReward = "";
  box.append(reward);
  if (goal.claimed) {
    const claimed = document.createElement("p");
    claimed.textContent = "Warband goal reward claimed this week.";
    claimed.dataset.clanWarbandClaimed = "";
    box.append(claimed);
    return box;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = goal.claimable ? "Claim warband reward" : "Warband goal in progress";
  button.dataset.clanWarbandClaim = "";
  button.disabled = !goal.claimable;
  button.addEventListener("click", () => deps.onClaim());
  box.append(button);
  return box;
}
