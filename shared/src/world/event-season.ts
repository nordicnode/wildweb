// Event countdown and season tie-in (Backlog B-07, ADR-0330). Pure helpers that
// turn the pulse's real-world events into the marks the Log records when an
// event starts or ends, and the countdown lines a season track shows. Boundary
// rules: an event is active while `startsAt <= now < endsAt`; a start mark is
// recorded at `startsAt`, an end mark at `endsAt`.

import { eventCopy, formatEventCountdown, type WorldEventRecord } from "./events";

export type EventPhase = "upcoming" | "active" | "ended";

/** Where an event stands at `nowMs` (start inclusive, end exclusive). */
export function eventPhaseAt(event: WorldEventRecord, nowMs: number): EventPhase {
  if (nowMs < event.startsAt) {
    return "upcoming";
  }
  if (nowMs < event.endsAt) {
    return "active";
  }
  return "ended";
}

export interface EventMark {
  kind: "event_start" | "event_end";
  eventId: string;
  copyKey: string;
  title: string;
  /** The instant of the boundary (startsAt for a start, endsAt for an end). */
  at: number;
}

/**
 * Boundary marks for events whose start or end falls in the half-open window
 * `(fromMs, toMs]`: the hour an hourly tick just covered. Newest first.
 */
export function eventMarksBetween(
  events: readonly WorldEventRecord[],
  fromMs: number,
  toMs: number,
): EventMark[] {
  const marks: EventMark[] = [];
  for (const event of events) {
    const title = eventCopy(event.copyKey)?.title ?? "";
    if (event.startsAt > fromMs && event.startsAt <= toMs) {
      marks.push({
        kind: "event_start",
        eventId: event.id,
        copyKey: event.copyKey,
        title,
        at: event.startsAt,
      });
    }
    if (event.endsAt > fromMs && event.endsAt <= toMs) {
      marks.push({
        kind: "event_end",
        eventId: event.id,
        copyKey: event.copyKey,
        title,
        at: event.endsAt,
      });
    }
  }
  return marks.sort((a, b) => b.at - a.at || a.eventId.localeCompare(b.eventId));
}

/** One plain-words countdown line per event in the season track, or null. */
export function eventCountdownLine(event: WorldEventRecord, nowMs: number): string | null {
  const copy = eventCopy(event.copyKey);
  if (!copy) {
    return null;
  }
  const phase = eventPhaseAt(event, nowMs);
  if (phase === "active") {
    return `${copy.title} ends in ${formatEventCountdown(event.endsAt - nowMs)}.`;
  }
  if (phase === "upcoming") {
    const announceHours = event.effect.announceHours ?? 0;
    if (announceHours > 0 && event.startsAt - nowMs <= announceHours * 60 * 60 * 1000) {
      return `${copy.title} starts in ${formatEventCountdown(event.startsAt - nowMs)}.`;
    }
    return null;
  }
  return null;
}

/** The lines a season track shows for the live or announced events. */
export function seasonEventLines(events: readonly WorldEventRecord[], nowMs: number): string[] {
  return events
    .map((event) => eventCountdownLine(event, nowMs))
    .filter((line): line is string => line !== null);
}
