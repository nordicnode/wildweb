// Preset coordination pings on the clan card (ADR-0182): "Hold", "Help" and
// "Strike" at one of the player's own dens or a named landmark. No free text,
// no CSS or art; pure DOM with the existing button/select classes.
import { CLAN_PINGS, type ClanPingKind } from "@wildweb/shared";
import type { PingTargetOption } from "./clan-network";

export interface ClanPingDeps {
  targets: readonly PingTargetOption[];
  onPing: (kind: ClanPingKind, target: PingTargetOption) => void;
}

export function clanPingBlock(deps: ClanPingDeps): HTMLElement | null {
  if (deps.targets.length === 0) {
    return null;
  }
  const box = document.createElement("div");
  box.dataset.clanPing = "";
  const heading = document.createElement("p");
  heading.textContent = "Call out (preset only, no chat)";
  box.append(heading);
  const select = document.createElement("select");
  select.dataset.clanPingTarget = "";
  deps.targets.forEach((target, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = target.text;
    select.append(option);
  });
  box.append(select);
  const row = document.createElement("div");
  for (const ping of CLAN_PINGS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = ping.label;
    button.dataset.clanPingKind = ping.kind;
    button.addEventListener("click", () => {
      const target = deps.targets[Number(select.value)];
      if (target) {
        deps.onPing(ping.kind, target);
      }
    });
    row.append(button);
  }
  box.append(row);
  return box;
}
