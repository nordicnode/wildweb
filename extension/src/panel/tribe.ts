import {
  BIOME_IDS,
  BIOMES,
  controllerOf,
  controlWeekStart,
  isUnderdog,
  standingOf,
  TRIBES,
} from "@wildweb/shared";
import { pixelArt, TRIBE_ART } from "../art";
import {
  bracketLabel,
  clanCooldownText,
  clanGoalClaimNotice,
  clanGoalLine,
  clanLeaveNotice,
  clanListLines,
  clanNameOptions,
  clanRoleLine,
  clanSummaryLine,
  clanTierRows,
  contributorLines,
  regionLines,
  rosterLines,
  warbandClaimNotice,
  warbandGoalLine,
  warbandRewardLine,
} from "../clans";
import { barSegments } from "../pixel-icons";
import { seasonArchiveLine, seasonLine, seasonStandingsLine, titlesLine } from "../seasons";
import {
  actionButton,
  api,
  type ClanPanelState,
  el,
  refreshMe,
  render,
  state,
  withBusy,
} from "./core";
export function emptyClanPanel(mode: ClanPanelState["mode"]): ClanPanelState {
  return {
    mode,
    name: clanNameOptions(`${state.me?.userId ?? "me"}:${Math.floor(Date.now() / 60000)}`)[0] ?? "",
    query: "",
    page: 1,
    list: null,
    rosterQuery: "",
    rosterPage: 1,
    roster: null,
    summary: null,
  };
}

export function openClanFound(): void {
  state.clanPanel = emptyClanPanel("found");
  state.message = null;
  render();
}

export function closeClanPanel(): void {
  state.clanPanel = null;
  render();
}

export function foundClan(name: string): void {
  void withBusy(async () => {
    const result = await api.createClan(name);
    if (state.me) {
      state.me = {
        ...state.me,
        clan: result.clan,
        clanCooldownUntil: result.cooldownUntil,
      };
    }
    state.clanPanel = null;
    state.notice = result.clan ? `Founded ${result.clan.name}!` : "Clan founded!";
    await refreshMe();
  });
}

export function openClanBrowse(): void {
  void withBusy(async () => {
    state.clanPanel = emptyClanPanel("browse");
    state.clanPanel.list = await api.getClans("", 1);
  });
}

export function searchClans(query: string, page: number): void {
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("browse");
    }
    state.clanPanel.mode = "browse";
    state.clanPanel.query = query;
    state.clanPanel.page = page;
    state.clanPanel.list = await api.getClans(query, page);
  });
}

export function joinClanById(clanId: string): void {
  void withBusy(async () => {
    const result = await api.joinClan(clanId);
    if (state.me) {
      state.me = {
        ...state.me,
        clan: result.clan,
        clanCooldownUntil: result.cooldownUntil,
      };
    }
    state.clanPanel = null;
    state.notice = result.clan ? `Joined ${result.clan.name}!` : "Joined the clan!";
    await refreshMe();
  });
}

export function leaveClan(): void {
  void withBusy(async () => {
    const result = await api.leaveClan();
    if (state.me) {
      state.me = { ...state.me, clan: null, clanCooldownUntil: result.cooldownUntil };
    }
    state.clanPanel = null;
    state.notice = clanLeaveNotice(result.disbanded);
    await refreshMe();
  });
}

export function openClanRoster(page = 1, query = ""): void {
  const clan = state.me?.clan;
  if (!clan) {
    return;
  }
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("roster");
    }
    state.clanPanel.mode = "roster";
    state.clanPanel.rosterPage = page;
    state.clanPanel.rosterQuery = query;
    state.clanPanel.roster = await api.getClanRoster(clan.id, page, query);
  });
}

export function openClanSummary(): void {
  const clan = state.me?.clan;
  if (!clan) {
    return;
  }
  void withBusy(async () => {
    if (!state.clanPanel) {
      state.clanPanel = emptyClanPanel("summary");
    }
    state.clanPanel.mode = "summary";
    state.clanPanel.summary = await api.getClan(clan.id);
  });
}

export function claimClanTier(tier: number): void {
  void withBusy(async () => {
    const result = await api.claimClanGoal(tier);
    state.notice = clanGoalClaimNotice(result);
    await refreshMe();
  });
}

export function claimWarbandGoal(): void {
  void withBusy(async () => {
    const result = await api.claimClanWarbandGoal();
    state.notice = warbandClaimNotice(result);
    await refreshMe();
  });
}

export function moveClanMemberWarband(playerId: string, warband: number): void {
  void withBusy(async () => {
    const result = await api.manageClanMember(playerId, { warband });
    state.notice = `Moved to warband ${result.warband}.`;
    const clan = state.me?.clan;
    if (clan && state.clanPanel) {
      state.clanPanel.roster = await api.getClanRoster(
        clan.id,
        state.clanPanel.rosterPage,
        state.clanPanel.rosterQuery,
      );
    }
  });
}

export function setClanMemberRank(playerId: string, rank: "officer" | "captain" | "member"): void {
  void withBusy(async () => {
    const result = await api.manageClanMember(playerId, { rank });
    state.notice = `Rank set to ${result.rank}.`;
    const clan = state.me?.clan;
    if (clan && state.clanPanel) {
      state.clanPanel.roster = await api.getClanRoster(
        clan.id,
        state.clanPanel.rosterPage,
        state.clanPanel.rosterQuery,
      );
    }
  });
}

export function renderClan(): HTMLElement | null {
  const profile = state.me?.profile;
  if (!profile) {
    return null;
  }
  const card = el("div", { className: "site-card", data: { clan: "" } });
  card.append(el("h2", { text: "Clan" }));
  const clan = state.me?.clan ?? null;
  const panel = state.clanPanel;
  if (clan) {
    card.append(el("p", { text: clan.name, data: { clanName: "" } }));
    card.append(el("p", { text: clanRoleLine(clan), data: { clanRole: "" } }));
    card.append(
      el("p", {
        text: `${bracketLabel(clan.bracket)} · weekly rate ${(clan.goal.rateBp / 10000).toFixed(1)} per active`,
        data: { clanBracket: "" },
      }),
    );
    card.append(el("p", { text: clanGoalLine(clan.goal), data: { clanGoal: "" } }));
    const tiers = el("ul", { className: "rest-list", data: { clanTiers: "" } });
    for (const row of clanTierRows(clan.goal)) {
      const item = el("li", {
        className: row.claimed ? "is-claimed" : row.claimable ? "is-complete" : "",
        data: { clanTier: String(row.tier) },
      });
      item.append(el("span", { text: row.text }));
      if (row.claimed) {
        item.append(el("span", { text: " · Claimed" }));
      } else if (row.claimable) {
        item.append(
          actionButton("Claim", { action: "clan-claim", tier: String(row.tier) }, () =>
            claimClanTier(row.tier),
          ),
        );
      }
      tiers.append(item);
    }
    card.append(tiers);
    card.append(el("h3", { text: "Your warband" }));
    const warband = el("ul", { className: "rest-list", data: { warbandGoal: "" } });
    const warbandRow = el("li", {
      className: clan.warbandGoal.claimed
        ? "is-claimed"
        : clan.warbandGoal.claimable
          ? "is-complete"
          : "",
      data: { warbandGoalRow: "" },
    });
    warbandRow.append(el("span", { text: warbandGoalLine(clan.warbandGoal) }));
    if (clan.warbandGoal.claimed) {
      warbandRow.append(el("span", { text: " · Claimed" }));
    } else if (clan.warbandGoal.claimable) {
      warbandRow.append(actionButton("Claim", { action: "warband-claim" }, claimWarbandGoal));
    }
    warband.append(warbandRow);
    warband.append(
      el("li", { text: warbandRewardLine(clan.warbandGoal), data: { warbandReward: "" } }),
    );
    card.append(warband);
    card.append(actionButton("Clan hall", { action: "clan-summary" }, openClanSummary));
    card.append(actionButton("Roster", { action: "clan-roster" }, () => openClanRoster(1, "")));
    card.append(actionButton("Leave clan", { action: "clan-leave" }, leaveClan));

    if (panel?.mode === "summary" && panel.summary) {
      const summary = panel.summary;
      const box = el("div", { data: { clanSummary: "" } });
      box.append(el("h3", { text: "Clan hall" }));
      box.append(el("p", { text: clanSummaryLine(summary) }));
      box.append(el("h4", { text: "Top contributors" }));
      const contributors = el("ul", { className: "rest-list", data: { clanContributors: "" } });
      for (const line of contributorLines(summary.topContributors)) {
        contributors.append(el("li", { text: line }));
      }
      box.append(contributors);
      box.append(el("h4", { text: "Named regions" }));
      const regions = el("ul", { className: "rest-list", data: { clanRegions: "" } });
      for (const line of regionLines(summary.namedRegions, summary.clan.name)) {
        regions.append(el("li", { text: line }));
      }
      box.append(regions);
      box.append(el("p", { text: "Clan views never show which sites a clanmate browses." }));
      box.append(actionButton("Close", { action: "clan-close" }, closeClanPanel));
      card.append(box);
    }

    if (panel?.mode === "roster") {
      const box = el("div", { data: { clanRoster: "" } });
      box.append(el("h3", { text: "Roster" }));
      if (panel.roster) {
        const roster = panel.roster;
        box.append(
          el("p", {
            text: `${roster.total} member${roster.total === 1 ? "" : "s"} · page ${roster.page}`,
          }),
        );
        const searchInput = document.createElement("input");
        searchInput.type = "text";
        searchInput.value = panel.rosterQuery;
        searchInput.placeholder = "Search display names";
        searchInput.dataset.clanRosterSearch = "";
        box.append(
          searchInput,
          actionButton("Search", { action: "clan-roster-search" }, () =>
            openClanRoster(1, searchInput.value.trim()),
          ),
        );
        const list = el("ul", { className: "rest-list", data: { clanRosterList: "" } });
        const lines = rosterLines(roster.members);
        roster.members.forEach((member, index) => {
          const item = el("li", { data: { clanMember: member.playerId } });
          item.append(el("span", { text: lines[index] ?? member.displayName }));
          const isLeader = clan.rank === "leader";
          const canMove = isLeader || clan.rank === "officer";
          if (canMove && member.rank !== "leader") {
            item.append(
              actionButton(
                `Move to warband ${member.warband + 1}`,
                {
                  action: "clan-move",
                  member: member.playerId,
                  warband: String(member.warband + 1),
                },
                () => moveClanMemberWarband(member.playerId, member.warband + 1),
              ),
            );
          }
          if (isLeader && member.rank !== "leader") {
            for (const rank of ["officer", "captain", "member"] as const) {
              if (member.rank === rank) {
                continue;
              }
              const label =
                rank === "officer" ? "Officer" : rank === "captain" ? "Captain" : "Member";
              item.append(
                actionButton(label, { action: "clan-rank", member: member.playerId, rank }, () =>
                  setClanMemberRank(member.playerId, rank),
                ),
              );
            }
          }
          list.append(item);
        });
        if (roster.members.length === 0) {
          list.append(el("li", { text: lines[0] ?? "No members match that search." }));
        }
        box.append(list);
        if (roster.page > 1) {
          box.append(
            actionButton("Previous page", { action: "clan-roster-prev" }, () =>
              openClanRoster(roster.page - 1, panel.rosterQuery),
            ),
          );
        }
        if (roster.page * roster.pageSize < roster.total) {
          box.append(
            actionButton("Next page", { action: "clan-roster-next" }, () =>
              openClanRoster(roster.page + 1, panel.rosterQuery),
            ),
          );
        }
      } else {
        box.append(el("p", { text: "Loading members..." }));
      }
      box.append(actionButton("Close", { action: "clan-close" }, closeClanPanel));
      card.append(box);
    }
    return card;
  }

  const cooldown = clanCooldownText(state.me?.clanCooldownUntil, Date.now());
  if (cooldown) {
    card.append(el("p", { text: cooldown, data: { clanCooldown: "" } }));
  }

  if (panel?.mode === "found") {
    card.append(el("p", { text: "Found a clan (free). Pick a curated name:" }));
    const select = document.createElement("select");
    select.dataset.clanNameSelect = "";
    const options = clanNameOptions(
      `${state.me?.userId ?? "me"}:${Math.floor(Date.now() / 60000)}`,
      12,
    );
    for (const name of options) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      if (name === panel.name) {
        option.selected = true;
      }
      select.append(option);
    }
    select.addEventListener("change", () => {
      if (state.clanPanel) {
        state.clanPanel.name = select.value;
      }
    });
    card.append(select);
    card.append(
      actionButton("Found clan", { action: "clan-found" }, () => foundClan(select.value)),
    );
    card.append(actionButton("Cancel", { action: "clan-close" }, closeClanPanel));
    return card;
  }

  if (panel?.mode === "browse") {
    card.append(el("p", { text: "Clans in your tribe:" }));
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.value = panel.query;
    searchInput.placeholder = "Search clan names";
    searchInput.dataset.clanSearch = "";
    card.append(
      searchInput,
      actionButton("Search", { action: "clan-search" }, () =>
        searchClans(searchInput.value.trim(), 1),
      ),
    );
    if (panel.list) {
      const listData = panel.list;
      card.append(
        el("p", {
          text: `${listData.total} clan${listData.total === 1 ? "" : "s"} · page ${listData.page}`,
        }),
      );
      const lines = clanListLines(listData.clans);
      const list = el("ul", { className: "rest-list", data: { clanList: "" } });
      listData.clans.forEach((entry, index) => {
        const item = el("li", { data: { clan: entry.id } });
        item.append(el("span", { text: lines[index] ?? entry.name }));
        item.append(
          actionButton("Join", { action: "clan-join", clan: entry.id }, () =>
            joinClanById(entry.id),
          ),
        );
        list.append(item);
      });
      if (listData.clans.length === 0) {
        list.append(el("li", { text: lines[0] ?? "No clans yet." }));
      }
      card.append(list);
      if (listData.page > 1) {
        card.append(
          actionButton("Previous page", { action: "clan-browse-prev" }, () =>
            searchClans(panel.query, listData.page - 1),
          ),
        );
      }
      if (listData.page * listData.pageSize < listData.total) {
        card.append(
          actionButton("Next page", { action: "clan-browse-next" }, () =>
            searchClans(panel.query, listData.page + 1),
          ),
        );
      }
    } else {
      card.append(el("p", { text: "Loading clans..." }));
    }
    card.append(actionButton("Cancel", { action: "clan-close" }, closeClanPanel));
    return card;
  }

  card.append(
    el("p", {
      text: "Clans are groups inside your tribe: warbands, a weekly goal and a shared name on the map. Clan views never show where anyone browses.",
    }),
  );
  card.append(actionButton("Found a clan", { action: "clan-found-open" }, openClanFound));
  card.append(actionButton("Browse clans", { action: "clan-browse-open" }, openClanBrowse));
  return card;
}

/** When the next weekly count lands, on the player's own clock. */
function nextCountText(now: number): string {
  const weekStart = Date.parse(`${controlWeekStart(now)}T00:00:00Z`);
  const next = Number.isFinite(weekStart) ? weekStart + 7 * 86_400_000 : now + 7 * 86_400_000;
  const when = new Date(next).toLocaleString(undefined, { weekday: "long", hour: "numeric" });
  return `The map is counted again ${when}.`;
}

function shareBar(shareBp: number, label: string): HTMLElement {
  const bar = el("div", { className: "pixel-bar" });
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", label);
  bar.setAttribute("aria-valuetext", `${Math.round(shareBp / 100)}%`);
  const lit = barSegments(shareBp, 10_000);
  for (let i = 0; i < 10; i++) bar.append(el("span", { className: i < lit ? "seg on" : "seg" }));
  return bar;
}

/** Your tribe, this week's standing and who holds each biome (ADR-0160). */
export function renderTribeControl(): HTMLElement {
  const tribe = state.me?.profile?.tribeId ?? null;
  const control = state.control;
  const card = el("div", { className: "site-card tribe-card", data: { tribeControl: "card" } });
  const head = el("h2", { className: "with-art" });
  if (tribe) head.append(pixelArt(TRIBE_ART[tribe], "tribe"));
  head.append(tribe ? TRIBES[tribe].name : "No tribe yet");
  card.append(head);
  if (!control) {
    card.append(
      el("p", {
        text: "Fetching this week's map. Every den your tribe guards counts toward holding its biome.",
        data: { empty: "control" },
      }),
    );
    return card;
  }
  const now = Date.now();
  const mine = tribe ? standingOf(control, tribe) : null;
  const underdog = isUnderdog(control, tribe);
  card.append(
    el("p", {
      text: "Guard dens to win biomes for your tribe. Holding a biome gives +10% catch chance there and home advantage in its dens.",
      className: "tend-note",
    }),
  );
  card.append(el("h3", { text: "This week's standing" }));
  const standings = [...control.tribes].sort((a, b) => b.shareBp - a.shareBp);
  if (standings.length === 0 || control.total === 0) {
    card.append(
      el("p", {
        text: "No dens are held yet this week. Guard one and your tribe takes the lead.",
        data: { empty: "standing" },
      }),
    );
  } else {
    const list = el("ul", { className: "standing-list", data: { standings: "" } });
    standings.forEach((row, index) => {
      const item = el("li", {
        className: `standing-row${row.tribe === tribe ? " is-mine" : ""}`,
        data: { standing: row.tribe },
      });
      item.append(el("span", { text: `${index + 1}`, className: "standing-rank" }));
      item.append(pixelArt(TRIBE_ART[row.tribe], "tribe"));
      const body = el("div", { className: "standing-body" });
      const name = el("p", { text: TRIBES[row.tribe].name });
      if (row.underdog)
        name.append(el("span", { text: "underdog", className: "status-chip is-underdog" }));
      body.append(name, shareBar(row.shareBp, `${TRIBES[row.tribe].name} share of held dens`));
      item.append(
        body,
        el("span", { text: `${Math.round(row.shareBp / 100)}%`, className: "standing-share" }),
      );
      list.append(item);
    });
    card.append(list);
  }
  if (mine && tribe) {
    card.append(
      el("p", {
        text: underdog
          ? "Your tribe is the underdog: you get +1 max energy until it holds a quarter of the dens."
          : `Your tribe holds ${Math.round(mine.shareBp / 100)}% of the guarded dens this week.`,
        className: underdog ? "notice" : "tend-note",
        data: { underdog: String(underdog) },
      }),
    );
  }
  card.append(el("h3", { text: "Who holds each biome" }));
  const grid = el("ul", { className: "biome-control", data: { biomeControl: "" } });
  for (const biome of BIOME_IDS) {
    const holder = controllerOf(control, biome);
    const home = holder !== null && holder === tribe;
    const item = el("li", {
      className: `biome-cell${home ? " is-home" : ""}${holder ? "" : " is-open"}`,
      data: { biome, holder: holder ?? "none" },
    });
    item.append(el("span", { text: BIOMES[biome].name, className: "biome-name" }));
    if (holder) {
      item.append(pixelArt(TRIBE_ART[holder], "tribe"));
      item.append(
        el("span", {
          text: home ? "Yours · home advantage" : TRIBES[holder].name,
          className: "biome-holder",
        }),
      );
    } else {
      item.append(el("span", { text: "Up for grabs", className: "biome-holder" }));
    }
    grid.append(item);
  }
  card.append(grid);
  card.append(
    el("p", {
      text: nextCountText(now),
      className: "tend-note",
      data: { controlWeek: control.weekStart },
    }),
  );
  return card;
}

/** The Tribe tab: standing and biome control, then your clan. */
export function renderTribeTab(section: HTMLElement): void {
  const season = renderSeason();
  if (season) section.append(season);
  section.append(renderTribeControl());
  const clan = renderClan();
  if (clan) section.append(clan);
}

/** The season (ADR-0161): clock and your Renown, the season's standing, past titles. */
export function renderSeason(): HTMLElement | null {
  const season = state.season;
  const profile = state.me?.profile ?? null;
  const titles = state.me?.titles ?? [];
  if (!season) return null;
  const now = Date.now();
  const card = el("div", {
    className: "site-card season-card",
    data: { season: String(season.number) },
  });
  card.append(el("h2", { text: `Season ${season.number}` }));
  const line = seasonLine(season, now, profile);
  if (line)
    card.append(
      el("p", { text: line, className: "season-clock", data: { seasonClock: season.phase } }),
    );
  card.append(
    el("p", {
      text: `Earn Renown by guarding, scouting and catching (up to ${season.renownDailyCap} a day). Every hour each tribe banks season points for its share of the ground held — most points when the season ends wins.`,
      className: "tend-note",
    }),
  );
  card.append(el("h3", { text: "Season standing" }));
  const tribe = profile?.tribeId ?? null;
  const rows = [...season.tribes].sort((a, b) => b.score - a.score);
  // season_state lists every tribe even before the first hour banks
  // (ADR-0587), so the empty state is all-zero points, not an empty list.
  if (rows.every((row) => row.score <= 0)) {
    card.append(
      el("p", {
        text: "No season points banked yet. Guard a den — your tribe banks points every hour for the ground it holds.",
        data: { empty: "season" },
      }),
    );
  } else {
    const list = el("ul", { className: "standing-list", data: { season: "standings" } });
    // The standings sentence repeats the rows below it, so it is the
    // list's aria-label for screen readers, not a visible line.
    const standings = seasonStandingsLine(season);
    if (standings) list.setAttribute("aria-label", standings);
    rows.forEach((row, index) => {
      const item = el("li", {
        className: `standing-row${row.tribe === tribe ? " is-mine" : ""}`,
        data: { seasonTribe: row.tribe },
      });
      item.append(el("span", { text: `${index + 1}`, className: "standing-rank" }));
      item.append(pixelArt(TRIBE_ART[row.tribe], "tribe"));
      const body = el("div", { className: "standing-body" });
      body.append(el("p", { text: TRIBES[row.tribe].name }));
      body.append(shareBar(row.shareBp, `${TRIBES[row.tribe].name} season share`));
      item.append(
        body,
        el("span", {
          text: `${row.score} pts · ${Math.round(row.shareBp / 100)}%`,
          className: "standing-share",
        }),
      );
      list.append(item);
    });
    card.append(list);
  }
  const top = season.top[0];
  if (top) {
    card.append(
      el("p", { text: `Most Renown: ${top.name} (${top.renown}).`, className: "tend-note" }),
    );
  }
  const archive = seasonArchiveLine(season);
  if (archive)
    card.append(el("p", { text: archive, className: "tend-note", data: { season: "archive" } }));
  if (titles.length > 0) {
    const plates = el("div", {
      className: "title-plates",
      data: { titles: String(titles.length) },
    });
    plates.setAttribute("aria-label", titlesLine(titles));
    for (const title of titles)
      plates.append(el("span", { text: title, className: "title-plate" }));
    card.append(plates);
  }
  return card;
}
