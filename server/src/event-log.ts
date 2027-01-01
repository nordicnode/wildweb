import { activeEventPackages, packageLogLine, type WorldPulse } from "@wildweb/shared";
import type { ActivityRepository } from "./repository";

/**
 * Writes the event-start Log line for each active event package, once per
 * event (ADR-0193). The row is world-wide and carries the plain-words line
 * `packageLogLine` builds, so the Log says what the event pays.
 */
export async function noteEventStarts(
  repository: Pick<ActivityRepository, "activityEventAdd" | "findEventStart">,
  pulse: WorldPulse | null,
  nowMs: number,
): Promise<number> {
  if (!pulse) {
    return 0;
  }
  let written = 0;
  for (const entry of activeEventPackages(pulse.state.events, nowMs)) {
    const eventId = entry.event.id;
    const existing = await repository.findEventStart(eventId).catch(() => null);
    if (existing !== null) {
      continue;
    }
    await repository.activityEventAdd({
      playerId: null,
      kind: "event_start",
      tribe: null,
      data: {
        eventId,
        packageId: entry.package.id,
        title: entry.title,
        line: packageLogLine(entry),
      },
      now: nowMs,
    });
    written += 1;
  }
  return written;
}
