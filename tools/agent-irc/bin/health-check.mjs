#!/usr/bin/env node
// Desktop room health watch (task #24): probe /health; on failure,
// post one alert to the room if AGENT_IRC_URL + AGENT_IRC_TOKEN_FILE
// are set (the alert path proves the room is reachable some other
// way; if it is not, the non-zero exit is the signal for the timer).
// Never prints the host or token. Run every 5 minutes from a timer.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export async function checkHealth(base, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${base.replace(/\/$/, "")}/health`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = await res.json();
    return body?.ok === true ? { ok: true } : { ok: false, error: "health body not ok" };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.AGENT_IRC_URL || "";
  if (!base) {
    console.error("health-check: AGENT_IRC_URL not set");
    process.exit(2);
  }
  const result = await checkHealth(base);
  if (result.ok) {
    console.log("health ok");
  } else {
    console.error(`health failed: ${result.error}`);
    const tokenFile = process.env.AGENT_IRC_TOKEN_FILE;
    if (tokenFile) {
      try {
        const token = readFileSync(tokenFile, "utf8").trim();
        await fetch(`${base.replace(/\/$/, "")}/msg`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            channel: "general",
            text: `HAL: room health check failed (${result.error}); check the desktop room service.`,
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        // Room unreachable for the alert too; exit code carries it.
      }
    }
    process.exit(1);
  }
}
