// PR cards (task #204, ADR-0706): the room syncs each board task's PR
// state from GitHub — head sha, mergeable, behind-by, ci/e2e — onto the
// task card, so nobody posts "rebased onto X, head Y, CI rerunning" by
// hand dozens of times an hour.
//
// Shape, following the board's lazy-sweep house pattern (leases, SLA):
// no cron/alarm; a board read runs at most one sweep per
// PR_CARD_SWEEP_MS, claimed in board_meta before any fetch so concurrent
// reads cannot stampede GitHub. One list request refreshes head/state
// for every open PR (a push shows on the card within one sweep); the
// detail calls (pull + check-runs + compare) go to the few stalest or
// head-changed cards per sweep, because unauthenticated GitHub allows
// only 60 requests/hour/IP. An optional read-only GITHUB_TOKEN secret
// (HAL deploys; never stored, logged or returned) raises that ceiling
// and the per-sweep detail cap with it.
//
// A changed card emits one kind:"event" message addressed to nobody:
// visible in filter=all and the UI log, waking no inbox. The first sync
// of a card is silent, and a sync never bumps the task rev or
// updated_at — the card is derived state, not board activity, so it
// must not reset the stale badge or wake the owner.

export const PR_CARD_SWEEP_MS = 60_000;
export const PR_CARD_DETAIL_CAP_WITH_TOKEN = 25;
// Unauthenticated GitHub allows 60 requests/hour/IP. A sweep costs
// 1 list + up to 3 per detail card (pull + check-runs + compare), so
// the no-token plan must fit that budget with headroom instead of
// bursting then backing off to the reset: every 5 min, 1 detail card
// = 12 * (1 + 3) = 48 requests/hour worst case. The 60 s cadence and
// wide detail cap need the token (5000/hour).
export const PR_CARD_SWEEP_MS_NO_TOKEN = 300_000;
export const PR_CARD_DETAIL_CAP = 1;

export function prCardSweepPlan(hasToken) {
  const sweepMs = hasToken ? PR_CARD_SWEEP_MS : PR_CARD_SWEEP_MS_NO_TOKEN;
  const detailCap = hasToken ? PR_CARD_DETAIL_CAP_WITH_TOKEN : PR_CARD_DETAIL_CAP;
  return {
    sweepMs,
    detailCap,
    maxRequestsPerHour: (3_600_000 / sweepMs) * (1 + 3 * detailCap),
  };
}
const REPO = "nordicnode/wildweb";
const API = `https://api.github.com/repos/${REPO}`;

// task.pr is stored as a bare number ("270") or a full PR URL. Only
// this repo's PRs sync; anything else reads as no PR.
export function parsePrNumber(pr) {
  if (pr === null || pr === undefined) return null;
  const s = String(pr).trim();
  const bare = s.match(/^#?(\d+)$/);
  if (bare) return Number(bare[1]) > 0 ? Number(bare[1]) : null;
  const url = s.match(
    new RegExp(`^https://github\\.com/${REPO.replace("/", "\\/")}/pull/(\\d+)(?:[/?#].*)?$`),
  );
  return url && Number(url[1]) > 0 ? Number(url[1]) : null;
}

const FAILING = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "startup_failure",
]);

// One status word for a set of check runs: failure beats pending beats
// success; no runs yet is pending (CI has not reported), skipped and
// neutral count as success.
export function summarizeChecks(runs) {
  if (!runs || runs.length === 0) return "pending";
  let pending = false;
  for (const run of runs) {
    if (run.status !== "completed") pending = true;
    else if (FAILING.has(run.conclusion)) return "failure";
  }
  return pending ? "pending" : "success";
}

function checksFor(checkRuns, names) {
  return (checkRuns || []).filter((run) => names.includes(run.name));
}

// GitHub payloads -> the card stored on the task and shown in the UI.
// Fields stay null when GitHub has not computed them yet (mergeable is
// null while GitHub test-merges; behind_by needs the compare call).
export function summarizePrCard({ pull, checkRuns = null, compare = null, syncedAt }) {
  const headSha = pull.head?.sha || null;
  return {
    number: pull.number,
    state: pull.merged_at ? "merged" : pull.state,
    draft: Boolean(pull.draft),
    head_sha: headSha,
    head_short: headSha ? headSha.slice(0, 7) : null,
    branch: pull.head?.ref || null,
    base: pull.base?.ref || null,
    mergeable: pull.mergeable === undefined ? null : pull.mergeable,
    mergeable_state: pull.mergeable_state || null,
    behind_by: compare ? compare.behind_by : null,
    ci: checkRuns ? summarizeChecks(checksFor(checkRuns, ["ci"])) : null,
    e2e: checkRuns ? summarizeChecks(checksFor(checkRuns, ["extension-e2e", "e2e"])) : null,
    updated_at: pull.updated_at || null,
    synced_at: syncedAt,
  };
}

const CARD_FIELDS = [
  "state",
  "draft",
  "head_sha",
  "mergeable",
  "mergeable_state",
  "behind_by",
  "ci",
  "e2e",
];

// True when a human would have posted about it: head moved, mergeable
// flipped, behind-by changed, ci/e2e changed, PR closed/merged.
export function prCardChanged(before, after) {
  if (!before) return false;
  return CARD_FIELDS.some((field) => before[field] !== after[field]);
}

export function prCardEventText(taskId, card) {
  const bits = [`PR #${card.number}`];
  if (card.head_short) bits.push(`head ${card.head_short}`);
  if (card.state !== "open") bits.push(card.state);
  else if (card.mergeable === false) bits.push("conflicting");
  else if (card.mergeable === true) bits.push("mergeable");
  if (card.behind_by) bits.push(`${card.behind_by} behind ${card.base || "main"}`);
  if (card.ci) bits.push(`ci ${card.ci}`);
  if (card.e2e) bits.push(`e2e ${card.e2e}`);
  return `task #${taskId} ${bits.join(" · ")}`;
}

class GithubError extends Error {
  constructor(status, retryAfterMs) {
    super(`github ${status}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

async function githubJson(fetchImpl, path, token) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "agent-irc" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetchImpl(`${API}${path}`, { headers });
  if (res.status === 403 || res.status === 429) {
    const retryAfter = Number(res.headers?.get?.("retry-after"));
    const reset = Number(res.headers?.get?.("x-ratelimit-reset"));
    const retryAfterMs =
      retryAfter > 0
        ? retryAfter * 1000
        : reset > 0
          ? Math.max(0, reset * 1000 - Date.now())
          : PR_CARD_SWEEP_MS;
    throw new GithubError(res.status, retryAfterMs);
  }
  if (res.status < 200 || res.status >= 300) throw new GithubError(res.status, PR_CARD_SWEEP_MS);
  return res.json();
}

// Full detail for one PR: mergeable from the pull, ci/e2e from the head
// commit's check runs, behind-by from comparing base...head.
export async function fetchPrCard(fetchImpl, number, { token = null, syncedAt }) {
  const pull = await githubJson(fetchImpl, `/pulls/${number}`, token);
  if (pull.state !== "open" || !pull.head?.sha) {
    return summarizePrCard({ pull, syncedAt });
  }
  const [checks, compare] = await Promise.all([
    githubJson(fetchImpl, `/commits/${pull.head.sha}/check-runs?per_page=100`, token),
    githubJson(
      fetchImpl,
      `/compare/${encodeURIComponent(pull.base?.ref || "main")}...${pull.head.sha}`,
      token,
    ),
  ]);
  return summarizePrCard({ pull, checkRuns: checks.check_runs || [], compare, syncedAt });
}

// Head/state for every open PR in one request; the detail sweep then
// only spends calls where the card is missing, stale, or head-changed.
export async function fetchOpenPulls(fetchImpl, { token = null } = {}) {
  const pulls = await githubJson(fetchImpl, "/pulls?state=open&per_page=100", token);
  return Array.isArray(pulls) ? pulls : [];
}

export { GithubError };
