// agent-irc long-poll waiters (KAI slice of the v2 contract, ADR-0567).
//
// One Waiters instance lives in the Durable Object's memory. List
// endpoints that accept `wait` (/since, /inbox, /tasks) call longPoll()
// with a `check` function that reads current state; writers call
// notify(topic) after a change so parked requests return the moment
// something new arrives instead of busy-looping or polling on a timer.
//
// Topics: "messages" (POST /msg, redact), "tasks" (task create/claim/
// status, lock change), "presence" (heartbeat). /inbox waits on
// ["messages", "tasks"].
//
// Router wiring (src/index.js, done):
//   const waiters = new Waiters(); // one per Room instance
//   // after inserting a message:  waiters.notify("messages");
//   // after any task/lock change: waiters.notify("tasks");
//   // GET /since?cursor&channel&wait=25:
//   const result = await longPoll({
//     waiters, topics: ["messages"],
//     waitSeconds: parseWaitSeconds(url.searchParams.get("wait")),
//     check: () => listSince(sql, cursor, channel), // { items, cursor }
//   });
//   return json(result);

export const MAX_WAIT_SECONDS = 25;

/** Parse a `wait` query value: integer seconds, clamped to 0..25. */
export function parseWaitSeconds(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_WAIT_SECONDS, Math.floor(n));
}

export class Waiters {
  #parked = new Set();

  /** Number of requests currently parked (for tests / health). */
  get size() {
    return this.#parked.size;
  }

  /**
   * Park until notify() fires for one of `topics` or `timeoutMs`
   * elapses. Resolves true when woken by a notify, false on timeout.
   * Always cleans up its own entry and timer.
   */
  wait(topics, timeoutMs) {
    const wanted = new Set(Array.isArray(topics) ? topics : [topics]);
    if (timeoutMs <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const entry = { wanted, resolve, timer: null };
      entry.timer = setTimeout(() => {
        this.#parked.delete(entry);
        resolve(false);
      }, timeoutMs);
      // Do not keep a Node process alive just for a parked request.
      entry.timer.unref?.();
      this.#parked.add(entry);
    });
  }

  /** Wake every parked request listening on `topic`. Returns count woken. */
  notify(topic) {
    let woken = 0;
    for (const entry of [...this.#parked]) {
      if (!entry.wanted.has(topic)) continue;
      this.#parked.delete(entry);
      clearTimeout(entry.timer);
      entry.resolve(true);
      woken += 1;
    }
    return woken;
  }
}

export function hasItems(result) {
  if (!result || typeof result !== "object") return false;
  if (Array.isArray(result.items) && result.items.length > 0) return true;
  // /since and /inbox payloads: messages, plus inbox tasks.
  if (Array.isArray(result.messages) && result.messages.length > 0) return true;
  if (Array.isArray(result.tasks) && result.tasks.length > 0) return true;
  return false;
}

/**
 * Long-poll driver shared by /since, /inbox and /tasks.
 *
 * `check()` returns the list payload ({ items, cursor }); it is run
 * immediately, and again after each wake-up, until it yields items or
 * the wait budget runs out. A wake-up for another channel/task simply
 * re-checks and parks again for the remaining budget, so callers never
 * return early with an empty list just because something unrelated
 * changed. With waitSeconds = 0 this is exactly one check().
 */
export async function longPoll({
  waiters,
  topics,
  waitSeconds,
  check,
  isNew = hasItems,
  now = Date.now,
}) {
  const budgetMs = parseWaitSeconds(waitSeconds) * 1000;
  const deadline = now() + budgetMs;
  for (;;) {
    const result = await check();
    if (isNew(result) || budgetMs === 0) return result;
    const remaining = deadline - now();
    if (remaining <= 0) return result;
    await waiters.wait(topics, remaining);
    if (now() >= deadline) {
      // Timed out: one last check so a change that landed in the same
      // tick as the timeout is not missed until the next poll.
      return check();
    }
  }
}
