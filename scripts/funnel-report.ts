// First Trail funnel report (onboarding v2 O4, ADR-0128).
//
// Prints how many players who signed up in a window reached each First Trail
// step, from the service-role-only `onboarding_funnel` function (migration
// 0061). Counts only: the function returns ten numbers and no player ids,
// times or anything about sites (ADR-0043), so there is nothing per player to
// print or leak. Read-only; it writes nothing.
//
// Usage (the service role key stays in your shell, never in the repo):
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=... \
//     pnpm funnel [--from 2027-01-01] [--to 2027-01-15]
// --from defaults to 14 days ago, --to to tomorrow (UTC dates; --to is exclusive).
// Runs with Node 24+'s built-in TypeScript type stripping.

import { pathToFileURL } from "node:url";
import { type FunnelRow, formatFunnelReport } from "../shared/src/onboarding.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface FunnelWindow {
  from: string;
  to: string;
}

function utcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Reads --from/--to (YYYY-MM-DD, UTC). Throws with a plain message on bad input. */
export function parseFunnelArgs(argv: readonly string[], nowMs: number): FunnelWindow {
  const window: FunnelWindow = {
    from: utcDate(nowMs - 14 * DAY_MS),
    to: utcDate(nowMs + DAY_MS),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag !== "--from" && flag !== "--to") {
      throw new Error(`Unknown option ${flag}. Use --from YYYY-MM-DD and --to YYYY-MM-DD.`);
    }
    const value = argv[i + 1];
    if (value === undefined || !DATE_RE.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new Error(`${flag} needs a date like 2027-01-15`);
    }
    window[flag === "--from" ? "from" : "to"] = value;
    i += 1;
  }
  if (window.to <= window.from) {
    throw new Error("--to must be after --from");
  }
  return window;
}

/** Calls onboarding_funnel over PostgREST with the service role. */
export async function fetchFunnel(
  env: { SUPABASE_URL?: string | undefined; SUPABASE_SERVICE_ROLE_KEY?: string | undefined },
  window: FunnelWindow,
  fetchImpl: typeof fetch = fetch,
): Promise<FunnelRow[]> {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !key) {
    throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to read the funnel");
  }
  const response = await fetchImpl(`${baseUrl}/rest/v1/rpc/onboarding_funnel`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_from: `${window.from}T00:00:00Z`,
      p_to: `${window.to}T00:00:00Z`,
    }),
  });
  if (!response.ok) {
    throw new Error(`onboarding_funnel failed with status ${response.status}`);
  }
  const rows = (await response.json()) as unknown;
  if (!Array.isArray(rows)) {
    throw new Error("onboarding_funnel answered something other than a list");
  }
  return rows.map((row) => {
    const r = row as Record<string, unknown>;
    return { step_no: Number(r.step_no), step: String(r.step), players: Number(r.players) };
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  try {
    const window = parseFunnelArgs(process.argv.slice(2), Date.now());
    const rows = await fetchFunnel(process.env, window);
    process.stdout.write(formatFunnelReport(rows, window));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
