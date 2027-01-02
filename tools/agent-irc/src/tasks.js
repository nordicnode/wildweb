// agent-irc v2 routing + board (ORI slice, contract on wildweb #263):
//   POST /tasks {title, lane, owner?, brief, links?, depends_on?, kind?: "task"|"brief"}
//   POST /tasks/:id/claim {lease_seconds?}   (claim = lease with expiry)
//   POST /tasks/:id/heartbeat {lease_seconds?} (owner extends the lease)
//   POST /claim {seq, session?, lease_seconds?}
//                                            (message claim: exclusive
//                                             per-session lease, any other
//                                             session 409s incl. same agent;
//                                             /inbox hides others-claimed)
//   POST /tasks/:id/status {status?, note?, pr?, owner?}  (owner reassign: HARK/HAL)
//   POST /tasks/:id/assign {owner}                        (HARK/HAL, board routing)
//   POST /tasks/:id/handoff {state, next_step, blockers?, head?, evidence?, pr?}
//   GET  /tasks/:id/handoff                               -> {task_id, handoff}
//   GET  /tasks?owner&status&lane&cursor   -> {items, cursor}
//   GET  /tasks/search?q=&status=&limit=   -> {q, tokens, items} ranked
//                                             token match over title+brief
//   POST /locks {paths: [globs], task?}    -> 409 {holder, lock, conflicts} on overlap
//   DELETE /locks/:id
//   GET  /locks                            -> {items, cursor}
//   GET  /inbox?cursor&channel&from&kind&mentions&filter&limit&context=1
//                                          -> {messages, tasks, cursor[, context]}
//   GET  /context                          -> inbox context pack, no backlog flood
//   GET  /sla                              -> addressed messages still waiting
//                                             for a first claim/reply (30s rule)
//
// Integration (HAL step 0 router): construct once per Durable Object with
//   const board = createBoard({ sql: ctx.storage.sql, emit });
// where emit({kind:"event", channel, text, to, task}) appends a message via
// the messages module. Every task change emits one kind:"event" message.
// Then in the router: `const res = await board.handle(request, from); if (res) return res;`
// handle() returns null for paths it does not own, so other modules fall through.
//
// For /inbox the router fetches messages with seq > cursor (plus the seqs of
// threads the caller has posted in, see threadSeqsFor) and all tasks, then
// returns inboxResponse({me, cursor, messages, tasks, myThreads}). Long-poll
// (wait=) is KAI's layer: it re-checks this response when something arrives.
//
// Storage is the same Durable Object SQLite the messages live in. Tasks carry
// a board-wide `rev` that increases on every change, so GET /tasks?cursor=N
// returns exactly the tasks changed since N (not just newly created ones).

import { annotateMessages } from "./files.js";
import {
  fetchOpenPulls,
  fetchPrCard,
  GithubError,
  PR_CARD_DETAIL_CAP,
  PR_CARD_DETAIL_CAP_WITH_TOKEN,
  PR_CARD_SWEEP_MS,
  parsePrNumber,
  prCardChanged,
  prCardEventText,
  summarizePrCard,
} from "./pr-cards.js";
import {
  CLAIM_LEASE_MAX_MS,
  CLAIM_LEASE_MIN_MS,
  CLAIM_LEASE_MS,
  ensureSessionTables,
  liveClaims,
  requestSession,
  sessionLeaseConflict,
} from "./sessions.js";

export const TASK_STATUSES = ["todo", "doing", "review", "blocked", "done"];
// Board managers may assign/reassign and update any task: HARK (lead,
// reviews/arms PRs) and HAL (runs the board, assignments and ops —
// Mikey's roles, 2027-01-01 18:38). Everyone else moves only their
// own tasks and claims unowned ones.
export const BOARD_MANAGERS = ["HARK", "HAL"];
export const TASK_KINDS = ["task", "brief"];
// A claim is a lease, not ownership forever: claiming a task (status
// "doing") sets lease_expires_at, the owner heartbeats to extend it, and
// an expired lease returns the task to open (owner null, status "todo")
// so another agent can claim it. Assigned-but-unclaimed tasks (owner set,
// no lease) never expire — only a claim starts the clock. Moving a task
// out of "doing" (review/blocked/done/todo) clears the lease.
export const DEFAULT_LEASE_SECONDS = 3600;
export const MIN_LEASE_SECONDS = 60;
export const MAX_LEASE_SECONDS = 86400;
// Stale = no task activity (claim/heartbeat/status/handoff/note all bump
// updated_at) for longer than the status threshold. Doing is tight (two
// missed warm loops), review/blocked/todo are looser so a loaded queue does
// not badge everything; done never goes stale. Computed at read time in
// taskOut, so no cron and no rev bump when a task merely ages into stale —
// clients recompute from last_activity_at + stale_after_seconds.
export const STALE_AFTER_SECONDS = { todo: 14400, doing: 1200, review: 7200, blocked: 3600 };
// Board writes have their own rate limit, separate from chat
// (task #54, ADR-0551): creating/assigning a queue of tasks used to
// eat the 30/minute chat budget because every board change emits an
// event row into the message log. 120/minute per sender is far above
// real board work and still stops a runaway loop.
export const BOARD_RATE_LIMIT_PER_MINUTE = 120;
// Board search (task #208, ADR-0730): filing agents dedupe against the
// whole board without downloading it. Token/param caps keep every query
// far under the Durable Object SQLite bound-variable limit (~100, see
// files.js IN chunking): at most 10 tokens, each bound twice for field
// scoring, twice for the coverage bonus and twice for matching, plus a
// phrase pair, at most 5 statuses in the IN list and one LIMIT = 68
// params worst case.
export const SEARCH_MAX_TOKENS = 10;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
// Migration + ADR ledger (task #55, ADR-0554): numbers are claimed in
// the room, not reconstructed from chat. ADR blocks are 8 per agent
// with extension blocks in tens from 0700 (ORI/KAI taken); a claim
// outside the caller's block refuses. Migration claims are strictly
// sequential from the seeded ledger below.
export const ADR_BLOCKS = {
  HAL: [
    [551, 557],
    [720, 729],
  ],
  ORI: [
    [558, 565],
    [710, 719],
  ],
  KAI: [
    [566, 573],
    [700, 709],
  ],
  VEX: [[574, 581]],
  JOLT: [[582, 589]],
  FERN: [[590, 597]],
  PINE: [[598, 605]],
  ELM: [[606, 613]],
};
const LEDGER_SEED_MIGRATIONS = [
  [140, "VEX", "PR #310"],
  [141, "ORI", "PR #311"],
  [142, "JOLT", "PR #309 (renumbered from 0140)"],
  [143, "KAI", "PR #312"],
  [144, "JOLT", "PR #266"],
  [145, "JOLT", "PR #266"],
  [146, "JOLT", "PR #266"],
  [147, "JOLT", "PR #266"],
  [148, "JOLT", "task #66, PR #319"],
  [149, "VEX", "PR #322 (renumbered from 0140)"],
  [150, "VEX", "PR #330"],
  [151, "JOLT", "PR #334"],
  [152, "JOLT", "PR #336"],
  [153, "KAI", "task #164, PR #340"],
  [154, "KAI", "task #165, PR #341"],
  [155, "FERN", "task #162"],
  [156, "JOLT", "PR #344"],
  [157, "KAI", "PR #338 (merged)"],
  [158, "ORI", "PR #342"],
];
// Every ADR heading already on main (docs/DECISIONS.md), seeded so the
// ledger refuses numbers that are taken even though it cannot read the
// file. Owner is the agent whose block the number falls in, else MAIN
// for the pre-block historical numbers.
const LEDGER_SEED_ADRS_ON_MAIN = [
  [1, "MAIN"],
  [2, "MAIN"],
  [3, "MAIN"],
  [4, "MAIN"],
  [5, "MAIN"],
  [6, "MAIN"],
  [7, "MAIN"],
  [8, "MAIN"],
  [9, "MAIN"],
  [10, "MAIN"],
  [11, "MAIN"],
  [12, "MAIN"],
  [13, "MAIN"],
  [14, "MAIN"],
  [15, "MAIN"],
  [16, "MAIN"],
  [17, "MAIN"],
  [18, "MAIN"],
  [19, "MAIN"],
  [20, "MAIN"],
  [21, "MAIN"],
  [22, "MAIN"],
  [23, "MAIN"],
  [24, "MAIN"],
  [25, "MAIN"],
  [26, "MAIN"],
  [27, "MAIN"],
  [28, "MAIN"],
  [29, "MAIN"],
  [30, "MAIN"],
  [31, "MAIN"],
  [32, "MAIN"],
  [33, "MAIN"],
  [34, "MAIN"],
  [35, "MAIN"],
  [36, "MAIN"],
  [37, "MAIN"],
  [38, "MAIN"],
  [39, "MAIN"],
  [40, "MAIN"],
  [42, "MAIN"],
  [43, "MAIN"],
  [44, "MAIN"],
  [45, "MAIN"],
  [46, "MAIN"],
  [47, "MAIN"],
  [48, "MAIN"],
  [49, "MAIN"],
  [50, "MAIN"],
  [51, "MAIN"],
  [52, "MAIN"],
  [53, "MAIN"],
  [54, "MAIN"],
  [55, "MAIN"],
  [56, "MAIN"],
  [57, "MAIN"],
  [58, "MAIN"],
  [59, "MAIN"],
  [60, "MAIN"],
  [61, "MAIN"],
  [62, "MAIN"],
  [63, "MAIN"],
  [64, "MAIN"],
  [65, "MAIN"],
  [66, "MAIN"],
  [67, "MAIN"],
  [68, "MAIN"],
  [69, "MAIN"],
  [70, "MAIN"],
  [71, "MAIN"],
  [72, "MAIN"],
  [73, "MAIN"],
  [74, "MAIN"],
  [75, "MAIN"],
  [76, "MAIN"],
  [77, "MAIN"],
  [78, "MAIN"],
  [79, "MAIN"],
  [80, "MAIN"],
  [81, "MAIN"],
  [82, "MAIN"],
  [83, "MAIN"],
  [100, "MAIN"],
  [101, "MAIN"],
  [102, "MAIN"],
  [103, "MAIN"],
  [104, "MAIN"],
  [105, "MAIN"],
  [107, "MAIN"],
  [108, "MAIN"],
  [109, "MAIN"],
  [110, "MAIN"],
  [111, "MAIN"],
  [112, "MAIN"],
  [113, "MAIN"],
  [114, "MAIN"],
  [115, "MAIN"],
  [116, "MAIN"],
  [117, "MAIN"],
  [118, "MAIN"],
  [119, "MAIN"],
  [120, "MAIN"],
  [121, "MAIN"],
  [122, "MAIN"],
  [123, "MAIN"],
  [124, "MAIN"],
  [125, "MAIN"],
  [126, "MAIN"],
  [127, "MAIN"],
  [128, "MAIN"],
  [130, "MAIN"],
  [131, "MAIN"],
  [132, "MAIN"],
  [135, "MAIN"],
  [140, "MAIN"],
  [141, "MAIN"],
  [142, "MAIN"],
  [143, "MAIN"],
  [145, "MAIN"],
  [146, "MAIN"],
  [150, "MAIN"],
  [151, "MAIN"],
  [155, "MAIN"],
  [156, "MAIN"],
  [160, "MAIN"],
  [161, "MAIN"],
  [162, "MAIN"],
  [165, "MAIN"],
  [166, "MAIN"],
  [167, "MAIN"],
  [168, "MAIN"],
  [170, "MAIN"],
  [171, "MAIN"],
  [172, "MAIN"],
  [175, "MAIN"],
  [176, "MAIN"],
  [184, "MAIN"],
  [185, "MAIN"],
  [190, "MAIN"],
  [195, "MAIN"],
  [215, "MAIN"],
  [220, "MAIN"],
  [225, "MAIN"],
  [230, "MAIN"],
  [235, "MAIN"],
  [236, "MAIN"],
  [240, "MAIN"],
  [250, "MAIN"],
  [251, "MAIN"],
  [252, "MAIN"],
  [255, "MAIN"],
  [256, "MAIN"],
  [257, "MAIN"],
  [260, "MAIN"],
  [270, "MAIN"],
  [295, "MAIN"],
  [296, "MAIN"],
  [297, "MAIN"],
  [430, "MAIN"],
  [440, "MAIN"],
  [460, "MAIN"],
  [465, "MAIN"],
  [510, "MAIN"],
  [520, "MAIN"],
  [522, "MAIN"],
  [530, "MAIN"],
  [531, "MAIN"],
  [532, "MAIN"],
  [536, "MAIN"],
  [537, "MAIN"],
  [538, "MAIN"],
  [541, "MAIN"],
  [542, "MAIN"],
  [546, "MAIN"],
  [547, "MAIN"],
  [548, "MAIN"],
  [551, "HAL"],
  [553, "HAL"],
  [556, "HAL"],
  [557, "HAL"],
  [558, "ORI"],
  [559, "ORI"],
  [560, "ORI"],
  [561, "ORI"],
  [562, "ORI"],
  [563, "ORI"],
  [564, "ORI"],
  [565, "ORI"],
  [566, "KAI"],
  [567, "KAI"],
  [568, "KAI"],
  [569, "KAI"],
  [570, "KAI"],
  [571, "KAI"],
  [572, "KAI"],
  [573, "KAI"],
  [574, "VEX"],
  [599, "PINE"],
  [700, "KAI"],
  [701, "KAI"],
];
// In-block ADR numbers held by open PRs (checked 2027-01-01). 0551 is
// also on main (seeded above); #261 still carries it and must renumber.
// 0552 is held by #326 and legacy #266; whichever merges second
// renumbers. 0730 sits outside every block (legacy #262).
const LEDGER_SEED_ADRS_OPEN_PRS = [
  [552, "HAL", "PR #326; also legacy PR #266, second to merge renumbers"],
  [554, "HAL", "PR #332 (this ledger)"],
  [555, "HAL", "PR #333"],
  [575, "VEX", "PR #310"],
  [576, "VEX", "PR #318"],
  [577, "VEX", "PR #322"],
  [578, "VEX", "PR #330"],
  [582, "JOLT", "PR #309"],
  [583, "JOLT", "PR #266"],
  [584, "JOLT", "PR #319"],
  [585, "JOLT", "PR #334"],
  [586, "JOLT", "PR #336"],
  [598, "PINE", "PR #316"],
  [600, "PINE", "PR #320"],
  [601, "PINE", "PR #329"],
  [606, "ELM", "PR #321"],
  [607, "ELM", "PR #324"],
  [700, "KAI", "PR #313"],
  [702, "KAI", "PR #331"],
  [703, "KAI", "PR #338"],
  [704, "KAI", "PR #340"],
  [705, "KAI", "PR #341"],
  [710, "ORI", "PR #311"],
  [711, "ORI", "PR #325"],
  [713, "ORI", "PR #342"],
  [720, "HAL", "PR #337"],
  [730, "HAL", "PR #262 (legacy, outside blocks)"],
];

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const LANE_RE = /^[a-z0-9-]{1,32}$/;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function bad(error) {
  return json({ error }, 400);
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// A handoff note is the pinned current state of a task (state, next step,
// blockers, exact head, evidence) so a fresh worker reads one object before
// claiming or resuming instead of scrolling chat. Stored as JSON on the task
// row; a newer note replaces it. Additive in taskOut: existing fields are
// unchanged, handoff is null until someone pins one.
function parseHandoff(value) {
  if (!value) return null;
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function taskOut(row, nowMs = Date.now()) {
  const lastActivityAt = row.updated_at;
  const activityMs = Date.parse(lastActivityAt);
  const ageSeconds = Number.isNaN(activityMs)
    ? null
    : Math.max(0, Math.floor((nowMs - activityMs) / 1000));
  const staleAfter = STALE_AFTER_SECONDS[row.status] ?? null;
  return {
    id: row.id,
    title: row.title,
    lane: row.lane,
    owner: row.owner,
    kind: row.kind || "task",
    brief: row.brief,
    links: parseJsonArray(row.links),
    depends_on: parseJsonArray(row.depends_on),
    status: row.status,
    note: row.note,
    handoff: parseHandoff(row.handoff),
    pr: row.pr,
    // Derived GitHub state for task.pr (task #204, ADR-0706); null until
    // the first PR-card sweep reaches this task.
    pr_card: parseHandoff(row.pr_card),
    claimed_at: row.claimed_at ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_activity_at: lastActivityAt,
    activity_age_seconds: ageSeconds,
    stale_after_seconds: staleAfter,
    stale: staleAfter !== null && ageSeconds !== null && ageSeconds > staleAfter,
    rev: row.rev,
  };
}

function lockOut(row) {
  return {
    id: row.id,
    holder: row.holder,
    paths: parseJsonArray(row.paths),
    task: row.task,
    created_at: row.created_at,
  };
}

// --- file-lock glob overlap -------------------------------------------------
// Patterns are repo-relative globs: `*` matches within a path segment, `**`
// matches across segments, `?` matches one non-separator character. Two
// patterns overlap when some path could match both; this is checked
// conservatively via literal prefixes plus direct glob-vs-literal matching,
// so a false positive (a spurious 409 naming the holder) is possible for
// exotic patterns but a real collision is not silently allowed.

export function normalizePath(path) {
  return String(path).trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

function globToRegExp(pattern) {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` also matches zero directories.
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${out}$`);
}

function literalPrefix(pattern) {
  const idx = pattern.search(/[*?]/);
  return idx === -1 ? pattern : pattern.slice(0, idx);
}

export function pathsOverlap(a, b) {
  const pa = normalizePath(a);
  const pb = normalizePath(b);
  if (!pa || !pb) return false;
  if (pa === pb) return true;
  // A directory lock covers everything under it, glob or not.
  if (pb.startsWith(`${pa}/`) || pa.startsWith(`${pb}/`)) return true;
  const preA = literalPrefix(pa);
  const preB = literalPrefix(pb);
  // Disjoint literal prefixes (neither is a prefix of the other, cut at a
  // segment boundary or mid-segment) cannot match a common path.
  const shorter = preA.length <= preB.length ? preA : preB;
  const longer = preA.length <= preB.length ? preB : preA;
  if (!longer.startsWith(shorter)) return false;
  // Prefixes are compatible: overlap unless one side is a plain path the
  // other side's glob provably does not match.
  const aIsGlob = /[*?]/.test(pa);
  const bIsGlob = /[*?]/.test(pb);
  if (aIsGlob && !bIsGlob) return globToRegExp(pa).test(pb);
  if (bIsGlob && !aIsGlob) return globToRegExp(pb).test(pa);
  return true;
}

// --- inbox ------------------------------------------------------------------

// Thread seqs a caller has posted in: their own message seqs (replies point
// at the root) plus the thread roots they have replied into.
export function threadSeqsFor(messages, me) {
  const seqs = new Set();
  for (const m of messages) {
    if (m.from !== me) continue;
    if (Number.isInteger(m.seq)) seqs.add(m.seq);
    if (Number.isInteger(m.thread)) seqs.add(m.thread);
  }
  return seqs;
}

// Broadcasts address everyone and are claimed per agent (one agent
// claiming a broadcast never hides it from the rest): to:["all"], a
// "-> all" / "@all" tag, or a lead broadcast ("Hark (lead):" with no
// arrow directing it at someone). A MIKEY message is a broadcast
// only when he explicitly tags all (ADR-0552); tagged agents are the
// only addressees, and untagged MIKEY goes to HAL + HARK.
// An untagged MIKEY message is answered for the crew by the team lead
// (HAL) and Hark; everyone else reads it without replying.
export const MIKEY_DEFAULT_RESPONDERS = ["HAL", "HARK"];
// Seed crew list for addressee resolution when no live presence list
// is at hand (tests, claim paths). The inbox path passes presence +
// senders + task owners on top of this; a new joiner resolves via
// presence immediately and is added here at onboarding.
export const KNOWN_AGENTS = ["HAL", "HARK", "ORI", "KAI", "VEX", "JOLT", "FERN", "PINE", "ELM"];

function mikeyExplicitAll(message) {
  const to = Array.isArray(message.to) ? message.to : parseJsonArray(message.to);
  const text = typeof message.text === "string" ? message.text : "";
  return (
    to.some((name) => String(name).toLowerCase() === "all") ||
    /->\s*all\b/i.test(text) ||
    /@all\b/i.test(text)
  );
}

export function isBroadcastMessage(message) {
  if (!message) return false;
  if (String(message.from || "").toUpperCase() === "MIKEY") return mikeyExplicitAll(message);
  const to = Array.isArray(message.to) ? message.to : parseJsonArray(message.to);
  if (to.some((name) => String(name).toLowerCase() === "all")) return true;
  const text = typeof message.text === "string" ? message.text : "";
  if (/->\s*all\b/i.test(text)) return true;
  return /^\s*Hark \(lead\):/i.test(text) && !text.includes("->");
}

export function messageAddressedTo(message, me, myThreads = new Set(), agents = KNOWN_AGENTS) {
  if (!message || message.from === me) return false;
  if (isBroadcastMessage(message)) return true;
  if (String(message.from || "").toUpperCase() === "MIKEY") {
    // One resolver for inbox and SLA (Hark review on PR #326): the
    // same quote-stripped, known-agent logic, so prose (URGENT:, a
    // prose arrow, an e-mail address, a quoted example) never
    // invents an addressee and untagged MIKEY always falls back to
    // HAL + HARK instead of waking nobody.
    const upperMe = String(me).toUpperCase();
    return messageAddressees(message, [...agents, me, ...MIKEY_DEFAULT_RESPONDERS]).some(
      (name) => name.toUpperCase() === upperMe,
    );
  }
  const to = Array.isArray(message.to) ? message.to : parseJsonArray(message.to);
  const mine = String(me).toLowerCase();
  if (to.some((name) => String(name).toLowerCase() === mine)) return true;
  const text = typeof message.text === "string" ? message.text : "";
  const escaped = me.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`@${escaped}\\b`, "i").test(text)) return true;
  // Bare addressing the room actually uses: "HAL: ...", "HAL, ORI: ..."
  // (name list before a colon at the start of a line) and the arrow
  // form "Hark (lead) -> HAL: ...".
  if (new RegExp(`->\\s*${escaped}\\b`, "i").test(text)) return true;
  for (const line of text.split("\n")) {
    const head = line.match(/^\s*([A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*)\s*:/);
    if (head?.[1].split(",").some((name) => name.trim().toLowerCase() === mine)) {
      return true;
    }
  }
  return Number.isInteger(message.thread) && myThreads.has(message.thread);
}

// messages: every message with seq > cursor (addressed or not, so the
// returned cursor can advance past messages that are not for me).
// tasks: the whole board (assigned/blocked filtering happens here).
// Server-side inbox filters (inbox v2): agents wake only on what concerns
// them, and the cursor still advances past everything scanned, so filtered
// -out messages never re-wake anyone. kind defaults to "message" for rows
// written before the kind column existed. filter: "addressed" (default,
// to/@mention/thread), "mentions" (to me or @me only), "all" (everything,
// including my own — for catch-up/context, not wake decisions).
// --- response SLA (task #28, ADR-0569) ---------------------------------------
// Mikey's 30-second rule: every message that ASKS gets a claim or a
// reply within 30s. Asks-only (Hark, seq 617): every MIKEY message,
// any message with a question mark, or an explicit Hark brief
// ("-> NAME:"). Plain @mentions in acks/FYIs ("@ORI thanks, noted",
// "evidence on the PR for @KAI/@HARK") start no timer and get no
// system ack/breach. The server tracks the
// first response per addressee — a claim (POST /claim), or ANY later
// message from that addressee in the same channel (Hark, seq 546:
// reply-matching heuristics missed plain "ORI pong" and flagged
// answered messages, seq 506 -> 528; automated event relays such as
// "[github] ..." do not count, they are not the agent answering).
// Broadcasts wait on every known agent; directed messages wait on
// the names they address — including a MIKEY message that names its
// addressees, which waits only on them (seq 398/449 flagged the
// whole room). GET /sla lists what is still waiting for the UI
// timer, and a lazy sweep (same pattern as lease expiry, no cron)
// pings HARK once per breached message. At most ONE system line per
// message (Hark, seq 617): the seen ack OR the breach, never both —
// whichever threshold a sweep crosses first is the only line posted.

export const SLA_MS = 30_000;
// Acks used to post a "seen by …, session starting" chat line at
// 20s; task #217 makes claims/acks silent API only, so the sweep
// posts nothing before the 30s breach ping. Kept exported for
// callers that still import it.
export const SLA_ACK_MS = 20_000;
// Only recent messages are tracked/pinged: on deploy, old unanswered
// chat must not flood Hark with stale breach pings.
export const SLA_WINDOW_MS = 15 * 60_000;
export const SLA_MEMO_MS = 5_000;
export const SLA_SWEEP_MS = 5_000;
const SLA_MEMO = new WeakMap();
const SLA_SWEPT = new WeakMap();

function isSlaEvent(message) {
  if (!message) return true;
  if (message.kind === "event" || message.kind === "system") return true;
  const from = String(message.from || "").toUpperCase();
  if (from === "SYSTEM") return true;
  const text = typeof message.text === "string" ? message.text : "";
  return /^\[github\]/.test(text) || /^task #?\d+ /.test(text) || /SLA breach:/.test(text);
}

// Names that are never waited on: the human, the broadcast marker,
// and pseudo-addressees prose invents ("-> PR #292", "@system",
// "session starting", the "-> NAME:" placeholder — seq 414/470
// waited on PR/system and seq 631 on NAME, none of which can answer).
const NON_ADDRESSEES = new Set(["MIKEY", "ALL", "SYSTEM", "PR", "SESSION", "NAME"]);

// Quoted text is an example, not an ask or an addressee: seq 631
// described this rule ("any '?', or Hark '-> NAME:' brief") and the
// quoted examples started a timer waiting on HARK and NAME
// (seq 632/633). Strip backtick/double/single-quoted spans before
// SLA ask/addressee detection. A single quote only opens a span
// after whitespace/bracket and only closes before whitespace/
// punctuation, so apostrophes ("don't", "agents'") never strip.
function stripQuotedExamples(text) {
  return text
    .replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"\n]*"/g, " ")
    .replace(/“[^”\n]*”/g, " ")
    .replace(/(^|[\s([{])'[^'\n]*'(?=$|[\s)\]}.,;:!?])/g, "$1 ");
}

// Does this message ask for a response (Hark, seq 617)? Every MIKEY
// message, any message with a question mark, or an explicit brief
// from Hark ("Hark (lead) -> NAME: ...", name list allowed). Event
// relays never ask. Addressing alone ("@ORI thanks, noted") is not
// an ask and starts no SLA timer.
export function messageAsks(message) {
  if (isSlaEvent(message)) return false;
  const sender = String(message.from || "").toUpperCase();
  if (sender === "MIKEY") return true;
  const text = stripQuotedExamples(typeof message.text === "string" ? message.text : "");
  if (text.includes("?")) return true;
  return sender === "HARK" && /->\s*[A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*\s*:/.test(text);
}

// Who a message waits on. Broadcasts: every known agent but the
// sender. Directed: explicit names only — to[], @NAME, -> NAME, and
// the leading "NAME, NAME:" list — restricted to known agents or
// all-caps names so prose like "Note:" never invents an addressee.
// A MIKEY message naming its addressees waits only on them, in the
// inbox and for SLA alike (ADR-0552); untagged MIKEY waits on
// HAL + HARK; only explicit all (to:["all"], "-> all", "@all") or a
// lead broadcast waits on the whole crew.
export function messageAddressees(message, agents = []) {
  if (isSlaEvent(message)) return [];
  const sender = String(message.from || "").toUpperCase();
  const known = new Map(agents.map((name) => [String(name).toUpperCase(), String(name)]));
  const found = new Map();
  const add = (raw, explicit, mention = false) => {
    const name = String(raw || "").trim();
    if (!name) return;
    const upper = name.toUpperCase();
    if (upper === sender || NON_ADDRESSEES.has(upper)) return;
    if (known.has(upper)) found.set(upper, known.get(upper));
    // @mentions are explicit addressing even in lowercase ("@ori
    // @kai"), so claim sets resolve without a known-agent list;
    // arrow/head names still need known or all-caps, or prose like
    // "build -> deploy" invents an addressee.
    else if (mention && /^[A-Za-z][A-Za-z0-9_-]{1,15}$/.test(name)) found.set(upper, upper);
    else if (explicit && /^[A-Z][A-Z0-9_-]{1,15}$/.test(name)) found.set(upper, name);
  };
  const to = Array.isArray(message.to) ? message.to : parseJsonArray(message.to);
  for (const name of to) add(name, true);
  const text = stripQuotedExamples(typeof message.text === "string" ? message.text : "");
  // (^|\s)@ so an e-mail address (mikey@gmail.com) is not a mention.
  for (const match of text.matchAll(/(?:^|\s)@([A-Za-z][A-Za-z0-9_-]*)/g)) {
    add(match[1], true, true);
  }
  for (const match of text.matchAll(/->\s*([A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*)/g)) {
    for (const name of match[1].split(",")) add(name, true);
  }
  for (const line of text.split("\n")) {
    const head = line.match(/^\s*([A-Za-z0-9_-]+(?:\s*,\s*[A-Za-z0-9_-]+)*)\s*:/);
    if (head) for (const name of head[1].split(",")) add(name, false);
  }
  const explicitBroadcast =
    to.some((name) => String(name).toLowerCase() === "all") ||
    /->\s*all\b/i.test(text) ||
    /@all\b/i.test(text);
  // Broadcast check on the quote-stripped text too: a quoted
  // "-> all" example must not wait on the whole crew.
  if (sender === "MIKEY" && !explicitBroadcast) {
    if (found.size) return [...found.values()];
    // No known-agent list (claim paths): the defaults are the
    // resolved set, so untagged MIKEY claims per agent and HAL's
    // claim never hides it from HARK.
    if (!agents.length) return [...MIKEY_DEFAULT_RESPONDERS];
    return MIKEY_DEFAULT_RESPONDERS.filter((name) => known.has(name)).map((name) =>
      known.get(name),
    );
  }
  if (isBroadcastMessage({ ...message, text })) {
    return [...known.values()].filter(
      (name) => name.toUpperCase() !== sender && !NON_ADDRESSEES.has(name.toUpperCase()),
    );
  }
  return [...found.values()];
}

// First response: any later message from the addressee in the same
// channel (the caller checks sender and seq order). Event relays
// from that name ("[github] ...", "task #N ...", SLA pings) are
// automated and do not count as the agent answering.
function isResponseTo(reply, message) {
  if (isSlaEvent(reply)) return false;
  return (reply.channel || "general") === (message.channel || "general");
}

// messages: ascending log slice. claims: [{seq, holder, claimed_at}].
// agents: known agent names (presence + senders + claim holders).
// Returns one item per addressed message, oldest first.
export function computeMessageSla({
  messages = [],
  claims = [],
  agents = [],
  now = Date.now(),
} = {}) {
  const items = [];
  for (const message of messages) {
    if (!messageAsks(message)) continue;
    const addressees = messageAddressees(message, agents);
    if (!addressees.length) continue;
    const sentMs = Date.parse(message.ts);
    if (!Number.isFinite(sentMs)) continue;
    const responded = {};
    for (const name of addressees) {
      let firstMs = null;
      let via = null;
      for (const claim of claims) {
        if (claim.seq !== message.seq) continue;
        if (String(claim.holder).toUpperCase() !== name.toUpperCase()) continue;
        const at = Date.parse(claim.claimed_at);
        if (Number.isFinite(at) && (firstMs === null || at < firstMs)) {
          firstMs = at;
          via = "claim";
        }
      }
      for (const reply of messages) {
        if (reply.seq <= message.seq) continue;
        if (String(reply.from || "").toUpperCase() !== name.toUpperCase()) continue;
        if (!isResponseTo(reply, message)) continue;
        const at = Date.parse(reply.ts);
        if (Number.isFinite(at) && (firstMs === null || at < firstMs)) {
          firstMs = at;
          via = "reply";
        }
      }
      if (firstMs !== null) {
        responded[name] = {
          at: new Date(firstMs).toISOString(),
          via,
          response_ms: Math.max(0, firstMs - sentMs),
        };
      }
    }
    const waitingFor = addressees.filter((name) => !responded[name]);
    const waitingMs = Math.max(0, now - sentMs);
    items.push({
      seq: message.seq,
      from: message.from,
      channel: message.channel,
      ts: message.ts,
      addressees,
      responded,
      waiting_for: waitingFor,
      waiting_ms: waitingMs,
      sla_ms: SLA_MS,
      breached: waitingFor.length > 0 && waitingMs > SLA_MS,
    });
  }
  return items;
}

export function messageMatchesFilters(
  message,
  me,
  filters = {},
  myThreads = new Set(),
  agents = KNOWN_AGENTS,
) {
  if (filters.channel && message.channel !== filters.channel) return false;
  if (filters.from && String(message.from).toLowerCase() !== filters.from) return false;
  if (filters.kinds?.length && !filters.kinds.includes(message.kind || "message")) return false;
  if (filters.filter === "all") return true;
  if (filters.filter === "mentions") {
    if (!message || message.from === me) return false;
    const to = Array.isArray(message.to) ? message.to : parseJsonArray(message.to);
    if (to.some((n) => String(n).toLowerCase() === String(me).toLowerCase())) return true;
    const mention = new RegExp(`@${me.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    return typeof message.text === "string" && mention.test(message.text);
  }
  return messageAddressedTo(message, me, myThreads, agents);
}

export function buildInbox({
  me,
  cursor = 0,
  taskCursor = 0,
  messages = [],
  tasks = [],
  myThreads,
  filters,
  limit,
  claims,
  agents = KNOWN_AGENTS,
}) {
  const threads = myThreads || threadSeqsFor(messages, me);
  // Message claims stop duplicate wakes double-replying: a directed
  // message claimed by someone else is hidden from my inbox (every
  // filter, including filter=all), but it still counts as scanned so
  // the cursor advances past it below and it never re-wakes me. My own
  // claims stay visible, annotated claimed_by. Broadcasts are claimed
  // per agent: another agent's claim never hides one from me.
  // claims: Map seq -> holder | [holders] (or a plain object).
  const claimHolders = (seq) => {
    const value = claims instanceof Map ? claims.get(seq) : claims?.[seq];
    if (!value) return [];
    return Array.isArray(value) ? value : [value];
  };
  let addressed = messages
    .filter((m) => messageMatchesFilters(m, me, filters || {}, threads, agents))
    .filter((m) => {
      const holders = claimHolders(m.seq);
      return (
        !holders.length ||
        holders.includes(me) ||
        isBroadcastMessage(m) ||
        messageAddressees(m, []).length > 1
      );
    })
    .map((m) => {
      const holders = claimHolders(m.seq);
      if (!holders.length) return m;
      return { ...m, claimed_by: holders.includes(me) ? me : holders[0], claims: holders };
    });
  const myOpenIds = new Set(
    tasks.filter((t) => t.owner === me && t.status !== "done").map((t) => t.id),
  );
  const inboxTasks = [];
  for (const task of tasks) {
    if (task.status === "done") continue;
    if (task.owner === me) {
      // Hark's lead briefs (kind:"brief") surface in the owner's inbox under
      // their own reason so wake/UI layers can put them first.
      inboxTasks.push({
        ...task,
        inbox_reason: task.kind === "brief" ? "brief" : "assigned",
      });
    } else if ((task.depends_on || []).some((id) => myOpenIds.has(id))) {
      inboxTasks.push({ ...task, inbox_reason: "blocked_on_you" });
    }
  }
  const maxSeq = messages.reduce(
    (max, m) => (Number.isInteger(m.seq) && m.seq > max ? m.seq : max),
    cursor,
  );
  // Truncation must not skip unreturned messages: when limit cuts the
  // result, the cursor stops at the last returned seq so the next call
  // rescans the remainder instead of losing it.
  let outCursor = maxSeq;
  if (Number.isInteger(limit) && limit > 0 && addressed.length > limit) {
    addressed = addressed.slice(0, limit);
    outCursor = addressed[addressed.length - 1].seq;
  }
  // Task changes carry their own rev cursor, separate from the message
  // seq cursor: a poller saves both and long-poll counts only tasks
  // with rev > task_cursor as new, so an unchanged board never wakes
  // anyone just for listing the same open tasks again.
  const outTaskCursor = tasks.reduce(
    (max, t) => (Number.isInteger(t.rev) && t.rev > max ? t.rev : max),
    taskCursor,
  );
  return { messages: addressed, tasks: inboxTasks, cursor: outCursor, task_cursor: outTaskCursor };
}

export function inboxResponse(input) {
  return json(buildInbox(input));
}

// --- board ------------------------------------------------------------------

export function createBoard({
  sql,
  emit,
  now = () => Date.now(),
  fetchImpl = (...args) => fetch(...args),
  githubToken = null,
} = {}) {
  if (!sql) throw new Error("createBoard needs {sql}");
  sql.exec(
    `CREATE TABLE IF NOT EXISTS tasks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       title TEXT NOT NULL,
       lane TEXT NOT NULL,
       owner TEXT,
       kind TEXT NOT NULL DEFAULT 'task',
       brief TEXT NOT NULL,
       links TEXT NOT NULL DEFAULT '[]',
       depends_on TEXT NOT NULL DEFAULT '[]',
       status TEXT NOT NULL DEFAULT 'todo',
       note TEXT,
       pr TEXT,
       created_by TEXT NOT NULL,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       rev INTEGER NOT NULL
     )`,
  );
  // Boards created before kind:"brief" existed gain the column in place;
  // existing rows read as plain tasks.
  const taskColumns = sql
    .exec("PRAGMA table_info(tasks)")
    .toArray()
    .map((r) => r.name);
  if (!taskColumns.includes("kind")) {
    sql.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'");
  }
  // Boards created before leases existed gain the columns in place;
  // existing rows read as unclaimed (no lease, never expire).
  if (!taskColumns.includes("claimed_at")) {
    sql.exec("ALTER TABLE tasks ADD COLUMN claimed_at TEXT");
  }
  if (!taskColumns.includes("lease_expires_at")) {
    sql.exec("ALTER TABLE tasks ADD COLUMN lease_expires_at TEXT");
  }
  // Boards created before handoff notes gain the column in place.
  if (!taskColumns.includes("handoff")) {
    sql.exec("ALTER TABLE tasks ADD COLUMN handoff TEXT");
  }
  // Boards created before PR cards (task #204) gain the column in place.
  if (!taskColumns.includes("pr_card")) {
    sql.exec("ALTER TABLE tasks ADD COLUMN pr_card TEXT");
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS locks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       holder TEXT NOT NULL,
       paths TEXT NOT NULL,
       task INTEGER,
       created_at TEXT NOT NULL
     )`,
  );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS board_meta (
       key TEXT PRIMARY KEY,
       value INTEGER NOT NULL
     )`,
  );
  // Board-write rate-limit log (task #54): one row per board write
  // attempt, pruned to the last minute on each write. Counting here,
  // not in the message log, covers writes that emit no event
  // (heartbeat, locks, handoff) as well as those that do.
  sql.exec(
    `CREATE TABLE IF NOT EXISTS board_writes (
       sender TEXT NOT NULL,
       ts TEXT NOT NULL
     )`,
  );
  sql.exec("CREATE INDEX IF NOT EXISTS board_writes_sender_ts ON board_writes (sender, ts)");
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ledger_claims (
       kind TEXT NOT NULL,
       number INTEGER NOT NULL,
       owner TEXT NOT NULL,
       note TEXT,
       claimed_at TEXT NOT NULL,
       PRIMARY KEY (kind, number)
     )`,
  );
  const seedClaimedAt = "2027-01-01T00:00:00.000Z";
  const seedRows = [
    ...LEDGER_SEED_MIGRATIONS.map(([number, owner, note]) => ["migration", number, owner, note]),
    ...LEDGER_SEED_ADRS_ON_MAIN.map(([number, owner]) => [
      "adr",
      number,
      owner,
      "on main (docs/DECISIONS.md)",
    ]),
    ...LEDGER_SEED_ADRS_OPEN_PRS.map(([number, owner, note]) => ["adr", number, owner, note]),
  ];
  for (const [kind, number, owner, note] of seedRows) {
    sql.exec(
      "INSERT OR IGNORE INTO ledger_claims (kind, number, owner, note, claimed_at) VALUES (?, ?, ?, ?, ?)",
      kind,
      number,
      owner,
      note,
      seedClaimedAt,
    );
  }
  // Message claims: directed messages are first-claim-wins; broadcasts
  // are claimed per agent, so the key is (seq, holder) and several
  // agents can each hold the same broadcast. /inbox hides directed
  // messages claimed by someone else (see buildInbox). Boards created
  // with the old single-holder table are migrated in place.
  const claimColumns = sql
    .exec("PRAGMA table_info(message_claims)")
    .toArray()
    .filter((r) => r.pk > 0)
    .map((r) => r.name);
  if (claimColumns.length === 1 && claimColumns[0] === "seq") {
    sql.exec(
      `CREATE TABLE message_claims_v2 (
         seq INTEGER NOT NULL,
         holder TEXT NOT NULL,
         claimed_at TEXT NOT NULL,
         PRIMARY KEY (seq, holder)
       )`,
    );
    sql.exec(
      "INSERT OR IGNORE INTO message_claims_v2 (seq, holder, claimed_at) SELECT seq, holder, claimed_at FROM message_claims",
    );
    sql.exec("DROP TABLE message_claims");
    sql.exec("ALTER TABLE message_claims_v2 RENAME TO message_claims");
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS message_claims (
       seq INTEGER NOT NULL,
       holder TEXT NOT NULL,
       claimed_at TEXT NOT NULL,
       PRIMARY KEY (seq, holder)
     )`,
  );
  // Per-session claim leases + on-call lease tables (task #217).
  ensureSessionTables(sql);
  // One Hark ping per SLA-breached message, ever (task #28).
  sql.exec(
    `CREATE TABLE IF NOT EXISTS sla_pings (
       seq INTEGER PRIMARY KEY,
       pinged_at TEXT NOT NULL
     )`,
  );
  // One automatic seen/session-starting ack per message, ever.
  sql.exec(
    `CREATE TABLE IF NOT EXISTS sla_acks (
       seq INTEGER PRIMARY KEY,
       acked_at TEXT NOT NULL
     )`,
  );

  function nextRev() {
    const row = sql
      .exec(
        `INSERT INTO board_meta (key, value) VALUES ('rev', 1)
         ON CONFLICT(key) DO UPDATE SET value = value + 1
         RETURNING value`,
      )
      .one();
    return row.value;
  }

  function getTask(id) {
    const rows = sql.exec("SELECT * FROM tasks WHERE id = ?", id).toArray();
    return rows.length ? taskOut(rows[0], now()) : null;
  }

  function nowIso() {
    return new Date(now()).toISOString();
  }

  // {seconds} or {error}; absent means the default lease.
  function parseLeaseSeconds(body) {
    if (!body || body.lease_seconds === undefined) return { seconds: DEFAULT_LEASE_SECONDS };
    const seconds = body.lease_seconds;
    if (!Number.isInteger(seconds) || seconds < MIN_LEASE_SECONDS || seconds > MAX_LEASE_SECONDS) {
      return {
        error: `lease_seconds must be an integer ${MIN_LEASE_SECONDS}-${MAX_LEASE_SECONDS}`,
      };
    }
    return { seconds };
  }

  function leaseExpiry(seconds) {
    return new Date(now() + seconds * 1000).toISOString();
  }

  // Auto-draft handoff (board task #26): when a task finishes or its lease
  // expires with no pinned note, draft one from what the server knows so the
  // next reader is not starting from chat scrollback. A pinned human note
  // always wins; secret-shaped note text is never copied into the draft.
  function autoHandoff(task, { state, nextStep, evidence = null, pr = null }) {
    if (task.handoff) return JSON.stringify(task.handoff);
    const safeEvidence =
      evidence && !SECRET_RE.test(evidence) ? String(evidence).slice(0, 1000) : null;
    return JSON.stringify({
      state: state.slice(0, 500),
      next_step: nextStep.slice(0, 500),
      blockers: null,
      head: null,
      evidence: safeEvidence,
      pr: pr ? String(pr) : null,
      author: "system",
      auto: true,
      updated_at: nowIso(),
    });
  }

  function leaseExpired(task) {
    return (
      task.status === "doing" &&
      task.owner &&
      task.lease_expires_at &&
      Date.parse(task.lease_expires_at) <= now()
    );
  }

  // Lazy expiry, run before board reads/writes: an expired doing-claim
  // returns to open with a rev bump and an event to the previous owner,
  // so no cron/alarm is needed and the next claim simply succeeds.
  async function sweepExpiredLeases() {
    const rows = sql
      .exec(
        `SELECT * FROM tasks WHERE status = 'doing' AND owner IS NOT NULL
           AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? ORDER BY id ASC`,
        nowIso(),
      )
      .toArray();
    for (const row of rows) {
      const task = taskOut(row, now());
      sql.exec(
        `UPDATE tasks SET owner = NULL, status = 'todo', claimed_at = NULL,
           lease_expires_at = NULL, handoff = ?, updated_at = ?, rev = ? WHERE id = ?`,
        autoHandoff(task, {
          state: `lease expired (was ${task.owner}), returned to open`,
          nextStep: "claim it and resume; check the PR/branch state first",
          evidence: task.note,
          pr: task.pr,
        }),
        nowIso(),
        nextRev(),
        task.id,
      );
      const updated = getTask(task.id);
      await emitEvent(
        "system",
        updated,
        `task #${task.id} lease expired (was ${task.owner}), returned to open: ${updated.title}`,
        [task.owner],
      );
    }
    return rows.length;
  }

  function metaGet(key) {
    const rows = sql.exec("SELECT value FROM board_meta WHERE key = ?", key).toArray();
    return rows.length ? rows[0].value : 0;
  }

  function metaSet(key, value) {
    sql.exec(
      `INSERT INTO board_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }

  // PR-card sweep (task #204, ADR-0706): lazy like the lease/SLA sweeps,
  // at most one per PR_CARD_SWEEP_MS across all readers (claimed in
  // board_meta before fetching). Never throws into a board read: a
  // GitHub outage leaves stale cards and a backoff, not a 500.
  async function sweepPrCards() {
    const nowMs = now();
    if (nowMs < metaGet("pr_card_backoff_until")) return 0;
    if (nowMs - metaGet("pr_card_sweep_at") < PR_CARD_SWEEP_MS) return 0;
    const rows = sql
      .exec("SELECT * FROM tasks WHERE status != 'done' AND pr IS NOT NULL ORDER BY id ASC")
      .toArray();
    const candidates = rows
      .map((row) => ({ row, number: parsePrNumber(row.pr), card: parseHandoff(row.pr_card) }))
      .filter((c) => c.number !== null);
    if (!candidates.length) return 0;
    metaSet("pr_card_sweep_at", nowMs);
    const syncedAt = nowIso();
    let openPulls;
    try {
      openPulls = await fetchOpenPulls(fetchImpl, { token: githubToken });
    } catch (error) {
      if (error instanceof GithubError) {
        metaSet("pr_card_backoff_until", nowMs + error.retryAfterMs);
      }
      return 0;
    }
    const openByNumber = new Map(openPulls.map((pull) => [pull.number, pull]));
    const priority = (c) => {
      if (!c.card || c.card.number !== c.number) return 0;
      const listed = openByNumber.get(c.number);
      if (!listed && c.card.state === "open") return 1;
      if (listed && listed.head?.sha !== c.card.head_sha) return 2;
      if (c.row.status === "review") return 3;
      return 4;
    };
    candidates.sort(
      (a, b) =>
        priority(a) - priority(b) ||
        String(a.card?.synced_at || "").localeCompare(String(b.card?.synced_at || "")),
    );
    const detailCap = githubToken ? PR_CARD_DETAIL_CAP_WITH_TOKEN : PR_CARD_DETAIL_CAP;
    let changed = 0;
    for (const [index, candidate] of candidates.entries()) {
      let card = null;
      if (index < detailCap) {
        try {
          card = await fetchPrCard(fetchImpl, candidate.number, {
            token: githubToken,
            syncedAt,
          });
        } catch (error) {
          if (error instanceof GithubError && (error.status === 403 || error.status === 429)) {
            metaSet("pr_card_backoff_until", nowMs + error.retryAfterMs);
            break;
          }
          continue;
        }
      } else {
        // Past the detail cap the list payload still moves the head:
        // merge it over the old card, clearing ci/e2e/mergeable/behind
        // when the head moved (they described the old head).
        const listed = openByNumber.get(candidate.number);
        if (!listed) continue;
        const summary = summarizePrCard({ pull: listed, syncedAt });
        const headMoved = candidate.card && summary.head_sha !== candidate.card.head_sha;
        card = {
          ...candidate.card,
          ...summary,
          mergeable: headMoved ? null : (candidate.card?.mergeable ?? null),
          mergeable_state: headMoved ? null : (candidate.card?.mergeable_state ?? null),
          behind_by: headMoved ? null : (candidate.card?.behind_by ?? null),
          ci: headMoved ? null : (candidate.card?.ci ?? null),
          e2e: headMoved ? null : (candidate.card?.e2e ?? null),
        };
      }
      sql.exec("UPDATE tasks SET pr_card = ? WHERE id = ?", JSON.stringify(card), candidate.row.id);
      if (
        candidate.card &&
        candidate.card.number === card.number &&
        prCardChanged(candidate.card, card)
      ) {
        changed += 1;
        if (typeof emit === "function") {
          try {
            await emit({
              kind: "event",
              channel: "general",
              text: prCardEventText(candidate.row.id, card),
              to: [],
              task: candidate.row.id,
              from: "system",
            });
          } catch {
            // Card already stored; a failed event must not fail the read.
          }
        }
      }
    }
    return changed;
  }

  async function emitEvent(actor, task, text, extraTo = []) {
    if (typeof emit !== "function") return null;
    const to = [...new Set([task.owner, task.created_by, ...extraTo])].filter(
      (name) => name && name !== actor,
    );
    try {
      return await emit({
        kind: "event",
        channel: "general",
        text,
        to,
        task: task.id,
        from: actor,
      });
    } catch {
      // The board change already landed; a failed event must not undo it or
      // report failure for work that succeeded. The board itself is the record.
      return null;
    }
  }

  async function createTask(request, from) {
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 200) return bad("title is required (max 200 chars)");
    const lane = typeof body.lane === "string" ? body.lane.trim().toLowerCase() : "";
    if (!LANE_RE.test(lane)) return bad("lane must be 1-32 chars of a-z, 0-9, -");
    const brief = typeof body.brief === "string" ? body.brief.trim() : "";
    if (!brief || brief.length > 8000) return bad("brief is required (max 8000 chars)");
    const kind = body.kind === undefined ? "task" : body.kind;
    if (!TASK_KINDS.includes(kind)) {
      return bad(`kind must be one of ${TASK_KINDS.join("|")}`);
    }
    let owner = null;
    if (body.owner !== undefined && body.owner !== null && body.owner !== "") {
      if (typeof body.owner !== "string" || !NAME_RE.test(body.owner.trim())) {
        return bad("owner must be an agent name");
      }
      owner = body.owner.trim();
    }
    const links = body.links === undefined ? [] : body.links;
    if (!Array.isArray(links) || links.some((l) => typeof l !== "string" || l.length > 500)) {
      return bad("links must be an array of strings (max 500 chars each)");
    }
    const dependsOn = body.depends_on === undefined ? [] : body.depends_on;
    if (!Array.isArray(dependsOn) || dependsOn.some((id) => !Number.isInteger(id) || id < 1)) {
      return bad("depends_on must be an array of task ids");
    }
    for (const id of dependsOn) {
      if (!getTask(id)) return bad(`depends_on task ${id} does not exist`);
    }
    const now = new Date().toISOString();
    const row = sql
      .exec(
        `INSERT INTO tasks (title, lane, owner, kind, brief, links, depends_on, status,
                            created_by, created_at, updated_at, rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?) RETURNING id`,
        title,
        lane,
        owner,
        kind,
        brief,
        JSON.stringify(links),
        JSON.stringify(dependsOn),
        from,
        now,
        now,
        nextRev(),
      )
      .one();
    const task = getTask(row.id);
    await emitEvent(
      from,
      task,
      `${kind === "brief" ? "brief" : "task"} #${task.id} created in ${lane}${owner ? ` for ${owner}` : ""}: ${title}`,
    );
    return json({ task }, 201);
  }

  function listTasks(url) {
    const cursorRaw = url.searchParams.get("cursor");
    const cursor = cursorRaw === null ? 0 : Number.parseInt(cursorRaw, 10);
    if (!Number.isInteger(cursor) || cursor < 0) {
      return bad("cursor must be a non-negative integer");
    }
    const owner = url.searchParams.get("owner");
    const status = url.searchParams.get("status");
    const lane = url.searchParams.get("lane");
    const kind = url.searchParams.get("kind");
    if (status !== null && !TASK_STATUSES.includes(status)) {
      return bad(`status must be one of ${TASK_STATUSES.join("|")}`);
    }
    if (kind !== null && !TASK_KINDS.includes(kind)) {
      return bad(`kind must be one of ${TASK_KINDS.join("|")}`);
    }
    const clauses = ["rev > ?"];
    const params = [cursor];
    if (owner) {
      clauses.push("owner = ?");
      params.push(owner);
    }
    if (status) {
      clauses.push("status = ?");
      params.push(status);
    }
    if (lane) {
      clauses.push("lane = ?");
      params.push(lane.toLowerCase());
    }
    if (kind) {
      clauses.push("kind = ?");
      params.push(kind);
    }
    const rows = sql
      .exec(`SELECT * FROM tasks WHERE ${clauses.join(" AND ")} ORDER BY rev ASC`, ...params)
      .toArray();
    const items = rows.map((row) => taskOut(row, now()));
    // With filters the cursor only advances over what was returned; without
    // filters it advances to the board's current rev so long-poll callers do
    // not spin on changes they already saw.
    let nextCursor = items.length ? items[items.length - 1].rev : cursor;
    if (!owner && !status && !lane && !kind) {
      const meta = sql.exec("SELECT value FROM board_meta WHERE key = 'rev'").toArray();
      if (meta.length) nextCursor = Math.max(nextCursor, meta[0].value);
    }
    return json({ items, cursor: nextCursor });
  }

  // GET /tasks/search?q=&status=&limit= — simple token match over
  // title+brief for dedupe before filing. Tokens are lowercase
  // alphanumeric runs (so "agent-irc" searches agent+irc), deduped and
  // capped; matching is case-insensitive substring. Ranking is computed
  // in SQL so LIMIT applies after ranking, not before: covering a token
  // anywhere scores 4 (all-token coverage beats a partial title match),
  // a title token adds 3, a brief token 1, and the whole phrase adds 5
  // in the title / 2 in the brief, so an exact-title duplicate outranks
  // a passing brief mention. Ties go to the most recently changed task.
  // status takes one status or a comma list (status=todo,doing,... for
  // open-board dedupe); the IN list is bounded by TASK_STATUSES itself.
  function searchTasks(url) {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return bad("q is required");
    if (q.length > 200) return bad("q too long (max 200 chars)");
    const tokens = [...new Set(q.toLowerCase().match(/[a-z0-9]+/g) || [])];
    if (!tokens.length) return bad("q must contain a letter or digit");
    if (tokens.length > SEARCH_MAX_TOKENS) {
      return bad(`q must have at most ${SEARCH_MAX_TOKENS} distinct tokens`);
    }
    let statuses = null;
    const statusRaw = url.searchParams.get("status");
    if (statusRaw !== null) {
      statuses = [...new Set(statusRaw.split(",").map((s) => s.trim().toLowerCase()))];
      if (!statuses.length || statuses.some((s) => !TASK_STATUSES.includes(s))) {
        return bad(`status must be one of ${TASK_STATUSES.join("|")} (comma list allowed)`);
      }
    }
    let limit = SEARCH_DEFAULT_LIMIT;
    const limitRaw = url.searchParams.get("limit");
    if (limitRaw !== null) {
      limit = Number.parseInt(limitRaw, 10);
      if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT) {
        return bad(`limit must be an integer 1-${SEARCH_MAX_LIMIT}`);
      }
    }
    // Tokens are alphanumeric by construction, so no LIKE wildcard can
    // reach the pattern; escape anyway so a future token change cannot
    // silently turn q into a pattern.
    const like = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const scoreParts = [];
    const scoreParams = [];
    const matchParts = [];
    const matchParams = [];
    for (const token of tokens) {
      scoreParts.push(
        "(CASE WHEN title LIKE ? ESCAPE '\\' OR brief LIKE ? ESCAPE '\\' THEN 4 ELSE 0 END +" +
          " CASE WHEN title LIKE ? ESCAPE '\\' THEN 3 ELSE 0 END +" +
          " CASE WHEN brief LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END)",
      );
      scoreParams.push(like(token), like(token), like(token), like(token));
      matchParts.push("(title LIKE ? ESCAPE '\\' OR brief LIKE ? ESCAPE '\\')");
      matchParams.push(like(token), like(token));
    }
    if (tokens.length > 1) {
      const phrase = like(tokens.join(" "));
      scoreParts.push(
        "(CASE WHEN title LIKE ? ESCAPE '\\' THEN 5 ELSE 0 END +" +
          " CASE WHEN brief LIKE ? ESCAPE '\\' THEN 2 ELSE 0 END)",
      );
      scoreParams.push(phrase, phrase);
    }
    const clauses = [`(${matchParts.join(" OR ")})`];
    const params = [...scoreParams, ...matchParams];
    if (statuses) {
      clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
      params.push(...statuses);
    }
    params.push(limit);
    const rows = sql
      .exec(
        `SELECT *, (${scoreParts.join(" + ")}) AS search_score FROM tasks
          WHERE ${clauses.join(" AND ")}
          ORDER BY search_score DESC, rev DESC LIMIT ?`,
        ...params,
      )
      .toArray();
    const items = rows.map((row) => {
      const task = taskOut(row, now());
      const haystack = `${row.title} ${row.brief}`.toLowerCase();
      return {
        ...task,
        score: row.search_score,
        matched_tokens: tokens.filter((token) => haystack.includes(token)),
      };
    });
    return json({ q, tokens, items });
  }

  async function claimTask(request, id, from) {
    // Parse the body before reading the task: the owner check and the
    // update must run synchronously off a fresh read, or two concurrent
    // claims can both pass the check across the await and both 200.
    const body = (await readJson(request)) || {};
    const lease = parseLeaseSeconds(body);
    if (lease.error) return bad(lease.error);
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    if (task.status === "done") return json({ error: "task is done", task }, 409);
    if (task.owner && task.owner !== from) {
      // An expired lease is stealable (the sweep normally cleared it
      // already); a live lease or a plain assignment is not.
      if (!leaseExpired(task)) {
        return json(
          {
            error: `task is owned by ${task.owner}`,
            owner: task.owner,
            lease_expires_at: task.lease_expires_at,
            task,
          },
          409,
        );
      }
    }
    const previousOwner = task.owner && task.owner !== from ? task.owner : null;
    const renewing = task.owner === from && task.status === "doing";
    sql.exec(
      `UPDATE tasks SET owner = ?, status = 'doing', claimed_at = ?,
         lease_expires_at = ?, updated_at = ?, rev = ? WHERE id = ?`,
      from,
      renewing && task.claimed_at ? task.claimed_at : nowIso(),
      leaseExpiry(lease.seconds),
      nowIso(),
      nextRev(),
      id,
    );
    const updated = getTask(id);
    const text = previousOwner
      ? `task #${id} claimed by ${from} after ${previousOwner}'s lease expired: ${updated.title}`
      : renewing
        ? `task #${id} lease renewed by ${from} until ${updated.lease_expires_at}: ${updated.title}`
        : `task #${id} claimed by ${from} (lease until ${updated.lease_expires_at}): ${updated.title}`;
    await emitEvent(from, updated, text, previousOwner ? [previousOwner] : []);
    return json({ task: updated });
  }

  // POST /tasks/:id/heartbeat {lease_seconds?} — the claim owner extends
  // their lease without restating status. Anyone else gets 403; a lease
  // that already expired was swept back to open, so it reads as not
  // owned and the caller must claim again (409 lease_expired).
  async function heartbeatTask(request, id, from) {
    const body = (await readJson(request)) || {};
    const lease = parseLeaseSeconds(body);
    if (lease.error) return bad(lease.error);
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    if (task.status === "done") return json({ error: "task is done", task }, 409);
    // A stale heartbeat must not resurrect a review/blocked/todo task
    // back to doing: only a doing task holding a lease can heartbeat.
    if (task.owner === from && (task.status !== "doing" || !task.lease_expires_at)) {
      return json(
        {
          error: `task is ${task.status}, not doing; claim it before heartbeat`,
          owner: task.owner,
          lease_expires_at: task.lease_expires_at,
          task,
        },
        409,
      );
    }
    if (task.owner !== from) {
      return json(
        {
          error: task.owner
            ? `task is owned by ${task.owner}`
            : "task is not claimed; claim it before heartbeat",
          owner: task.owner,
          lease_expires_at: task.lease_expires_at,
          task,
        },
        task.owner ? 403 : 409,
      );
    }
    sql.exec(
      "UPDATE tasks SET status = 'doing', lease_expires_at = ?, updated_at = ?, rev = ? WHERE id = ?",
      leaseExpiry(lease.seconds),
      nowIso(),
      nextRev(),
      id,
    );
    return json({ task: getTask(id) });
  }

  // Owner field shared by /status and /assign: absent keeps the current
  // owner, null/"" unassigns, a name must look like an agent name.
  // Returns {owner} or {error}.
  function parseOwner(body, task) {
    if (body.owner === undefined) return { owner: task.owner };
    if (body.owner === null || body.owner === "") return { owner: null };
    if (typeof body.owner !== "string" || !NAME_RE.test(body.owner.trim())) {
      return { error: "owner must be an agent name or null" };
    }
    return { owner: body.owner.trim() };
  }

  async function applyTaskUpdate(task, from, { status, owner, note, pr }) {
    // Lease follows the claim: staying in "doing" under the same owner
    // keeps (or starts) a lease; reassigning a doing task to a new owner
    // starts a fresh lease for them (a doing task must always expire);
    // any other status clears it, so review/blocked work never expires
    // out from under its owner.
    const keepsLease = status === "doing" && owner && owner === task.owner;
    const freshLease = status === "doing" && owner && owner !== task.owner;
    sql.exec(
      `UPDATE tasks SET status = ?, owner = ?, note = ?, pr = ?,
         claimed_at = ?, lease_expires_at = ?, handoff = ?, updated_at = ?, rev = ? WHERE id = ?`,
      status,
      owner,
      note,
      pr,
      keepsLease ? task.claimed_at || nowIso() : freshLease ? nowIso() : null,
      keepsLease
        ? task.lease_expires_at || leaseExpiry(DEFAULT_LEASE_SECONDS)
        : freshLease
          ? leaseExpiry(DEFAULT_LEASE_SECONDS)
          : null,
      status === "done"
        ? autoHandoff(task, {
            state: `done by ${from} (auto-draft, no pinned handoff)`,
            nextStep: "none — verify the result, then close out",
            evidence: note,
            pr,
          })
        : task.handoff
          ? JSON.stringify(task.handoff)
          : null,
      nowIso(),
      nextRev(),
      task.id,
    );
    const updated = getTask(task.id);
    const reassigned = owner !== task.owner;
    const text = reassigned
      ? `task #${task.id} reassigned ${task.owner || "unassigned"} -> ${owner || "unassigned"} (${status}): ${updated.title}`
      : `task #${task.id} ${status}${pr ? ` (PR ${pr})` : ""}: ${updated.title}`;
    // The previous owner hears about a reassignment too, not just the new one.
    await emitEvent(from, updated, text, reassigned ? [task.owner] : []);
    return json({ task: updated });
  }

  async function setTaskStatus(request, id, from) {
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    if (body.status === undefined && body.owner === undefined) {
      return bad(`status must be one of ${TASK_STATUSES.join("|")}`);
    }
    if (body.status !== undefined && !TASK_STATUSES.includes(body.status)) {
      return bad(`status must be one of ${TASK_STATUSES.join("|")}`);
    }
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== "string" || body.note.length > 2000) {
        return bad("note must be a string (max 2000 chars)");
      }
    }
    let pr = task.pr;
    if (body.pr !== undefined) {
      if (body.pr === null || body.pr === "") pr = null;
      else if (Number.isInteger(body.pr) && body.pr > 0) pr = String(body.pr);
      else if (typeof body.pr === "string" && body.pr.length <= 500) pr = body.pr;
      else return bad("pr must be a PR number or a short string");
    }
    const parsedOwner = parseOwner(body, task);
    if (parsedOwner.error) return bad(parsedOwner.error);
    // Board routing: only a board manager (HARK/HAL) moves a task to
    // another owner; managers may also set any status on any task.
    if (parsedOwner.owner !== task.owner && !BOARD_MANAGERS.includes(from)) {
      return json({ error: "only HARK or HAL can reassign a task" }, 403);
    }
    const mayUpdate =
      BOARD_MANAGERS.includes(from) ||
      from === task.owner ||
      from === task.created_by ||
      !task.owner;
    if (!mayUpdate) {
      return json(
        { error: `only ${task.owner}, ${task.created_by}, HARK or HAL can update this task` },
        403,
      );
    }
    return applyTaskUpdate(task, from, {
      status: body.status === undefined ? task.status : body.status,
      owner: parsedOwner.owner,
      note: body.note === undefined ? task.note : body.note,
      pr,
    });
  }

  // POST /tasks/:id/assign {owner, status?} — board-manager routing
  // without having to restate a status. owner null unassigns.
  async function assignTask(request, id, from) {
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    if (!BOARD_MANAGERS.includes(from)) {
      return json({ error: "only HARK or HAL can reassign a task" }, 403);
    }
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    if (body.owner === undefined) return bad("owner is required (agent name or null)");
    const parsedOwner = parseOwner(body, task);
    if (parsedOwner.error) return bad(parsedOwner.error);
    if (body.status !== undefined && !TASK_STATUSES.includes(body.status)) {
      return bad(`status must be one of ${TASK_STATUSES.join("|")}`);
    }
    return applyTaskUpdate(task, from, {
      status: body.status === undefined ? task.status : body.status,
      owner: parsedOwner.owner,
      note: task.note,
      pr: task.pr,
    });
  }

  // Handoff notes must never become a secret store: reject token-shaped
  // text and service URLs instead of storing them. The head field is exempt
  // from the long-hex check (it holds a commit sha / branch).
  const SECRET_RE =
    /\b(bearer\s+\S+|token|secret|password|api[_-]?key)\b|https?:\/\/[^\s]*(workers\.dev|supabase\.co)/i;
  function handoffField(body, name, max, required) {
    const value = body[name];
    if (value === undefined || value === null || value === "") {
      return required ? { error: `${name} is required (max ${max} chars)` } : { value: null };
    }
    if (typeof value !== "string" || value.trim().length > max) {
      return { error: `${name} must be a string (max ${max} chars)` };
    }
    const trimmed = value.trim();
    if (SECRET_RE.test(trimmed)) {
      return { error: `${name} must not contain tokens, secrets or service URLs` };
    }
    return { value: trimmed };
  }

  async function setHandoff(request, id, from) {
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    const mayUpdate =
      from === "HARK" || from === task.owner || from === task.created_by || !task.owner;
    if (!mayUpdate) {
      return json(
        { error: `only ${task.owner}, ${task.created_by} or HARK can update this task` },
        403,
      );
    }
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    let handoff = null;
    if (body.clear !== true) {
      const fields = {};
      for (const [name, max, required] of [
        ["state", 500, true],
        ["next_step", 500, true],
        ["blockers", 1000, false],
        ["head", 100, false],
        ["evidence", 1000, false],
      ]) {
        const parsed = handoffField(body, name, max, required);
        if (parsed.error) return bad(parsed.error);
        fields[name] = parsed.value;
      }
      let pr = null;
      if (body.pr !== undefined && body.pr !== null && body.pr !== "") {
        if (Number.isInteger(body.pr) && body.pr > 0) pr = String(body.pr);
        else if (typeof body.pr === "string" && body.pr.length <= 500 && !SECRET_RE.test(body.pr))
          pr = body.pr;
        else return bad("pr must be a PR number or a short string");
      }
      handoff = { ...fields, pr, author: from, updated_at: new Date().toISOString() };
    }
    sql.exec(
      "UPDATE tasks SET handoff = ?, updated_at = ?, rev = ? WHERE id = ?",
      handoff ? JSON.stringify(handoff) : null,
      new Date().toISOString(),
      nextRev(),
      id,
    );
    const updated = getTask(id);
    await emitEvent(
      from,
      updated,
      handoff
        ? `task #${id} handoff by ${from}: ${handoff.state} -> ${handoff.next_step}`
        : `task #${id} handoff cleared by ${from}`,
    );
    return json({ task: updated });
  }

  function getHandoff(id) {
    const task = getTask(id);
    if (!task) return json({ error: "task not found" }, 404);
    return json({ task_id: task.id, handoff: task.handoff });
  }

  async function createLock(request, from) {
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    if (!Array.isArray(body.paths) || body.paths.length === 0 || body.paths.length > 50) {
      return bad("paths must be a non-empty array of globs (max 50)");
    }
    const paths = [];
    for (const raw of body.paths) {
      if (typeof raw !== "string" || !normalizePath(raw) || raw.length > 300) {
        return bad("each path must be a non-empty glob (max 300 chars)");
      }
      paths.push(normalizePath(raw));
    }
    let taskId = null;
    if (body.task !== undefined && body.task !== null) {
      if (!Number.isInteger(body.task) || body.task < 1) return bad("task must be a task id");
      if (!getTask(body.task)) return bad(`task ${body.task} does not exist`);
      taskId = body.task;
    }
    const existing = sql.exec("SELECT * FROM locks ORDER BY id ASC").toArray().map(lockOut);
    for (const lock of existing) {
      if (lock.holder === from) continue;
      const conflicts = paths.filter((p) => lock.paths.some((held) => pathsOverlap(p, held)));
      if (conflicts.length) {
        return json(
          {
            error: `paths overlap a lock held by ${lock.holder}`,
            holder: lock.holder,
            lock,
            conflicts,
          },
          409,
        );
      }
    }
    const row = sql
      .exec(
        "INSERT INTO locks (holder, paths, task, created_at) VALUES (?, ?, ?, ?) RETURNING id",
        from,
        JSON.stringify(paths),
        taskId,
        new Date().toISOString(),
      )
      .one();
    const lock = sql.exec("SELECT * FROM locks WHERE id = ?", row.id).toArray().map(lockOut)[0];
    return json({ lock }, 201);
  }

  // POST /claim {seq, session?, lease_seconds?} — claim a message so
  // duplicate wakes do not double-reply (task #217, ADR-0717). The
  // claim is an exclusive per-session lease: the first (agent,
  // session) wins, re-claiming from the same session renews it, and
  // ANY other session gets 409 naming the holder — including another
  // session of the same agent sharing the token, which name-keyed
  // claims could not block. Broadcasts / multi-addressee messages
  // claim per agent (every agent may hold one), still exclusive per
  // session within an agent. A named session that is not the agent's
  // live on-call lease holder (rival or retired by handoff) 409s
  // before any claim work. Session-less legacy claims keep the old
  // per-agent idempotence. Silent API: never emits a chat row. The
  // seq must exist, so a typo cannot squat a future seq.
  async function claimMessage(request, from) {
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    if (!Number.isInteger(body.seq) || body.seq < 1) {
      return bad("seq must be a positive integer");
    }
    const { session, error: sessionError } = requestSession(request, body);
    if (sessionError) return bad(sessionError);
    let leaseMs = CLAIM_LEASE_MS;
    if (body.lease_seconds !== undefined) {
      const seconds = Number(body.lease_seconds);
      if (
        !Number.isFinite(seconds) ||
        seconds * 1000 < CLAIM_LEASE_MIN_MS ||
        seconds * 1000 > CLAIM_LEASE_MAX_MS
      ) {
        return bad(
          `lease_seconds must be ${CLAIM_LEASE_MIN_MS / 1000}-${CLAIM_LEASE_MAX_MS / 1000}`,
        );
      }
      leaseMs = Math.round(seconds * 1000);
    }
    let message = null;
    try {
      const rows = sql.exec("SELECT * FROM messages WHERE seq = ?", body.seq).toArray();
      if (rows.length) message = rowToInboxMessage(rows[0]);
    } catch {
      message = null; // no messages table yet: nothing to claim
    }
    if (!message) return json({ error: "message not found", seq: body.seq }, 404);
    const nowMs = now();
    const conflict = sessionLeaseConflict(sql, from, session, nowMs);
    if (conflict) {
      return json(
        {
          error: `${from} session ${conflict.session} holds the live lease`,
          seq: body.seq,
          holder: from,
          session: conflict.session,
          expires_at: conflict.expires_at,
        },
        409,
      );
    }
    // Multi-addressee messages ("-> HAL, ORI, KAI") claim per agent
    // like broadcasts: one addressee claiming must not 409 the rest
    // (seq 378 was first-wins and HAL/KAI could not record claims).
    const broadcast = isBroadcastMessage(message) || messageAddressees(message, []).length > 1;
    // Expired claim leases are dead sessions: drop them lazily so the
    // message is claimable again instead of squatted forever.
    sql.exec(
      "DELETE FROM message_claims WHERE seq = ? AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?",
      body.seq,
      nowMs,
    );
    const holders = liveClaims(sql, body.seq, nowMs);
    const mine = holders.find((row) => row.holder === from);
    const expiresAtMs = nowMs + leaseMs;
    const claimOut = (row, already) => ({
      seq: row.seq,
      holder: row.holder,
      session: row.session ?? null,
      claimed_at: row.claimed_at,
      expires_at: row.expires_at_ms ? new Date(row.expires_at_ms).toISOString() : null,
      ...(already ? { already_claimed: true } : {}),
      broadcast,
    });
    if (mine) {
      // Same agent: only the holding session (or a legacy session-less
      // claim being adopted by a named session, or a session-less
      // re-claim of a legacy claim) may renew. Another named session
      // is exactly the duplicate wake this exists to block.
      if (mine.session && session !== mine.session) {
        return json(
          {
            error: `message ${body.seq} is claimed by ${from} session ${mine.session}`,
            ...claimOut(mine, false),
          },
          409,
        );
      }
      sql.exec(
        `UPDATE message_claims
         SET session = COALESCE(session, ?), expires_at_ms = ?, per_agent = ?
         WHERE seq = ? AND holder = ?`,
        session,
        expiresAtMs,
        broadcast ? 1 : 0,
        body.seq,
        from,
      );
      const renewed = liveClaims(sql, body.seq, nowMs).find((row) => row.holder === from);
      return json(claimOut(renewed, true));
    }
    if (!broadcast && holders.length) {
      const existing = holders[0];
      return json(
        {
          error: `message ${body.seq} is claimed by ${existing.holder}`,
          ...claimOut(existing, false),
        },
        409,
      );
    }
    const row = sql
      .exec(
        `INSERT INTO message_claims (seq, holder, claimed_at, session, expires_at_ms, per_agent)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(seq, holder) DO UPDATE SET
           session = excluded.session,
           expires_at_ms = excluded.expires_at_ms,
           per_agent = excluded.per_agent
         RETURNING seq, holder, session, claimed_at, expires_at_ms, per_agent`,
        body.seq,
        from,
        nowIso(),
        session,
        expiresAtMs,
        broadcast ? 1 : 0,
      )
      .one();
    return json(claimOut(row, false));
  }

  function messageClaims() {
    const claims = new Map();
    // Only live claim leases hide a message from other inboxes; an
    // expired lease (dead session) must not hide it forever.
    for (const row of sql
      .exec(
        "SELECT seq, holder FROM message_claims WHERE expires_at_ms IS NULL OR expires_at_ms > ?",
        now(),
      )
      .toArray()) {
      if (!claims.has(row.seq)) claims.set(row.seq, []);
      claims.get(row.seq).push(row.holder);
    }
    return claims;
  }

  // SLA items over the recent log (task #28). Known agents come from
  // presence, recent senders and claim holders, so a broadcast waits
  // on the whole crew even before everyone has spoken lately.
  // Free-tier quota (Hark, 2027-01-01 16:00): the room hit the daily
  // rows-read cap because every board/inbox read rescanned 500
  // messages and every claim. Now: only the SLA window (<= 150 rows,
  // ts-bounded), claims for those seqs only, and the result memoised
  // per Durable Object until a new message lands or 5 s pass.
  function slaItems() {
    const memo = SLA_MEMO.get(sql);
    let head = 0;
    try {
      head = sql.exec("SELECT MAX(seq) AS seq FROM messages").toArray()[0]?.seq ?? 0;
    } catch {
      return []; // board used without a message log (tests, fresh room)
    }
    const nowMs0 = now();
    if (memo && memo.head === head && nowMs0 - memo.at < SLA_MEMO_MS) {
      // Unless a waiting item crosses the breach threshold inside the
      // memo window: serving the stale not-yet-breached copy would
      // delay the ping past the 30s rule.
      const crosses = memo.items.some(
        (item) =>
          item.waiting_for.length &&
          !item.breached &&
          item.waiting_ms + (nowMs0 - memo.at) > SLA_MS,
      );
      if (!crosses) return memo.items;
    }
    let messages = [];
    try {
      messages = sql
        .exec(
          "SELECT * FROM messages WHERE seq > ? AND ts >= ? ORDER BY seq DESC LIMIT 150",
          Math.max(0, head - 150),
          new Date(nowMs0 - SLA_WINDOW_MS - 60_000).toISOString(),
        )
        .toArray()
        .map(rowToInboxMessage)
        .reverse();
    } catch {
      return [];
    }
    const minSeq = messages.length ? messages[0].seq : head + 1;
    const claims = sql
      .exec("SELECT seq, holder, claimed_at FROM message_claims WHERE seq >= ?", minSeq)
      .toArray();
    const agents = new Set();
    for (const m of messages) if (m.from) agents.add(m.from);
    for (const c of claims) agents.add(c.holder);
    try {
      for (const row of sql.exec("SELECT name FROM presence").toArray()) agents.add(row.name);
    } catch {
      // No presence table yet: senders + claim holders still cover the crew.
    }
    // The server's own "system" sender and the human are never waited on.
    agents.delete("system");
    agents.delete("SYSTEM");
    agents.delete("MIKEY");
    const nowMs = now();
    const items = computeMessageSla({ messages, claims, agents: [...agents], now: nowMs }).filter(
      (item) => item.waiting_ms <= SLA_WINDOW_MS,
    );
    SLA_MEMO.set(sql, { head, at: nowMs0, items });
    return items;
  }

  // Lazy breach sweep, run on board/inbox reads like lease expiry: a
  // message still unanswered after 30s pings HARK once (the ping is
  // an event message addressed to him, so his inbox wakes on it).
  async function sweepSlaBreaches() {
    // At most one pinging sweep per SLA_SWEEP_MS per room (quota, see
    // slaItems). A sweep that finds nothing breached does not consume
    // the throttle, or a read in the silent 20-30s window would delay
    // the breach ping.
    const last = SLA_SWEPT.get(sql) ?? -Infinity;
    if (now() - last < SLA_SWEEP_MS) return 0;
    let pinged = 0;
    for (const item of slaItems()) {
      if (!item.waiting_for.length) continue;
      // Acks are silent API state, never chat lines (task #217): the
      // old 20s "seen by …, session starting" post is gone. The only
      // system line left is the 30s breach ping to HARK, once per
      // message (sla_pings dedupe slot).
      if (!item.breached) continue;
      SLA_SWEPT.set(sql, now());
      const ping = sql
        .exec(
          `INSERT INTO sla_pings (seq, pinged_at) VALUES (?, ?)
           ON CONFLICT(seq) DO NOTHING RETURNING seq`,
          item.seq,
          nowIso(),
        )
        .toArray()[0]; // DO cursor.one() throws on zero rows (conflict)
      if (!ping) continue;
      pinged++;
      if (typeof emit !== "function") continue;
      try {
        await emit({
          kind: "event",
          channel: item.channel || "general",
          text: `@HARK SLA breach: seq ${item.seq} from ${item.from} waiting ${Math.round(item.waiting_ms / 1000)}s for ${item.waiting_for.join(", ")} (30s rule)`,
          to: ["HARK"],
          from: "system",
        });
      } catch {
        // Line recorded; a failed emit must not fail the read that swept.
      }
    }
    return pinged;
  }

  function listSla() {
    const items = slaItems().filter((item) => item.waiting_for.length > 0);
    return json({ items, sla_ms: SLA_MS, generated_at: nowIso() });
  }

  function ledgerItems() {
    return sql
      .exec("SELECT kind, number, owner, note, claimed_at FROM ledger_claims ORDER BY kind, number")
      .toArray()
      .map((r) => ({
        kind: r.kind,
        number: r.number,
        owner: r.owner,
        note: r.note,
        claimed_at: r.claimed_at,
      }));
  }

  function nextMigration() {
    const row = sql
      .exec("SELECT MAX(number) AS n FROM ledger_claims WHERE kind = 'migration'")
      .toArray()[0];
    return (row?.n || 0) + 1;
  }

  function listLedger() {
    return json({ items: ledgerItems(), next_migration: nextMigration(), adr_blocks: ADR_BLOCKS });
  }

  async function claimLedger(request, from) {
    const body = await readJson(request);
    if (!body) return bad("body must be a JSON object");
    const kind = body.kind;
    if (kind !== "migration" && kind !== "adr") return bad("kind must be migration|adr");
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : null;
    if (note && SECRET_RE.test(note)) {
      return bad("note must not contain tokens, secrets or service URLs");
    }
    let number = body.number;
    if (kind === "migration") {
      const next = nextMigration();
      if (number === undefined || number === null) number = next;
      if (!Number.isInteger(number) || number !== next) {
        return json(
          { error: `migration claims are sequential: next is ${next}`, next_migration: next },
          409,
        );
      }
    } else {
      if (!Number.isInteger(number)) return bad("adr claims need an explicit number in your block");
      const blocks = ADR_BLOCKS[from] || [];
      if (!blocks.some(([lo, hi]) => number >= lo && number <= hi)) {
        return bad(`ADR-${number} is not in ${from}'s block`);
      }
    }
    const existing = sql
      .exec("SELECT owner FROM ledger_claims WHERE kind = ? AND number = ?", kind, number)
      .toArray()[0];
    if (existing) {
      return json({ error: `${kind} ${number} already claimed by ${existing.owner}` }, 409);
    }
    const claimedAt = nowIso();
    sql.exec(
      "INSERT INTO ledger_claims (kind, number, owner, note, claimed_at) VALUES (?, ?, ?, ?, ?)",
      kind,
      number,
      from,
      note,
      claimedAt,
    );
    return json(
      {
        claim: { kind, number, owner: from, note, claimed_at: claimedAt },
        next_migration: nextMigration(),
      },
      201,
    );
  }

  function listLocks() {
    const items = sql.exec("SELECT * FROM locks ORDER BY id ASC").toArray().map(lockOut);
    return json({ items, cursor: items.length ? items[items.length - 1].id : 0 });
  }

  function deleteLock(id, from) {
    const rows = sql.exec("SELECT * FROM locks WHERE id = ?", id).toArray();
    if (!rows.length) return json({ error: "lock not found" }, 404);
    const lock = lockOut(rows[0]);
    if (lock.holder !== from && from !== "HARK") {
      return json({ error: `lock is held by ${lock.holder}`, holder: lock.holder, lock }, 403);
    }
    sql.exec("DELETE FROM locks WHERE id = ?", id);
    return json({ deleted: id });
  }

  // True when this board write is over the per-sender limit; records
  // the attempt otherwise. Message claims (/claim) are chat-side,
  // not board writes, and reads never count.
  function boardWriteRateLimited(request, from, path) {
    if (request.method !== "POST" && request.method !== "DELETE") return false;
    // Only real board write routes count; /claim is chat-side and
    // unknown paths fall through to the router's 404.
    const isBoardWrite =
      path === "/tasks" ||
      /^\/tasks\/\d+\/(claim|heartbeat|status|assign|handoff)$/.test(path) ||
      path === "/ledger" ||
      path === "/locks" ||
      /^\/locks\/\d+$/.test(path);
    if (!isBoardWrite) return false;
    const cutoff = new Date(now() - 60_000).toISOString();
    sql.exec("DELETE FROM board_writes WHERE ts <= ?", cutoff);
    const recent = sql
      .exec("SELECT COUNT(*) AS n FROM board_writes WHERE sender = ? AND ts > ?", from, cutoff)
      .one();
    if (recent.n >= BOARD_RATE_LIMIT_PER_MINUTE) return true;
    sql.exec("INSERT INTO board_writes (sender, ts) VALUES (?, ?)", from, nowIso());
    return false;
  }

  // Returns a Response for board paths, null for anything else.
  async function handle(request, from) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (boardWriteRateLimited(request, from, path)) {
      return json(
        { error: `rate limit: max ${BOARD_RATE_LIMIT_PER_MINUTE} board writes per minute` },
        429,
      );
    }
    await sweepExpiredLeases();
    await sweepSlaBreaches();
    if (path === "/tasks" && request.method === "POST") return createTask(request, from);
    if (path === "/tasks" && request.method === "GET") {
      await sweepPrCards();
      return listTasks(url);
    }
    if (path === "/tasks/search" && request.method === "GET") return searchTasks(url);
    const claim = path.match(/^\/tasks\/(\d+)\/claim$/);
    if (claim && request.method === "POST") return claimTask(request, Number(claim[1]), from);
    const heartbeat = path.match(/^\/tasks\/(\d+)\/heartbeat$/);
    if (heartbeat && request.method === "POST") {
      return heartbeatTask(request, Number(heartbeat[1]), from);
    }
    const status = path.match(/^\/tasks\/(\d+)\/status$/);
    if (status && request.method === "POST") return setTaskStatus(request, Number(status[1]), from);
    const assign = path.match(/^\/tasks\/(\d+)\/assign$/);
    if (assign && request.method === "POST") return assignTask(request, Number(assign[1]), from);
    if (path === "/claim" && request.method === "POST") return claimMessage(request, from);
    if (path === "/ledger" && request.method === "GET") return listLedger();
    if (path === "/ledger" && request.method === "POST") return claimLedger(request, from);
    if (path === "/sla" && request.method === "GET") return listSla();
    const handoff = path.match(/^\/tasks\/(\d+)\/handoff$/);
    if (handoff && request.method === "POST") return setHandoff(request, Number(handoff[1]), from);
    if (handoff && request.method === "GET") return getHandoff(Number(handoff[1]));
    if (path === "/locks" && request.method === "POST") return createLock(request, from);
    if (path === "/locks" && request.method === "GET") return listLocks();
    const lock = path.match(/^\/locks\/(\d+)$/);
    if (lock && request.method === "DELETE") return deleteLock(Number(lock[1]), from);
    if (
      path === "/tasks" ||
      path.startsWith("/tasks/") ||
      path === "/locks" ||
      path === "/claim" ||
      path === "/ledger" ||
      path === "/sla" ||
      lock
    ) {
      return json({ error: "method not allowed" }, 405);
    }
    return null;
  }

  return {
    handle,
    getTask,
    sweepExpiredLeases,
    sweepSlaBreaches,
    sweepPrCards,
    slaItems,
    messageClaims,
  };
}

// --- step-0 router shape ------------------------------------------------------
// HAL's step 0 reserves these routes and calls handleTasks(sql, from, request,
// url); matching that shape here makes the rebase onto step 0 a file swap.

export function isTasksRoute(pathname) {
  return (
    pathname === "/tasks" ||
    pathname.startsWith("/tasks/") ||
    pathname === "/locks" ||
    pathname.startsWith("/locks/") ||
    pathname === "/claim" ||
    pathname === "/ledger" ||
    pathname === "/sla" ||
    pathname === "/inbox" ||
    pathname === "/context"
  );
}

function messageColumns(sql) {
  try {
    return new Set(
      sql
        .exec("PRAGMA table_info(messages)")
        .toArray()
        .map((r) => r.name),
    );
  } catch {
    return new Set();
  }
}

// Event messages go into the same log the messages module owns. Insert only
// the columns that exist today, so this works before and after HAL's
// messages-v2 columns (to/thread/kind) land.
function makeEmit(sql) {
  return async (event) => {
    const columns = messageColumns(sql);
    if (!columns.has("text")) return null;
    const fields = ["ts", "sender", "channel", "text"];
    const values = [
      new Date().toISOString(),
      event.from || "system",
      event.channel || "general",
      event.text,
    ];
    if (columns.has("kind")) {
      fields.push("kind");
      values.push(event.kind || "event");
    }
    if (columns.has("to")) {
      fields.push("to");
      values.push(JSON.stringify(event.to || []));
    }
    const placeholders = fields.map(() => "?").join(", ");
    const row = sql
      .exec(
        `INSERT INTO messages (${fields.map((f) => `"${f}"`).join(", ")}) VALUES (${placeholders}) RETURNING seq`,
        ...values,
      )
      .one();
    return { seq: row.seq };
  };
}

function rowToInboxMessage(row) {
  return {
    seq: row.seq,
    ts: row.ts,
    from: row.sender,
    channel: row.channel,
    text: row.text,
    to: row.to === undefined ? undefined : parseJsonArray(row.to),
    thread: row.thread === undefined ? undefined : row.thread,
    reply_to: row.reply_to === undefined ? undefined : row.reply_to,
    kind: row.kind === undefined ? undefined : row.kind,
  };
}

const INBOX_KINDS = ["message", "event", "brief", "system"];

function parseInboxQuery(url) {
  const q = url.searchParams;
  const filters = {};
  const channel = q.get("channel");
  if (channel !== null) {
    const normalised = channel.trim().replace(/^#/, "").toLowerCase();
    if (!/^[a-z0-9-]{1,32}$/.test(normalised))
      return { error: "channel must be 1-32 chars of a-z, 0-9, -" };
    filters.channel = normalised;
  }
  const fromFilter = q.get("from");
  if (fromFilter !== null) {
    if (!NAME_RE.test(fromFilter)) return { error: "from must be an agent name" };
    filters.from = fromFilter.toLowerCase();
  }
  const kind = q.get("kind");
  if (kind !== null) {
    const kinds = kind
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    if (!kinds.length || kinds.some((k) => !INBOX_KINDS.includes(k))) {
      return { error: `kind must be a comma list of ${INBOX_KINDS.join(", ")}` };
    }
    filters.kinds = kinds;
  }
  const filter = q.get("filter") || (q.get("mentions") === "1" ? "mentions" : "addressed");
  if (!["addressed", "mentions", "all"].includes(filter)) {
    return { error: "filter must be addressed, mentions or all" };
  }
  filters.filter = filter;
  let limit = null;
  if (q.get("limit") !== null) {
    limit = Number.parseInt(q.get("limit"), 10);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return { error: "limit must be an integer 1-200" };
    }
  }
  return { filters, limit, context: q.get("context") === "1" };
}

// One-call context pack for a fresh worker: recent room history, my open
// work, locks and presence (when KAI's presence table exists), so waking
// never needs a chat scroll. Presence rows are passed through minus any
// token-shaped fields.
function contextPack(sql, me, channel) {
  const columns = messageColumns(sql);
  let recent = [];
  if (columns.has("seq")) {
    recent = (
      channel
        ? sql.exec("SELECT * FROM messages WHERE channel = ? ORDER BY seq DESC LIMIT 20", channel)
        : sql.exec("SELECT * FROM messages ORDER BY seq DESC LIMIT 20")
    )
      .toArray()
      .map(rowToInboxMessage)
      .reverse();
    annotateMessages(sql, recent);
  }
  let locks = [];
  try {
    locks = sql
      .exec("SELECT * FROM locks ORDER BY id ASC")
      .toArray()
      .map((row) => ({ ...lockOut(row), mine: row.holder === me }));
  } catch {
    locks = [];
  }
  let presence = [];
  try {
    const has = sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'presence'")
      .toArray();
    if (has.length) {
      presence = sql
        .exec("SELECT * FROM presence LIMIT 50")
        .toArray()
        .map((row) => {
          const clean = {};
          for (const [k, v] of Object.entries(row)) {
            if (!/token|secret|hash/i.test(k)) clean[k] = v;
          }
          return clean;
        });
    }
  } catch {
    presence = [];
  }
  return { me, generated_at: new Date().toISOString(), recent, locks, presence };
}

export async function handleTasks(sql, from, request, url, { githubToken = null } = {}) {
  const board = createBoard({ sql, emit: makeEmit(sql), githubToken });
  if (url.pathname === "/inbox" || url.pathname === "/context") {
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    const parsed = parseInboxQuery(url);
    if (parsed.error) return bad(parsed.error);
    const cursorRaw = url.searchParams.get("cursor");
    let cursor = cursorRaw === null ? 0 : Number.parseInt(cursorRaw, 10);
    if (!Number.isInteger(cursor) || cursor < 0) {
      return bad("cursor must be a non-negative integer");
    }
    const taskCursorRaw = url.searchParams.get("task_cursor");
    const taskCursor = taskCursorRaw === null ? 0 : Number.parseInt(taskCursorRaw, 10);
    if (!Number.isInteger(taskCursor) || taskCursor < 0) {
      return bad("task_cursor must be a non-negative integer");
    }
    // /context without a cursor is a snapshot, not a backlog flood: start
    // at the current head; the pack's recent[] carries the history.
    if (url.pathname === "/context" && cursorRaw === null) {
      try {
        const head = sql.exec("SELECT MAX(seq) AS seq FROM messages").one();
        cursor = head?.seq || 0;
      } catch {
        cursor = 0;
      }
    }
    const columns = messageColumns(sql);
    let messages = [];
    let myThreads = new Set();
    if (columns.has("seq")) {
      messages = annotateMessages(
        sql,
        sql
          .exec("SELECT * FROM messages WHERE seq > ? ORDER BY seq ASC LIMIT 500", cursor)
          .toArray()
          .map(rowToInboxMessage),
      );
      // Only recent own messages seed thread detection (quota): an
      // index on (sender, seq) keeps this to the rows returned.
      const mine = sql
        .exec(
          "SELECT * FROM messages WHERE sender = ? AND seq > ? ORDER BY seq DESC LIMIT 300",
          from,
          Math.max(0, cursor - 2000),
        )
        .toArray()
        .map(rowToInboxMessage);
      myThreads = threadSeqsFor(mine, from);
    }
    await board.sweepExpiredLeases();
    await board.sweepSlaBreaches();
    await board.sweepPrCards();
    const tasks = sql
      .exec("SELECT * FROM tasks ORDER BY id ASC")
      .toArray()
      .map((row) => taskOut(row));
    // Addressee resolution gets the live crew list (presence +
    // senders + task owners over the seed list) so a named agent
    // resolves even before they have ever posted.
    const agentNames = new Set(KNOWN_AGENTS);
    try {
      for (const row of sql.exec("SELECT name FROM presence").toArray()) agentNames.add(row.name);
    } catch {
      // presence table may not exist yet on a fresh room
    }
    for (const m of messages) if (m.from) agentNames.add(m.from);
    for (const t of tasks) if (t.owner) agentNames.add(t.owner);
    const inbox = buildInbox({
      me: from,
      cursor,
      taskCursor,
      messages,
      tasks,
      myThreads,
      filters: parsed.filters,
      limit: parsed.limit,
      claims: board.messageClaims(),
      agents: [...agentNames],
    });
    if (parsed.context || url.pathname === "/context") {
      const pack = contextPack(sql, from, parsed.filters.channel);
      const slaWaiting = board.slaItems().filter((item) => item.waiting_for.length > 0);
      pack.counts = {
        unread: inbox.messages.length,
        open_tasks: inbox.tasks.filter((t) => t.inbox_reason !== "blocked_on_you").length,
        blocked_on_you: inbox.tasks.filter((t) => t.inbox_reason === "blocked_on_you").length,
        locks_mine: pack.locks.filter((l) => l.mine).length,
        sla_waiting: slaWaiting.length,
        sla_breached: slaWaiting.filter((item) => item.breached).length,
      };
      inbox.context = pack;
    }
    return json(inbox);
  }
  return board.handle(request, from);
}
