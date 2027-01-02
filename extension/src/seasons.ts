import { SEASON_RULES, type SeasonState, TRIBES } from "@wildweb/shared";

/** "11d 12h", "3h 20m", "40m". */
export function formatSpan(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes - days * 60 * 24) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

// Seasons v1 in plain words (ADR-0161): the season line in the panel, the
// closing countdown, the archive and the title plates from past seasons.

/** "Season 1 · 18 days left · final 72 hours" plus the player's standing. */
export function seasonLine(
  state: SeasonState | null,
  nowMs: number,
  profile: { renown?: number; prestige?: number } | null,
): string | null {
  if (!state) {
    return null;
  }
  const endsAt = Date.parse(state.endsAt);
  const remaining = Number.isFinite(endsAt) ? Math.max(0, endsAt - nowMs) : 0;
  const parts: string[] = [`Season ${state.number}`];
  if (state.phase === "upcoming") {
    const startsAt = Date.parse(state.startsAt);
    const waiting = Number.isFinite(startsAt) ? Math.max(0, startsAt - nowMs) : 0;
    parts.push(`starts in ${formatSpan(waiting)}`);
  } else if (state.phase === "land-rush") {
    parts.push("land rush: dens reset, everyone starts equal");
  } else if (state.phase === "final-72h") {
    parts.push(`final 72 hours, ${formatSpan(remaining)} left`);
  } else {
    parts.push(`${formatSpan(remaining)} left`);
  }
  if (profile) {
    const renown = profile.renown ?? 0;
    parts.push(`Renown ${renown}`);
    if ((profile.prestige ?? 0) > 0) {
      parts.push(`${profile.prestige} prestige star${profile.prestige === 1 ? "" : "s"}`);
    }
  }
  return parts.join(" · ");
}

/** Who leads the season's territory and Renown, in one line. */
export function seasonStandingsLine(state: SeasonState | null): string | null {
  if (!state) {
    return null;
  }
  const parts: string[] = [];
  // Standings are banked season points (ADR-0587); before the first hour
  // banks every tribe sits at 0 and there is no leader to name.
  const ranked = state.tribes.filter((t) => t.score > 0);
  if (ranked.length > 0) {
    const [leader, ...rest] = ranked;
    if (leader) {
      parts.push(`${TRIBES[leader.tribe].name} lead the season with ${leader.score} season points`);
    }
    if (rest.length > 0) {
      parts.push(`then ${rest.map((t) => `${TRIBES[t.tribe].name} ${t.score}`).join(", ")}`);
    }
  }
  if (state.top.length > 0) {
    const top = state.top[0];
    if (top) {
      parts.push(`most Renown: ${top.name} (${top.renown})`);
    }
  }
  return parts.length > 0 ? `${parts.join(" · ")}.` : null;
}

/** The last archived season in one line, or null. */
export function seasonArchiveLine(state: SeasonState | null): string | null {
  const last = state?.archive[0];
  if (!last) {
    return null;
  }
  const winner = last.winnerTribe ? TRIBES[last.winnerTribe].name : "nobody";
  return `Last season (${last.number}): ${winner} won the season. Rewards: a title plate for every explorer, a prestige star for the victors and the top ${SEASON_RULES.championTop}.`;
}

/** Title plates from past seasons; empty string when none. */
export function titlesLine(titles: readonly string[] | undefined): string {
  if (!titles || titles.length === 0) {
    return "";
  }
  return `Titles: ${titles.join(" · ")}`;
}
